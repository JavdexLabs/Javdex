import { availableBytes } from './catalogSnapshot'
import type { NoteScreenshot, NoteScreenshotInput } from '@shared/videoNotes'
import { structuredError } from '@shared/protocol/errors'
import { getDb } from '@library/db/database'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { sha256Buffer } from './catalogUploads'
import { prepareUploadApply, commitPreparedUpload } from './catalogImageApply'

export function consumeScreenshot(uploadId: string, operationId: string, expectedHash?: string) {
  let size = 0
  let sha256: string | undefined
  const upload = prepareUploadApply(uploadId, 'noteScreenshot', (body, row) => {
    if (row.contentType !== 'image/jpeg' || !row.width || !row.height || Math.max(row.width, row.height) > 1920) {
      throw structuredError('INVALID_INPUT', '请使用长边不超过 1920 像素的 JPEG 截图')
    }
    if ((expectedHash && row.sha256 !== expectedHash) || sha256Buffer(body) !== row.sha256) {
      throw structuredError('INVALID_INPUT', '截图与上传或笔记包校验信息不符')
    }
    if (availableBytes(mediaAssetStore.rootPath()) < body.length + 65536) {
      throw structuredError('LIMIT_EXCEEDED', '截图存储空间不足，请清理空间后重新保存')
    }
    size = body.length
    sha256 = row.sha256
    return mediaAssetStore.importNoteScreenshot(body)
  }, operationId)
  // A completed operation replays its receipt before entering this transaction. A second use
  // inside the transaction would reference the staging file, which cleanup removes.
  if (!upload.jobId || !sha256) throw structuredError('INVALID_INPUT', '同一次保存不能重复使用同一份截图上传')
  commitPreparedUpload(upload, operationId, [])
  return { imagePath: upload.formalRel, bytes: size, sha256 }
}

export function saveScreenshots(noteId: string, entries: NoteScreenshotInput[], operationId: string,
  hashes?: ReadonlyMap<string, string>) {
  const db = getDb()
  const existing = db.prepare<[string, string], { origin: string; imagePath: string | null; missingPath: string | null; bytes: number; sha256: string }>(`
    SELECT origin, image_path AS imagePath, missing_path AS missingPath, bytes, sha256 FROM video_note_screenshots WHERE note_id = ? AND id = ?`)
  const resolved = entries.map(item => {
    if ('fromNoteId' in item) {
      const saved = existing.get(item.fromNoteId, item.id)
      if (!saved) throw structuredError('VERSION_CONFLICT', '原截图已移除，请重新选择')
      return saved
    }
    return { origin: JSON.stringify(item.origin), missingPath: null, ...consumeScreenshot(item.uploadId, operationId, hashes?.get(item.id)) }
  })
  // Leave the old positions free while retaining the file references that survive the edit.
  db.prepare('UPDATE video_note_screenshots SET position = -position - 1 WHERE note_id = ?').run(noteId)
  const insert = db.prepare(`INSERT INTO video_note_screenshots(note_id, id, position, caption, display, origin, image_path, missing_path, bytes, sha256)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(note_id, id) DO UPDATE SET position = excluded.position,
      caption = excluded.caption, display = excluded.display
      WHERE image_path IS excluded.image_path AND origin = excluded.origin`)
  for (const [position, item] of entries.entries()) {
    const source = resolved[position]
    const saved = insert.run(noteId, item.id, position, item.caption, Number(!!item.display),
      source.origin, source.imagePath, source.missingPath, source.bytes, source.sha256)
    if (!saved.changes) throw structuredError('INVALID_INPUT', '请为新截图使用新的附件标识')
  }
  db.prepare('DELETE FROM video_note_screenshots WHERE note_id = ? AND position < 0').run(noteId)
}

export function readScreenshots(db: ReturnType<typeof getDb>, ids: string[]) {
  const result = new Map<string, NoteScreenshot[]>()
  if (!ids.length) return result
  const rows = db.prepare<[string], Omit<NoteScreenshot, 'origin' | 'display'> & { display: number; noteId: string; origin: string }>(`
    SELECT note_id AS noteId, id, caption, display, origin, image_path AS imagePath, bytes
    FROM video_note_screenshots WHERE note_id IN (SELECT value FROM json_each(?)) ORDER BY note_id, position
  `).all(JSON.stringify(ids))
  for (const { noteId, origin, ...row } of rows) {
    const list = result.get(noteId) ?? []
    list.push({ ...row, display: Boolean(row.display), origin: JSON.parse(origin) })
    result.set(noteId, list)
  }
  return result
}

export function storage(): import('@shared/videoNotes').NoteStorage {
  const db = getDb()
  return db.transaction(() => {
    const totals = db.prepare<[], { files: number; bytes: number; attachments: number }>(`
      SELECT count(*) AS files, coalesce(sum(bytes), 0) AS bytes,
        (SELECT count(*) FROM video_note_screenshots) AS attachments FROM (
        SELECT max(bytes) AS bytes FROM video_note_screenshots WHERE image_path IS NOT NULL GROUP BY image_path)`).get()!
    const trend = db.prepare<[], { date: string; bytes: number }>(`
      SELECT day AS date, sum(delta) OVER (ORDER BY day) AS bytes
      FROM video_note_storage_history ORDER BY day DESC LIMIT 31`).all().reverse()
    const largest = db.prepare<[], { noteId: string; name: string; timeMs: number; bytes: number }>(`
      SELECT note_id AS noteId, coalesce(nullif(n.title, ''), json_extract(origin, '$.videoTitle')) AS name,
        json_extract(origin, '$.timeMs') AS timeMs, bytes
      FROM video_note_screenshots s JOIN video_notes n ON n.id = s.note_id
      WHERE image_path IS NOT NULL GROUP BY image_path ORDER BY bytes DESC, image_path LIMIT 10`).all()
    return { ...totals, trend, largest }
  })()
}
