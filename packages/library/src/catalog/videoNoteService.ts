import { source } from './noteSource'
import { storage, readScreenshots, saveScreenshots } from './videoNoteScreenshots'
import { sources, noteSelection } from './videoNoteQuery'
import { playlists, changePlaylist, queue } from './clipPlaylistService'
import { randomUUID } from 'node:crypto'
import { groupPlayback, playbackTitle, type PlaybackRow } from '@shared/playbackVersions'
import { structuredError } from '@shared/protocol/errors'
import { PAGE_SIZE_DEFAULT } from '@shared/protocol/limits'
import {
  noteShiftSchema, validNoteCover, videoNoteBulkSchema, videoNoteInputSchema, videoNoteQuerySchema, videoNoteUpdateSchema,
  type NoteRemovalTarget, type NoteShift, type NoteShiftCommit, type VideoNote, type VideoNoteBulk,
  type VideoNoteInput, type VideoNotePage, type VideoNoteQuery, type VideoNoteRef, type VideoNoteUpdate
} from '@shared/videoNotes'
import { getDb, noteTrashCutoff } from '@library/db/database'
import { ensureTag, listNoteTagOptions } from '@library/db/tagRepo'
import { previewNoteRemoval } from '@library/db/videoNoteProtection'
import { readCatalogIdentity } from './catalogIdentity'
import { digestRequest } from './catalogSecrets'

type NoteRow = Omit<VideoNote, 'tags' | 'favorite'> & { labels: string; favorite: number }

function toNotes(db: ReturnType<typeof getDb>, rows: NoteRow[]): VideoNote[] {
  // One lookup per distinct unnamed version's film and library on this page.
  const screenshots = readScreenshots(db, rows.map(row => row.id))
  const titles = new Map<number, string>()
  const editions = db.prepare<[number, number], PlaybackRow>(
    'SELECT id, is_primary, version_key, version_label, part_number FROM video_resources WHERE video_id = ? AND library_id = ?'
  )
  return rows.map(({ labels, ...note }) => {
    if (note.resourceId && note.videoId && note.libraryId && !note.versionLabel?.trim()) {
      if (!titles.has(note.resourceId)) {
        const groups = groupPlayback(editions.all(note.videoId, note.libraryId))
        groups.forEach((group, i) => {
          const label = playbackTitle(group, i)
          for (const row of group) titles.set(row.id, label)
        })
      }
      note.versionLabel = titles.get(note.resourceId) ?? null
    }
    if (screenshots.has(note.id)) note.screenshots = screenshots.get(note.id)
    return { ...note, favorite: Boolean(note.favorite), tags: JSON.parse(labels) }
  })
}

const columns = `n.id, n.video_id AS videoId, n.resource_id AS resourceId,
  n.start_ms AS startMs, n.end_ms AS endMs, n.cover_ms AS coverMs, n.title, n.body,
  CASE WHEN n.video_id IS NULL THEN (SELECT source_key FROM video_note_detached_sources WHERE note_id = n.id)
    END AS detachedSource,
  (SELECT offset_ms FROM video_note_review_offsets WHERE note_id = n.id) AS reviewOffsetMs,
  n.favorite, n.generation, n.revision, n.created_at AS createdAt, n.updated_at AS updatedAt, n.deleted_at AS deletedAt,
  (SELECT json_group_array(t.name ORDER BY t.name) FROM video_note_tag nt
    JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = n.id) AS labels,
  CASE WHEN n.video_id IS NULL THEN 'detached' WHEN r.is_missing THEN 'missing'
    WHEN n.needs_review THEN 'review' ELSE 'available' END AS status,
  COALESCE(v.title, n.original_title) AS videoTitle, COALESCE(v.code, n.original_code, '') AS code, r.library_id AS libraryId, r.version_key AS versionKey,
  COALESCE(r.version_label, n.original_version) AS versionLabel, COALESCE(r.part_number, n.original_part) AS partNumber`
export function readVideoNotes(db: ReturnType<typeof getDb>, value: VideoNoteQuery): VideoNotePage {
  const parsed = videoNoteQuerySchema.safeParse(value)
  if (!parsed.success) throw structuredError('INVALID_INPUT', '无效的笔记查询')
  const query = parsed.data
  return db.transaction(() => {
    const { filter, args, order } = noteSelection(db, query)
    const total = db.prepare<unknown[], { total: number }>(`SELECT COUNT(*) AS total ${filter}`).get(...args)!.total
    const items = db.prepare<unknown[], NoteRow>(
      `SELECT ${columns} ${filter} ORDER BY ${order} LIMIT ? OFFSET ?`
    ).all(...args, query.limit ?? PAGE_SIZE_DEFAULT, query.offset ?? 0)
    return { items: toNotes(db, items), total }
  })()
}

function get(id: string): VideoNote | null {
  const row = getDb().prepare<[string], NoteRow>(
    `SELECT ${columns} ${sources} WHERE n.id = ?`
  ).get(id)
  return row && (!row.deletedAt || row.deletedAt > noteTrashCutoff()) ? toNotes(getDb(), [row])[0] : null
}

function checkTarget(input: VideoNoteInput): void {
  const db = getDb()
  if (!db.prepare('SELECT 1 FROM videos WHERE id = ?').get(input.videoId)) {
    throw structuredError('INVALID_INPUT', '影片不存在')
  }
  if (input.resourceId === undefined) return
  const source = db.prepare<[number, number], { duration: number | null }>(
    'SELECT duration_seconds AS duration FROM video_resources WHERE id = ? AND video_id = ?'
  ).get(input.resourceId, input.videoId)
  if (!source) throw structuredError('INVALID_INPUT', '影片中找不到指定的播放资源')
  if (source.duration && (input.startMs! >= source.duration * 1000 || (input.endMs ?? 0) > source.duration * 1000)) {
    throw structuredError('INVALID_INPUT', '标记时间超出该资源的时长')
  }
}

function create(value: VideoNoteInput, operationId: string = randomUUID()): VideoNote {
  const parsed = videoNoteInputSchema.safeParse(value)
  if (!parsed.success) throw structuredError('INVALID_INPUT', parsed.error.issues[0].code === 'custom'
    ? parsed.error.issues[0].message : '请填写全片感想，或为书签、片段设置有效时间')
  const input = parsed.data
  checkTarget(input)
  const note = {
    id: randomUUID(), videoId: input.videoId, resourceId: input.resourceId ?? null,
    startMs: input.startMs ?? null, endMs: input.endMs ?? null, title: input.title ?? '', body: input.body ?? ''
  }
  const db = getDb()
  return db.transaction(() => {
    db.prepare(`INSERT INTO video_notes(id, video_id, resource_id, start_ms, end_ms, cover_ms, title, body, created_at, updated_at)
      VALUES (@id, @videoId, @resourceId, @startMs, @endMs, @coverMs, @title, @body, @now, @now)`)
      .run({ ...note, coverMs: input.coverMs ?? null, now: new Date().toISOString() })
    const link = db.prepare('INSERT INTO video_note_tag(note_id, tag_id) VALUES (?, ?)')
    for (const tag of new Set(input.tags)) link.run(note.id, ensureTag(tag))
    if (input.screenshots?.length) saveScreenshots(note.id, input.screenshots, operationId)
    for (const playlist of input.playlists ?? []) changePlaylist({ action: 'add', playlist, ids: [note.id] })
    return get(note.id)!
  })()
}

function update(value: VideoNoteUpdate, operationId: string = randomUUID()): VideoNote {
  const parsed = videoNoteUpdateSchema.safeParse(value)
  if (!parsed.success) throw structuredError('INVALID_INPUT', '无效的笔记修改')
  const { id, patch } = parsed.data
  const db = getDb()
  return db.transaction(() => {
    const current = get(id)
    if (!current) throw structuredError('INVALID_INPUT', '笔记不存在')
    if (current.deletedAt || current.revision !== parsed.data.revision) {
      throw structuredError('VERSION_CONFLICT', '笔记已被修改，请查看最新版或另存为新笔记', { entityKind: 'videoNote', entityId: id })
    }
    const next = { ...current, ...patch }
    if (patch.relink) {
      const clip = current.startMs !== null
      const target = patch.relink
      if (current.status !== 'detached' || clip !== !!target.resourceId || clip !== (target.startMs !== undefined)) {
        throw structuredError('INVALID_INPUT', '请选择匹配的影片或资源并确认原时间')
      }
      next.videoId = target.videoId
      next.resourceId = target.resourceId ?? null
      next.startMs = target.startMs ?? null
      next.endMs = target.endMs ?? null
    }
    if (!validNoteCover(next)) {
      if (patch.coverMs != null) throw structuredError('INVALID_INPUT', '封面位置须在片段内')
      next.coverMs = null
    }
    if (next.startMs !== null && next.endMs === null) {
      if (patch.favorite) throw structuredError('INVALID_INPUT', '书签只支持位置和备注')
      if (current.endMs !== null) {
        next.title = ''
        next.tags = []
        next.favorite = false
      }
    }
    const checked = videoNoteInputSchema.safeParse({
      videoId: next.videoId, resourceId: next.resourceId ?? undefined,
      startMs: next.startMs ?? undefined, endMs: next.endMs ?? undefined,
      title: next.title, body: next.body, tags: next.tags,
      screenshots: patch.screenshots ?? current.screenshots?.map(shot => ({ id: shot.id, caption: shot.caption, fromNoteId: id }))
    })
    if (!checked.success) throw structuredError('INVALID_INPUT', '请保留笔记内容或设置有效的片段时间')
    const confirming = !!patch.relink || patch.confirmPosition || patch.startMs !== undefined || patch.endMs !== undefined
    if (confirming) checkTarget(checked.data)
    if (patch.confirmPosition && (current.status !== 'review' || !current.resourceId)) {
      throw structuredError('INVALID_INPUT', '当前片段无法确认位置')
    }
    if (patch.relink) {
      db.prepare(`UPDATE video_notes SET video_id = ?, resource_id = ?, original_code = NULL,
        original_title = NULL, original_version = NULL, original_part = NULL WHERE id = ?`)
        .run(next.videoId, next.resourceId, id)
    }
    db.prepare(`UPDATE video_notes SET title = ?, body = ?, start_ms = ?, end_ms = ?, cover_ms = ?,
      favorite = ?, needs_review = CASE WHEN ? THEN 0 ELSE needs_review END,
      revision = revision + 1, updated_at = ? WHERE id = ?`)
      .run(next.title, next.body, next.startMs, next.endMs, next.coverMs ?? null, Number(next.favorite), Number(confirming), new Date().toISOString(), id)
    if (patch.screenshots) saveScreenshots(id, patch.screenshots, operationId)
    if (patch.tags || next.tags !== current.tags) {
      const keep = new Set(next.tags)
      const unlink = db.prepare('DELETE FROM video_note_tag WHERE note_id = ? AND tag_id = (SELECT id FROM tags WHERE name = ?)')
      for (const tag of current.tags) {
        if (!keep.delete(tag)) unlink.run(id, tag)
      }
      const link = db.prepare('INSERT INTO video_note_tag(note_id, tag_id) VALUES (?, ?)')
      for (const tag of keep) link.run(id, ensureTag(tag))
    }
    for (const playlist of patch.playlists ?? []) changePlaylist({ action: 'add', playlist, ids: [id] })
    return get(id)!
  })()
}

function setTrashed({ id, revision }: VideoNoteRef, deleted: boolean): VideoNote {
  const db = getDb()
  return db.transaction(() => {
    const now = new Date().toISOString()
    const result = db.prepare(`UPDATE video_notes SET deleted_at = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? AND revision = ? AND (deleted_at IS NULL) = ? AND (deleted_at IS NULL OR deleted_at > ?)`)
      .run(deleted ? now : null, now, id, revision, Number(deleted), noteTrashCutoff())
    if (!result.changes) throw structuredError('VERSION_CONFLICT', '笔记状态已改变，请刷新后重试')
    return get(id)!
  })()
}

function purge({ id, revision }: VideoNoteRef): boolean {
  const result = getDb().prepare('DELETE FROM video_notes WHERE id = ? AND revision = ? AND deleted_at IS NOT NULL')
    .run(id, revision)
  if (!result.changes) throw structuredError('VERSION_CONFLICT', '回收站中的笔记已改变，请刷新后重试')
  return true
}

function previewShift(value: NoteShift) {
  const { resourceId, offsetMs } = noteShiftSchema.parse(value)
  const db = getDb()
  const source = db.prepare<[number], { seconds: number | null }>(
    'SELECT duration_seconds AS seconds FROM video_resources WHERE id = ?'
  ).get(resourceId)
  if (!source) throw structuredError('INVALID_INPUT', '原资源不存在')
  const durationMs = source.seconds ? Math.round(source.seconds * 1000) : null
  const items = db.prepare<[number], Pick<VideoNote, 'id' | 'generation' | 'revision' | 'endMs'> & { startMs: number }>(
    `SELECT id, generation, revision, start_ms AS startMs, end_ms AS endMs FROM video_notes
      WHERE resource_id = ? AND deleted_at IS NULL ORDER BY start_ms, generation`
  ).all(resourceId).map(row => {
    const nextStartMs = row.startMs + offsetMs
    const nextEndMs = row.endMs === null ? null : row.endMs + offsetMs
    if (!Number.isSafeInteger(nextEndMs ?? nextStartMs)) {
      throw structuredError('INVALID_INPUT', '偏移后时间过长，请减小偏移量')
    }
    const outOfBounds = nextStartMs < 0 || (durationMs !== null && (nextStartMs >= durationMs || (nextEndMs ?? 0) > durationMs))
    return { ...row, nextStartMs, nextEndMs, outOfBounds }
  })
  return { durationMs, items, token: digestRequest({ catalogId: readCatalogIdentity()?.catalogId ?? null, resourceId, offsetMs, durationMs, items }) }
}

function shift({ resourceId, offsetMs, token }: NoteShiftCommit) {
  const db = getDb()
  return db.transaction(() => {
    const preview = previewShift({ resourceId, offsetMs })
    if (token !== preview.token) throw structuredError('VERSION_CONFLICT', '片段位置已变，请重新预览')
    const apply = db.prepare(`UPDATE video_notes SET start_ms = ?, end_ms = ?, cover_ms = cover_ms + ?, needs_review = 0,
      revision = revision + 1, updated_at = ? WHERE id = ?`)
    const now = new Date().toISOString()
    let changed = 0
    for (const row of preview.items) {
      if (row.outOfBounds) continue
      changed += apply.run(row.nextStartMs, row.nextEndMs, offsetMs, now, row.id).changes
    }
    if (changed && offsetMs) {
      db.prepare('UPDATE video_note_sources SET offset_ms = offset_ms + ? WHERE resource_id = ?').run(offsetMs, resourceId)
      db.prepare(`INSERT INTO video_note_review_offsets(note_id, offset_ms)
        SELECT id, ? FROM video_notes WHERE resource_id = ? AND deleted_at IS NOT NULL
        ON CONFLICT(note_id) DO UPDATE SET offset_ms = offset_ms + excluded.offset_ms`).run(offsetMs, resourceId)
      db.prepare(`UPDATE video_notes SET needs_review = 1, revision = revision + 1
        WHERE resource_id = ? AND deleted_at IS NOT NULL`).run(resourceId)
    }
    return { changed, skipped: preview.items.length - changed }
  })()
}

function bulk(value: VideoNoteBulk) {
  const input = videoNoteBulkSchema.parse(value)
  return getDb().transaction(() => {
    let original: string | undefined
    for (const ref of input.notes) {
      const current = get(ref.id)
      if (!current || current.generation !== ref.generation || current.revision !== ref.revision || current.deletedAt) {
        throw structuredError('VERSION_CONFLICT', '所选笔记已变化，请刷新后重试')
      }
      if (input.action === 'relink') {
        if (current.status !== 'detached' || !current.detachedSource || original && original !== current.detachedSource) {
          throw structuredError('INVALID_INPUT', '只能批量关联原来属于同一影片或分盘的失联笔记')
        }
        original = current.detachedSource
        update({ id: ref.id, revision: ref.revision, patch: { relink: {
          videoId: input.videoId, resourceId: input.resourceId,
          startMs: current.startMs ?? undefined, endMs: current.endMs ?? undefined
        } } })
        continue
      }
      if (input.action === 'trash') {
        setTrashed(ref, true)
        continue
      }
      if (input.action === 'favorite') {
        update({ id: ref.id, revision: ref.revision, patch: { favorite: input.favorite } })
        continue
      }
      if (current.endMs === null) throw structuredError('INVALID_INPUT', '只能为片段修改标签')
      const tags = input.action === 'addTags' ? [...new Set([...current.tags, ...input.tags])]
        : current.tags.filter(tag => !input.tags.includes(tag))
      update({ id: ref.id, revision: ref.revision, patch: { tags } })
    }
    return { changed: input.notes.length, skipped: 0 }
  })()
}

export const videoNoteService = {
  source, playlists, changePlaylist, queue, storage,
  previewRemoval: (target: NoteRemovalTarget) => previewNoteRemoval(getDb(), target),
  bulk,
  previewShift, shift,
  list: (query: VideoNoteQuery) => readVideoNotes(getDb(), query),
  create, get, update, purge, tags: listNoteTagOptions,
  trash: (input: VideoNoteRef) => setTrashed(input, true),
  restore: (input: VideoNoteRef) => setTrashed(input, false)
}
