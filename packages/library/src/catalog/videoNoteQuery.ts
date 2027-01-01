import { type VideoNoteQuery } from '@shared/videoNotes'
import { clipRuleSchema, type ClipRule } from '@shared/clipPlaylists'
import { structuredError } from '@shared/protocol/errors'
import { type getDb, noteTrashCutoff } from '@library/db/database'

export const sources = `FROM video_notes n LEFT JOIN videos v ON v.id = n.video_id
  LEFT JOIN video_resources r ON r.id = n.resource_id`

type Catalog = ReturnType<typeof getDb>

export function encodeRule(db: Catalog, rule: ClipRule) {
  const tag = db.prepare<[string], { id: number }>('SELECT id FROM tags WHERE name = ?')
  const tagIds = rule.tags?.map(name => {
    const row = tag.get(name)
    if (!row) throw structuredError('INVALID_INPUT', '筛选标签已删除，请重新选择')
    return row.id
  })
  return JSON.stringify({ rule, tagIds })
}

export function readRule(db: Catalog, playlistId: string) {
  const row = db.prepare<[string], { rule: string | null }>('SELECT rule FROM clip_playlists WHERE id = ?').get(playlistId)
  if (!row) throw structuredError('VERSION_CONFLICT', '片段清单已删除')
  if (!row.rule) return { rule: null, invalidRule: false }
  const saved = JSON.parse(row.rule) as { rule: ClipRule; tagIds?: number[] }
  const rule = clipRuleSchema.parse(saved.rule)
  let invalidRule = false
  if (saved.tagIds?.length) {
    const tag = db.prepare<[number], { name: string }>('SELECT name FROM tags WHERE id = ?')
    rule.tags = saved.tagIds.map((id, index) => {
      const found = tag.get(id)
      if (!found) invalidRule = true
      return found?.name ?? saved.rule.tags![index]
    })
  }
  if (rule.libraryIds?.length && db.prepare(`SELECT 1 FROM json_each(?) r
    WHERE NOT EXISTS (SELECT 1 FROM media_libraries WHERE id = r.value) LIMIT 1`).get(JSON.stringify(rule.libraryIds))) {
    invalidRule = true
  }
  return { rule, invalidRule }
}

function narrow(query: VideoNoteQuery, where: string[], args: (string | number)[]) {
  if (query.search) {
    const contains = (column: string) => {
      args.push(query.search!)
      return `instr(lower(${column}), lower(?)) > 0`
    }
    const fields = [contains('n.title'), contains('n.body')]
    if (query.global) {
      fields.push(`EXISTS (SELECT 1 FROM video_note_tag nt JOIN tags t ON t.id = nt.tag_id
        WHERE nt.note_id = n.id AND ${contains('t.name')})`)
    } else {
      fields.push(contains('COALESCE(v.title, n.original_title)'), contains('COALESCE(v.code, n.original_code)'))
    }
    where.push('(' + fields.join(' OR ') + ')')
  }
  if (query.kind === 'film') where.push('n.start_ms IS NULL')
  if (query.kind === 'clip') where.push('n.start_ms IS NOT NULL')
  if (query.kind === 'point') where.push('n.start_ms IS NOT NULL AND n.end_ms IS NULL')
  if (query.kind === 'range') where.push('n.end_ms IS NOT NULL')
  if (query.tags?.length) {
    const tags = [...new Set(query.tags)]
    where.push(`(SELECT COUNT(*) FROM video_note_tag nt JOIN tags t ON t.id = nt.tag_id
      WHERE nt.note_id = n.id AND t.name IN (SELECT value FROM json_each(?))) = ?`)
    args.push(JSON.stringify(tags), tags.length)
  }
  if (query.favorite !== undefined) { where.push('n.favorite = ?'); args.push(Number(query.favorite)) }
  if (query.hasText !== undefined) {
    if (!query.hasText) where.push('n.start_ms IS NOT NULL')
    // Match String.trim() in the editor, including the full-width space used by CJK input methods.
    const spaces = 'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)'
    where.push(`(trim(n.title, ${spaces}) <> '' OR trim(n.body, ${spaces}) <> '') = ?`)
    args.push(Number(query.hasText))
  }
  if (query.status === 'missing') where.push('r.is_missing = 1')
  if (query.status === 'review') where.push('n.needs_review = 1 AND r.is_missing = 0')
  if (query.status === 'available') where.push('n.video_id IS NOT NULL AND n.needs_review = 0 AND COALESCE(r.is_missing, 0) = 0')
  if (query.hasScreenshots !== undefined) {
    where.push('EXISTS (SELECT 1 FROM video_note_screenshots s WHERE s.note_id = n.id) = ?')
    args.push(Number(query.hasScreenshots))
  }
  if (query.minDurationMs !== undefined) { where.push('n.end_ms - n.start_ms >= ?'); args.push(query.minDurationMs) }
  if (query.maxDurationMs !== undefined) { where.push('n.end_ms - n.start_ms <= ?'); args.push(query.maxDurationMs) }
  if (query.createdFrom) { where.push('n.created_at >= ?'); args.push(new Date(query.createdFrom).toISOString()) }
  if (query.createdBefore) { where.push('n.created_at < ?'); args.push(new Date(query.createdBefore).toISOString()) }
  if (query.videoId !== undefined) { where.push('n.video_id = ?'); args.push(query.videoId) }
  if (query.resourceId !== undefined) { where.push('n.resource_id = ?'); args.push(query.resourceId) }
  if (query.global || query.libraryIds?.length) {
    const selection = query.libraryIds?.length ? 'AND m.library_id IN (SELECT value FROM json_each(?))' : ''
    where.push(`EXISTS (SELECT 1 FROM library_video_memberships m
      JOIN media_libraries library ON library.id = m.library_id
      WHERE m.video_id = n.video_id AND (n.start_ms IS NULL OR m.library_id = r.library_id)
        AND m.is_hidden = 0 AND library.status = 'active' ${selection})`)
    if (query.libraryIds?.length) args.push(JSON.stringify(query.libraryIds))
  }
}

function sortOrder(query: VideoNoteQuery) {
  const position = query.direction === 'desc' ? 'n.start_ms DESC, n.generation DESC' : 'n.start_ms, n.generation'
  const dir = query.direction === 'asc' ? 'ASC' : 'DESC'
  return {
    created: `n.created_at ${dir}, n.generation ${dir}`,
    updated: `n.updated_at ${dir}, n.generation ${dir}`,
    video: `COALESCE(v.title, n.original_title, v.code, n.original_code) COLLATE NOCASE ${query.direction === 'desc' ? 'DESC' : 'ASC'},
      n.video_id, n.original_title, n.original_code, n.created_at DESC, n.generation DESC`,
    duration: `n.end_ms IS NULL, n.end_ms - n.start_ms ${dir}, n.generation DESC`,
    position: query.resourceId ? position : `r.library_id, n.video_id,
      CASE WHEN r.version_key IS NULL THEN r.is_primary ELSE
        (SELECT max(p.is_primary) FROM video_resources p
          WHERE p.library_id = r.library_id AND p.video_id = r.video_id AND p.version_key = r.version_key) END DESC,
      CASE WHEN r.version_key IS NULL THEN r.id ELSE
        (SELECT p.id FROM video_resources p
          WHERE p.library_id = r.library_id AND p.video_id = r.video_id AND p.version_key = r.version_key
          ORDER BY coalesce(p.part_number, 1), p.id LIMIT 1) END,
      coalesce(r.part_number, 1), n.resource_id, ${position}`
  }[query.sort ?? 'created']
}

export function noteSelection(db: Catalog, query: VideoNoteQuery) {
  const { rule, invalidRule } = query.playlistId ? readRule(db, query.playlistId) : { rule: null, invalidRule: false }
  const where: string[] = []
  const args: (string | number)[] = []
  if (rule) {
    where.push('n.deleted_at IS NULL', 'n.video_id IS NOT NULL', 'n.end_ms IS NOT NULL')
    if (invalidRule) where.push('0')
    else narrow(rule, where, args)
  } else if (query.playlistId) {
    where.push('member.playlist_id = ?', '(n.deleted_at IS NULL OR n.deleted_at > ?)')
    args.push(query.playlistId, noteTrashCutoff())
  } else if (query.section === 'attention') {
    where.push(`((n.deleted_at IS NULL AND (n.video_id IS NULL OR n.needs_review OR r.is_missing))
      OR ((n.deleted_at > ? OR (n.deleted_at IS NULL AND n.end_ms IS NULL))
        AND EXISTS (SELECT 1 FROM clip_playlist_notes members WHERE members.note_id = n.id)))`)
    args.push(noteTrashCutoff())
  } else if (query.section === 'trash') {
    where.push('n.deleted_at > ?')
    args.push(noteTrashCutoff())
  } else {
    where.push('n.deleted_at IS NULL', query.section === 'detached' ? 'n.video_id IS NULL' : 'n.video_id IS NOT NULL')
  }
  narrow(query, where, args)
  const manual = query.playlistId && !rule
  const order = manual && !query.sort ? 'member.position' : sortOrder(query.sort ? query : rule ?? query)
  const members = manual ? 'JOIN clip_playlist_notes member ON member.note_id = n.id' : ''
  const filter = `${sources} ${members} WHERE ${where.join(' AND ')}`
  return { filter, args, order, rule, invalidRule }
}
