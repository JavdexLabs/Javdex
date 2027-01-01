import { randomUUID } from 'node:crypto'
import { ensureTag } from '@library/db/tagRepo'
import { structuredError } from '@shared/protocol/errors'
import { videoNoteFileSchema, type VideoNoteRecord, type ImportNotes, exportNotesSchema, type ExportNotes, type VideoNoteFile } from '@shared/videoNoteTransfer'
import { getDb, noteTrashCutoff } from '@library/db/database'
import { ensureCatalogIdentity } from './catalogIdentity'
import { digestRequest } from './catalogSecrets'
import { videoNoteService } from './videoNoteService'

function origin(catalogId: string, videoId: number | null, resourceId: number | null) {
  if (!videoId) return null
  const source = getDb().prepare(`SELECT v.id, v.generation, v.add_time, r.id AS resourceId, r.kind,
    r.source_identity, r.locator, r.size_bytes, r.file_mtime_ms
    FROM videos v LEFT JOIN video_resources r ON r.video_id = v.id AND r.id = ?
    WHERE v.id = ? AND (? IS NULL OR r.id IS NOT NULL)`).get(resourceId, videoId, resourceId)
  return source ? digestRequest({ catalogId, source }) : null
}

function exportNotes(input: ExportNotes): VideoNoteFile {
  const { notes } = exportNotesSchema.parse(input)
  const { catalogId } = ensureCatalogIdentity()
  const db = getDb()
  const review = db.prepare('SELECT needs_review FROM video_notes WHERE id = ?').pluck()
  return db.transaction(() => ({
    format: 'javdex-video-notes' as const, version: 1 as const, catalogId,
    notes: notes.map(ref => {
      const note = videoNoteService.get(ref.id)
      if (!note || note.generation !== ref.generation || note.revision !== ref.revision) {
        throw structuredError('VERSION_CONFLICT', '所选笔记已改变，请刷新后重新导出')
      }
      const { id, videoId, resourceId, videoTitle, code, versionLabel, partNumber, startMs, endMs,
        title, body, tags, favorite, createdAt, updatedAt } = note
      return {
        id, videoId, resourceId, videoTitle, code, versionLabel, partNumber, startMs, endMs,
        title, body, tags, favorite, createdAt, updatedAt, needsReview: Boolean(review.get(id)),
        origin: origin(catalogId, videoId, resourceId)
      }
    })
  }))()
}

function content({ title, body, tags, favorite, startMs, endMs }: Pick<VideoNoteRecord,
  'title' | 'body' | 'tags' | 'favorite' | 'startMs' | 'endMs'>) {
  return digestRequest({ title, body, tags: [...tags].sort(), favorite, startMs, endMs })
}

function classify(input: { file: VideoNoteFile }) {
  const parsed = videoNoteFileSchema.safeParse(input.file)
  if (!parsed.success) throw structuredError('INVALID_INPUT', '笔记文件格式、标识、内容或时间有误')
  const file = parsed.data
  const counts = { added: 0, duplicate: 0, conflict: 0, unmatched: 0 }
  const { catalogId } = ensureCatalogIdentity()
  const length = getDb().prepare('SELECT duration_seconds FROM video_resources WHERE id = ?').pluck()
  const entries = file.notes.map(row => {
    const current = videoNoteService.get(row.id)
    const kind = !current ? 'added' as const : content(current) === content(row) ? 'duplicate' as const : 'conflict' as const
    counts[kind]++
    const matched = !!row.origin && file.catalogId === catalogId && origin(catalogId, row.videoId, row.resourceId) === row.origin
    if (!matched) counts.unmatched++
    const duration = matched && row.resourceId ? Number(length.get(row.resourceId)) * 1000 : 0
    const needsReview = row.needsReview || duration > 0 && row.startMs !== null &&
      (row.startMs >= duration || (row.endMs ?? 0) > duration)
    return { row, kind, matched, needsReview, revision: current?.revision ?? null, generation: current?.generation ?? null }
  })
  return { counts, entries, token: digestRequest({ catalogId, entries }) }
}

function previewImport(input: { file: VideoNoteFile }) {
  const { counts, token } = classify(input)
  return { counts, token }
}

function importNotes(input: ImportNotes) {
  const db = getDb()
  return db.transaction(() => {
    const { token, entries } = classify(input)
    if (token !== input.token) throw structuredError('VERSION_CONFLICT', '笔记或资料库已发生变化，请重新预览')
    db.prepare('DELETE FROM video_notes WHERE deleted_at <= ?').run(noteTrashCutoff())
    const insert = db.prepare(`INSERT INTO video_notes
      (id, video_id, resource_id, title, body, start_ms, end_ms, favorite, needs_review, created_at, updated_at,
       original_title, original_code, original_version, original_part)
      VALUES (@id, @videoId, @resourceId, @title, @body, @startMs, @endMs, @favorite, @needsReview, @createdAt, @updatedAt,
        @originalTitle, @originalCode, @originalVersion, @originalPart)`)
    const link = db.prepare('INSERT INTO video_note_tag(note_id, tag_id) VALUES (?, ?)')
    let changed = 0
    for (const { row, kind, matched, needsReview } of entries) {
      if (kind === 'duplicate' || (kind === 'conflict' && input.conflict !== 'copy')) continue
      const id = kind === 'added' ? row.id : randomUUID()
      insert.run({
        ...row, id, favorite: Number(row.favorite), needsReview: Number(needsReview),
        videoId: matched ? row.videoId : null, resourceId: matched ? row.resourceId : null,
        originalTitle: matched ? null : row.videoTitle, originalCode: matched ? null : row.code,
        originalVersion: matched ? null : row.versionLabel, originalPart: matched ? null : row.partNumber
      })
      for (const tag of new Set(row.tags)) link.run(id, ensureTag(tag))
      changed++
    }
    return { changed, skipped: entries.length - changed }
  })()
}

export const videoNoteTransfer = { exportNotes, previewImport, importNotes }
