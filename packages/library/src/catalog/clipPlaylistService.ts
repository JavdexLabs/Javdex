import { existsSync } from 'node:fs'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { consumeScreenshot } from './videoNoteScreenshots'
import { insertImageFileJob } from './catalogUploads'
import { encodeRule, noteSelection, readRule } from './videoNoteQuery'
import { randomUUID } from 'node:crypto'
import {
  clipPlaylistChangeSchema, clipQueueQuerySchema, type ClipPlaylist, type ClipPlaylistChange, type ClipPlaylistQuery,
  type ClipPlaylistRef, type ClipQueueEntry, type ClipQueueQuery
} from '@shared/clipPlaylists'
import { structuredError } from '@shared/protocol/errors'
import { getDb } from '@library/db/database'

export function queue(input: ClipQueueQuery): ClipQueueEntry[] {
  const db = getDb()
  return db.transaction(() => {
    const { filter, order, args, invalidRule } = noteSelection(db, clipQueueQuerySchema.parse(input))
    if (invalidRule) throw structuredError('INVALID_INPUT', '请先修复已失效的筛选条件')
    return db.prepare<unknown[], ClipQueueEntry>(`SELECT n.id, n.generation, n.revision, n.video_id AS videoId,
      r.library_id AS libraryId, n.resource_id AS resourceId, n.start_ms AS startMs, n.end_ms AS endMs,
      substr(n.title, 1, 160) AS title, coalesce(v.title, n.original_title, v.code, n.original_code) AS videoTitle
      ${filter} ORDER BY ${order}`).all(...args)
  })()
}

function automaticCover(db: ReturnType<typeof getDb>, { filter, args, order }: ReturnType<typeof noteSelection>) {
  const candidates = db.prepare<unknown[], { id: string }>(`SELECT n.id ${filter}
    AND n.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM video_note_screenshots s WHERE s.note_id = n.id AND s.image_path IS NOT NULL
    ) ORDER BY ${order}`)
  const images = db.prepare<[string], { image: string }>(`SELECT image_path AS image FROM video_note_screenshots
    WHERE note_id = ? AND image_path IS NOT NULL ORDER BY display DESC, position`)
  for (const note of candidates.iterate(...args)) {
    for (const { image } of images.iterate(note.id)) {
      if (existsSync(mediaAssetStore.resolve(image))) return image
    }
  }
  return null
}

export function playlists(query: ClipPlaylistQuery = {}): ClipPlaylist[] {
  const db = getDb()
  return db.transaction(() => {
    const entries = db.prepare<[], Pick<ClipPlaylist, 'id' | 'name' | 'description' | 'revision' | 'updatedAt' | 'coverPath'>>(`
      SELECT id, name, description, revision, updated_at AS updatedAt, cover_path AS coverPath FROM clip_playlists
      ORDER BY updated_at DESC, rowid DESC`).all()
    return entries.map(entry => {
      const selection = noteSelection(db, { playlistId: entry.id })
      const { filter, args, order, rule, invalidRule } = selection
      const stats = db.prepare<unknown[], Pick<ClipPlaylist, 'total' | 'durationMs' | 'unavailable'>>(`
        SELECT count(*) AS total,
          coalesce(sum(n.end_ms - n.start_ms) FILTER (WHERE n.deleted_at IS NULL), 0) AS durationMs,
          count(*) FILTER (WHERE n.deleted_at IS NOT NULL OR n.end_ms IS NULL OR n.needs_review
            OR r.id IS NULL OR r.is_missing) AS unavailable ${filter}`).get(...args)!
      const included = query.ids?.length ? db.prepare<unknown[], { id: string }>(
        `SELECT n.id ${filter} AND n.id IN (SELECT value FROM json_each(?))`
      ).all(...args, JSON.stringify(query.ids)).map(row => row.id) : undefined
      const sameRange = !rule && (query.ids?.length || query.range) ? !!db.prepare(`
        WITH ranges AS (
          SELECT n.resource_id, n.start_ms, n.end_ms, m.note_id IS NULL AS incoming
          FROM video_notes n
          LEFT JOIN clip_playlist_notes m ON m.note_id = n.id AND m.playlist_id = ?
          WHERE n.deleted_at IS NULL AND n.end_ms IS NOT NULL AND n.resource_id IS NOT NULL
            AND n.id IN (SELECT note_id FROM clip_playlist_notes WHERE playlist_id = ? UNION SELECT value FROM json_each(?))
          UNION ALL SELECT ?, ?, ?, 1 WHERE ? IS NOT NULL
        )
        SELECT 1 FROM ranges GROUP BY resource_id, start_ms, end_ms HAVING count(*) > 1 AND max(incoming) LIMIT 1
      `).get(entry.id, entry.id, JSON.stringify(query.ids ?? []), query.range?.resourceId ?? null,
        query.range?.startMs ?? null, query.range?.endMs ?? null, query.range?.resourceId ?? null) : undefined
      const coverPath = entry.coverPath ?? automaticCover(db, selection)
      const coverFrame = entry.coverPath ? undefined : db.prepare<unknown[], NonNullable<ClipPlaylist['coverFrame']>>(
        `SELECT n.id, n.revision, n.generation ${filter} AND n.deleted_at IS NULL AND n.end_ms IS NOT NULL
          AND NOT n.needs_review AND r.is_missing = 0 ORDER BY ${order} LIMIT 1`
      ).get(...args)
      return { ...entry, rule, invalidRule, ...stats, included, sameRange, coverPath, coverFrame, pinned: !!entry.coverPath }
    })
  })()
}

function playlistConflict() {
  return structuredError('VERSION_CONFLICT', '片段清单已变化，请查看最新版后重新编辑或另存')
}

function appendRanges(id: string, ids: string): number {
  const db = getDb()
  const invalid = db.prepare(`SELECT 1 FROM json_each(?) selected LEFT JOIN video_notes n ON n.id = selected.value
    WHERE n.end_ms IS NULL OR n.deleted_at IS NOT NULL OR n.resource_id IS NULL LIMIT 1`).get(ids)
  if (invalid) throw structuredError('INVALID_INPUT', '请选择已关联播放资源的时间段笔记')
  const added = db.prepare(`INSERT INTO clip_playlist_notes(playlist_id, note_id, position)
    SELECT ?, value, key + (SELECT coalesce(max(position), -1) + 1 FROM clip_playlist_notes WHERE playlist_id = ?)
    FROM json_each(?) WHERE true ON CONFLICT(playlist_id, note_id) DO NOTHING`)
    .run(id, id, ids)
  return added.changes
}

function releaseCover(path: string | null) {
  if (path && !getDb().prepare(`SELECT 1 FROM clip_playlists WHERE cover_path = ?
    UNION ALL SELECT 1 FROM video_note_screenshots WHERE image_path = ? LIMIT 1`).get(path, path)) {
    insertImageFileJob({ kind: 'deleteReplaced', relPath: path })
  }
}

function resolveCover(cover: Extract<ClipPlaylistChange, { action: 'edit' }>['cover'], operationId: string) {
  if (!cover) return null
  if ('uploadId' in cover) return consumeScreenshot(cover.uploadId, operationId).imagePath
  const image = getDb().prepare<[string, string], { path: string | null }>(
    'SELECT image_path AS path FROM video_note_screenshots WHERE note_id = ? AND id = ?'
  ).get(cover.noteId, cover.screenshotId)
  if (!image?.path) throw structuredError('INVALID_INPUT', '所选截图已不可用')
  return image.path
}

export function changePlaylist(value: ClipPlaylistChange, operationId: string = randomUUID()): ClipPlaylistRef {
  const input = clipPlaylistChangeSchema.parse(value)
  if (input.action === 'collect') {
    return getDb().transaction(() => {
      const results = input.changes.map(({ playlist, remove }) =>
        changePlaylist({ action: remove ? 'remove' : 'add', playlist, ids: input.ids }))
      return results[0]
    })()
  }
  if (input.action === 'copy') {
    const db = getDb()
    return db.transaction(() => {
      const { id, revision } = input.playlist
      const source = db.prepare<[string, number], { description: string }>(
        'SELECT description FROM clip_playlists WHERE id = ? AND revision = ?'
      ).get(id, revision)
      if (!source) throw playlistConflict()
      const { filter, order, args, rule, invalidRule } = noteSelection(db, { playlistId: id })
      if (invalidRule) throw structuredError('INVALID_INPUT', '请先修复已失效的筛选条件')
      const copy = changePlaylist({ action: 'create', name: input.name, description: source.description,
        rule: rule && !input.snapshot ? rule : undefined })
      db.prepare('UPDATE clip_playlists SET cover_path = (SELECT cover_path FROM clip_playlists WHERE id = ?) WHERE id = ?')
        .run(id, copy.id)
      if (rule && !input.snapshot) return copy
      db.prepare(`INSERT INTO clip_playlist_notes(playlist_id, note_id, position)
        SELECT ?, n.id, row_number() OVER (ORDER BY ${order}) - 1 ${filter}`).run(copy.id, ...args)
      return copy
    })()
  }
  if (input.action === 'delete') {
    const { id, revision } = input.playlist
    return getDb().transaction(() => {
      const removed = getDb().prepare<[string, number], { path: string | null }>(
        'DELETE FROM clip_playlists WHERE id = ? AND revision = ? RETURNING cover_path AS path'
      ).get(id, revision)
      if (!removed) throw playlistConflict()
      releaseCover(removed.path)
      return input.playlist
    })()
  }
  const db = getDb()
  return db.transaction(() => {
    if (input.action === 'create') {
      const id = randomUUID()
      if (input.rule && input.ids) throw structuredError('INVALID_INPUT', '智能清单不保存固定成员')
      db.prepare('INSERT INTO clip_playlists(id, name, description, updated_at, rule, cover_path) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, input.name, input.description ?? '', new Date().toISOString(), input.rule ? encodeRule(db, input.rule) : null,
          resolveCover(input.cover, operationId))
      if (input.ids) appendRanges(id, JSON.stringify([...new Set(input.ids)]))
      return { id, revision: 1 }
    }
    const { id, revision } = input.playlist
    const current = db.prepare<[string], ClipPlaylistRef>('SELECT id, revision FROM clip_playlists WHERE id = ?').get(id)
    if (!current) throw playlistConflict()
    const { rule } = readRule(db, id)
    if (input.action === 'edit') {
      if (!rule && input.rule) throw structuredError('INVALID_INPUT', '手动清单不能修改智能筛选')
      const old = db.prepare<[string], { path: string | null }>('SELECT cover_path AS path FROM clip_playlists WHERE id = ?').get(id)!
      const cover = input.cover === undefined ? old.path : resolveCover(input.cover, operationId)
      const updated = db.prepare<unknown[], ClipPlaylistRef>(`UPDATE clip_playlists SET name = ?,
        description = coalesce(?, description), cover_path = ?, rule = coalesce(?, rule), revision = revision + 1, updated_at = ?
        WHERE id = ? AND revision = ? RETURNING id, revision`)
        .get(input.name, input.description ?? null, cover, input.rule ? encodeRule(db, input.rule) : null,
          new Date().toISOString(), id, revision)
      if (!updated) throw playlistConflict()
      if (cover !== old.path) releaseCover(old.path)
      return updated
    }
    if (rule) throw structuredError('INVALID_INPUT', '智能清单按筛选条件自动收录')
    const unique = [...new Set(input.ids)]
    const ids = JSON.stringify(unique)
    if (input.action === 'add' && !appendRanges(id, ids)) return current
    if (revision !== current.revision) throw playlistConflict()
    if (input.action === 'move') {
      const target = input.target
      if (target.id === id) throw structuredError('INVALID_INPUT', '请选择另一份手动清单')
      if (!db.prepare('SELECT 1 FROM clip_playlists WHERE id = ? AND revision = ?').get(target.id, target.revision)) {
        throw playlistConflict()
      }
      const selected = db.prepare<[string, string, string], { noteId: string; included: number }>(`
        SELECT m.note_id AS noteId, t.note_id IS NOT NULL AS included
        FROM clip_playlist_notes m LEFT JOIN clip_playlist_notes t ON t.playlist_id = ? AND t.note_id = m.note_id
        WHERE m.playlist_id = ? AND m.note_id IN (SELECT value FROM json_each(?))`).all(target.id, id, ids)
      if (selected.length !== unique.length) throw playlistConflict()
      changePlaylist({ action: 'add', playlist: target, ids: unique })
      const remove = selected.filter(row => input.removeExisting || !row.included).map(row => row.noteId)
      return remove.length ? changePlaylist({ action: 'remove', playlist: input.playlist, ids: remove }) : current
    }
    if (input.action === 'remove') {
      db.prepare('DELETE FROM clip_playlist_notes WHERE playlist_id = ? AND note_id IN (SELECT value FROM json_each(?))')
        .run(id, ids)
    }
    if (input.action === 'reorder') {
      const members = new Set(db.prepare<[string], { note_id: string }>(
        'SELECT note_id FROM clip_playlist_notes WHERE playlist_id = ?'
      ).all(id).map(row => row.note_id))
      if (unique.length !== input.ids.length || unique.length !== members.size || unique.some(key => !members.has(key))) {
        throw structuredError('INVALID_INPUT', '请清除筛选并提交整份清单的顺序')
      }
      db.prepare('DELETE FROM clip_playlist_notes WHERE playlist_id = ?').run(id)
      db.prepare(`INSERT INTO clip_playlist_notes(playlist_id, note_id, position)
        SELECT ?, value, key FROM json_each(?)`).run(id, ids)
    }
    return db.prepare<[string, string], ClipPlaylistRef>(`UPDATE clip_playlists
      SET revision = revision + 1, updated_at = ? WHERE id = ? RETURNING id, revision`)
      .get(new Date().toISOString(), id)!
  })()
}
