import { readScreenshots, saveScreenshots } from './videoNoteScreenshots'
import { randomUUID } from 'node:crypto'
import { sha256Buffer } from './catalogUploads'
import { mediaAssetStore } from '@library/mediaAssetStore'
import type { VideoNote } from '@shared/videoNotes'
import { ensureTag } from '@library/db/tagRepo'
import { structuredError } from '@shared/protocol/errors'
import { noteFileHeader, noteImportIds, videoNoteFileSchema, type VideoNoteRecord, type ImportNotes, exportNotesSchema, type ExportNotes, type VideoNoteFile } from '@shared/videoNoteTransfer'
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
  const originals = db.prepare<[string], { id: string; sha256: string }>(
    'SELECT id, sha256 FROM video_note_screenshots WHERE note_id = ?')
  const review = db.prepare('SELECT needs_review FROM video_notes WHERE id = ?').pluck()
  return db.transaction(() => {
    const records = notes.map(ref => {
      const note = videoNoteService.get(ref.id)
      if (!note || note.generation !== ref.generation || note.revision !== ref.revision) {
        throw structuredError('VERSION_CONFLICT', '所选笔记已改变，请刷新后重新导出')
      }
      const { id, videoId, resourceId, videoTitle, code, versionLabel, partNumber, startMs, endMs,
        title, body, tags, favorite, createdAt, updatedAt } = note
      const hashes = note.screenshots?.length && new Map(originals.all(id).map(row => [row.id, row.sha256]))
      return {
        id, videoId, resourceId, videoTitle, code, versionLabel, partNumber, startMs, endMs,
        ...(note.coverMs != null && { coverMs: note.coverMs }),
        title, body, tags, favorite, createdAt, updatedAt, needsReview: Boolean(review.get(id)),
        ...(hashes && { screenshots: portableShots(note).map(shot => ({ ...shot, sha256: hashes.get(shot.id)! })) }),
        origin: origin(catalogId, videoId, resourceId)
      }
    })
    return { ...noteFileHeader, catalogId, notes: records }
  })()
}

function portableShots(note: Pick<VideoNoteRecord | VideoNote, 'screenshots'>) {
  return note.screenshots?.map(({ id, origin, bytes, caption, display }) => ({
    id, origin, bytes, caption, display: !!display
  })) ?? []
}

function content(note: Pick<VideoNoteRecord | VideoNote,
  'title' | 'body' | 'tags' | 'favorite' | 'startMs' | 'endMs' | 'coverMs' | 'screenshots'>) {
  const { title, body, tags, favorite, startMs, endMs } = note
  return digestRequest({ title, body, tags: [...tags].sort(), favorite, startMs, endMs, coverMs: note.coverMs ?? null, screenshots: portableShots(note) })
}

function sameOriginals(current: VideoNote, incoming: VideoNoteRecord) {
  return (incoming.screenshots ?? []).every((shot, i) => {
    const rel = current.screenshots?.[i]?.imagePath
    if (!rel) return false
    try {
      return sha256Buffer(mediaAssetStore.readForServe(rel).body) === shot.sha256
    } catch {
      // Let the user recover a missing or unreadable original by importing a copy.
      return false
    }
  })
}

function classifyPlaylists(file: VideoNoteFile) {
  const db = getDb()
  const summary = db.prepare<[string], { name: string; description: string; revision: number; rule: string | null }>(
    'SELECT name, description, revision, rule FROM clip_playlists WHERE id = ?')
  const members = db.prepare<[string], string>('SELECT note_id FROM clip_playlist_notes WHERE playlist_id = ? ORDER BY position').pluck()
  const counts = { added: 0, duplicate: 0, conflict: 0 }
  const lists = (file.playlists ?? []).map(row => {
    const current = summary.get(row.id)
    const same = current && !current.rule && current.name === row.name && current.description === row.description &&
      JSON.stringify(members.all(row.id)) === JSON.stringify(row.ids)
    const kind = !current ? 'added' as const : same ? 'duplicate' as const : 'conflict' as const
    counts[kind]++
    return { row, kind, revision: current?.revision ?? null }
  })
  return { counts, lists }
}

function importPlaylists({ lists }: ReturnType<typeof classifyPlaylists>, conflict: ImportNotes['conflict'],
  copies: Map<string, string>) {
  const db = getDb()
  const insert = db.prepare('INSERT INTO clip_playlists(id, name, description, updated_at) VALUES (?, ?, ?, ?)')
  const member = db.prepare(`INSERT INTO clip_playlist_notes(playlist_id, note_id, position)
    SELECT ?, n.id, j.key FROM json_each(?) j JOIN video_notes n ON n.id = j.value WHERE n.start_ms IS NOT NULL`)
  let count = 0
  for (const { row, kind } of lists) {
    if (kind === 'conflict' && conflict === 'skip') continue
    if (kind === 'duplicate' && !row.ids.some(id => copies.has(id))) continue
    const id = kind === 'added' ? row.id : randomUUID()
    insert.run(id, row.name, row.description, new Date().toISOString())
    if (member.run(id, JSON.stringify(row.ids.map(memberId => copies.get(memberId) ?? memberId))).changes !== row.ids.length) {
      throw structuredError('INVALID_INPUT', '清单中有找不到的片段')
    }
    count++
  }
  return count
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
    const kind = !current ? 'added' as const
      : content(current) === content(row) && sameOriginals(current, row) ? 'duplicate' as const : 'conflict' as const
    counts[kind]++
    const matched = !!row.origin && file.catalogId === catalogId && origin(catalogId, row.videoId, row.resourceId) === row.origin
    if (!matched) counts.unmatched++
    const duration = matched && row.resourceId ? Number(length.get(row.resourceId)) * 1000 : 0
    const needsReview = row.needsReview || duration > 0 && row.startMs !== null &&
      (row.startMs >= duration || (row.endMs ?? 0) > duration)
    return { row, kind, matched, needsReview, revision: current?.revision ?? null, generation: current?.generation ?? null }
  })
  const playlists = classifyPlaylists(file)
  return { counts, entries, playlists, token: digestRequest({ catalogId, entries, playlists }) }
}

function previewImport(input: { file: VideoNoteFile }) {
  const { counts, token, playlists, entries } = classify(input)
  return {
    counts, token,
    conflicts: entries.filter(entry => entry.kind === 'conflict').map(entry => entry.row.id),
    duplicates: entries.filter(entry => entry.kind === 'duplicate').map(entry => entry.row.id),
    ...(playlists.lists.length && {
      playlists: playlists.counts,
      duplicateLists: playlists.lists.filter(list => list.kind === 'duplicate').map(list => list.row.id)
    })
  }
}

function importNotes(input: ImportNotes, operationId?: string) {
  const db = getDb()
  return db.transaction(() => {
    const { token, entries, playlists } = classify(input)
    const copies = new Map<string, string>()
    if (input.conflict === 'copy' && input.copies) {
      const ids = noteImportIds(input.file)
      if (input.copies.length !== ids.length) throw structuredError('INVALID_INPUT', '笔记副本数量与导入清单不符')
      input.copies.forEach((copy, i) => { if (copy) copies.set(ids[i], copy) })
    }
    const uploads = new Map(input.uploads?.map(item => [item.noteId + '/' + item.id, item.uploadId]))
    if (token !== input.token) throw structuredError('VERSION_CONFLICT', '笔记或资料库已发生变化，请重新预览')
    db.prepare('DELETE FROM video_notes WHERE deleted_at <= ?').run(noteTrashCutoff())
    const insert = db.prepare(`INSERT INTO video_notes
      (id, video_id, resource_id, title, body, start_ms, end_ms, cover_ms, favorite, needs_review, created_at, updated_at,
       original_title, original_code, original_version, original_part)
      VALUES (@id, @videoId, @resourceId, @title, @body, @startMs, @endMs, @coverMs, @favorite, @needsReview, @createdAt, @updatedAt,
        @originalTitle, @originalCode, @originalVersion, @originalPart)`)
    const link = db.prepare('INSERT INTO video_note_tag(note_id, tag_id) VALUES (?, ?)')
    let changed = 0
    for (const { row, kind, matched, needsReview } of entries) {
      if (kind === 'duplicate' || (kind === 'conflict' && input.conflict !== 'copy')) continue
      const id = kind === 'added' ? row.id : copies.get(row.id) ?? randomUUID()
      if (kind === 'conflict') copies.set(row.id, id)
      insert.run({
        ...row, id, coverMs: row.coverMs ?? null, favorite: Number(row.favorite), needsReview: Number(needsReview),
        videoId: matched ? row.videoId : null, resourceId: matched ? row.resourceId : null,
        originalTitle: matched ? null : row.videoTitle, originalCode: matched ? null : row.code,
        originalVersion: matched ? null : row.versionLabel, originalPart: matched ? null : row.partNumber
      })
      if (row.screenshots?.length) {
        if (!operationId) throw structuredError('INVALID_INPUT', '导入截图需要完整的笔记包')
        const shots = row.screenshots.map(({ id: shotId, caption, display, origin }) => {
          const uploadId = uploads.get(row.id + '/' + shotId)
          if (!uploadId) throw structuredError('INVALID_INPUT', '笔记包缺少截图')
          return { id: shotId, caption, display, origin, uploadId }
        })
        saveScreenshots(id, shots, operationId, new Map(row.screenshots.map(shot => [shot.id, shot.sha256])))
        const saved = readScreenshots(db, [id]).get(id)
        if (row.screenshots.some((shot, index) => saved?.[index]?.bytes !== shot.bytes)) {
          throw structuredError('INVALID_INPUT', '截图大小与笔记包记录不符')
        }
      }
      for (const tag of new Set(row.tags)) link.run(id, ensureTag(tag))
      changed++
    }
    const imported = importPlaylists(playlists, input.conflict, copies)
    return { changed, skipped: entries.length - changed, ...(imported && { playlists: imported }) }
  })()
}

export const videoNoteTransfer = { exportNotes, previewImport, importNotes }
