import type { SortDir } from '@shared/commonTypes'
import type { Playlist, PlaylistMetadata, PlaylistVideosPage, PlaylistPage, PlaylistPageQuery, PlaylistCreateInput, PlaylistDetail, PlaylistListItem, PlaylistUpdateInput, PlaylistVideoSortBy, PlaylistVideoMembership } from '@shared/playlistTypes'
import { getDb } from './database'
import {
  hydrateVideoListRows,
  hydrateVideoCardRows,
  videoCardSelect,
  type VideoCardProjectionRow,
  videoListSelectExtras,
  type VideoListProjectionRow
} from './videoListProjection'
import { readRelatedLinks, replaceRelatedLinks } from './relatedLinkStore'

type PlaylistVideoTarget = { playlistId: number; videoId: number }
type PlaylistVideoSort = { sortBy?: PlaylistVideoSortBy; sortDir?: SortDir }

function nowIso(): string {
  return new Date().toISOString()
}

function normalizePlaylistInput(input: PlaylistCreateInput): {
  name: string
  description: string | null
} {
  const name = input.name.trim()
  if (!name) throw new Error('清单名称不能为空')
  return {
    name,
    description: input.description?.trim() || null
  }
}

function playlistListSelect(extraSelect = ''): string {
  return `
    SELECT
      p.*, CASE WHEN p.system_kind='favorites' THEN '收藏' ELSE p.name END AS name,
      COUNT(pv.video_id) AS video_count,
      COALESCE(
        p.cover_path,
        (
          SELECT v.cover_path
          FROM playlist_video pv2
          JOIN videos v ON v.id = pv2.video_id
          WHERE pv2.playlist_id = p.id
            AND v.cover_path IS NOT NULL
            AND trim(v.cover_path) != ''
          ORDER BY pv2.position, pv2.added_at, pv2.video_id
          LIMIT 1
        )
      ) AS preview_cover_path
      ${extraSelect}
    FROM playlists p
    LEFT JOIN playlist_video pv ON pv.playlist_id = p.id
  `
}

export function createPlaylistRecord(
  input: PlaylistCreateInput,
  coverRelPath?: string | null
): number {
  const db = getDb()
  const normalized = normalizePlaylistInput(input)
  const createdAt = nowIso()
  return db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO playlists (name, description, cover_path, created_at, updated_at)
         VALUES (@name, @description, @coverPath, @createdAt, @updatedAt)`
      )
      .run({
        ...normalized,
        coverPath: coverRelPath ?? null,
        createdAt,
        updatedAt: createdAt
      })
    const id = Number(info.lastInsertRowid)
    if (input.links) {
      replaceRelatedLinks(db, 'playlist_links', 'playlist_id', id, input.links)
    }
    return id
  })()
}

export function updatePlaylistRecord(
  id: number,
  input: PlaylistUpdateInput,
  coverRelPath?: string | null
): string | null {
  const db = getDb()
  const current = getPlaylistById(id)
  if (!current) return null

  const normalized = normalizePlaylistInput(input)
  const shouldUpdateCover = input.removeCover === true || coverRelPath !== undefined
  if (current.system_kind) normalized.name = current.name
  const nextCoverPath = input.removeCover ? null : coverRelPath

  db.transaction(() => {
    db.prepare(
      `UPDATE playlists
       SET name = @name,
           description = @description,
           cover_path = CASE WHEN @shouldUpdateCover THEN @coverPath ELSE cover_path END,
           revision = revision + 1,
           updated_at = @updatedAt
       WHERE id = @id`
    ).run({
      id,
      ...normalized,
      shouldUpdateCover: shouldUpdateCover ? 1 : 0,
      coverPath: nextCoverPath ?? null,
      updatedAt: nowIso()
    })

    if ('links' in input && input.links !== undefined) {
      replaceRelatedLinks(db, 'playlist_links', 'playlist_id', id, input.links)
    }
  })()

  return shouldUpdateCover ? current.cover_path : null
}

export function listPlaylists(): PlaylistListItem[] {
  const db = getDb()
  return db
    .prepare(
      `${playlistListSelect()}
       GROUP BY p.id
       ORDER BY p.created_at DESC, p.id DESC`
    )
    .all() as PlaylistListItem[]
}

export function getPlaylistById(id: number): Playlist | null {
  const db = getDb()
  return (db.prepare("SELECT *, CASE WHEN system_kind='favorites' THEN '收藏' ELSE name END AS name FROM playlists WHERE id = ?").get(id) as Playlist | undefined) ?? null
}

export function playlistVideoOrderBy(playlist: Pick<Playlist, 'default_sort'>, sort: PlaylistVideoSort): string {
  const sortBy = sort.sortBy ?? playlist.default_sort
  if (sortBy === 'manual') return 'pv.position ASC, pv.added_at ASC, pv.video_id ASC'
  const sortDir = sort.sortDir === 'asc' ? 'ASC' : 'DESC'
  if (sortBy === 'release_date') {
    return `(v.release_date IS NULL OR trim(v.release_date) = '') ASC,
            v.release_date ${sortDir},
            pv.added_at DESC,
            pv.position DESC,
            pv.video_id DESC`
  }

  return `pv.added_at ${sortDir},
          pv.position ${sortDir},
          pv.video_id ${sortDir}`
}

export function getPlaylistDetail(id: number, sort: PlaylistVideoSort = {}): PlaylistDetail | null {
  const playlist = getPlaylistById(id)
  if (!playlist) return null
  const db = getDb()
  const orderBy = playlistVideoOrderBy(playlist, sort)
  const videos = db
    .prepare(
      `SELECT v.*${videoListSelectExtras()}
       FROM playlist_video pv
       JOIN videos v ON v.id = pv.video_id
       WHERE pv.playlist_id = ?
       ORDER BY ${orderBy}`
    )
    .all(id) as VideoListProjectionRow[]
  return {
    ...playlist,
    videos: hydrateVideoListRows(videos),
    links: readRelatedLinks(db, 'playlist_links', 'playlist_id', id)
  }
}

export function playlistVideoFilter(query: PlaylistPageQuery) {
  const kinds = [...new Set(query.resourceKinds ?? [])]
  const concrete = kinds.filter(kind => kind !== 'none')
  const alternatives: string[] = []
  if (concrete.length) alternatives.push(`EXISTS (SELECT 1 FROM video_resources vr
    WHERE vr.video_id = v.id AND vr.kind IN (${concrete.map(() => '?').join(',')}))`)
  if (kinds.includes('none')) alternatives.push('NOT EXISTS (SELECT 1 FROM video_resources vr WHERE vr.video_id = v.id)')
  const filter = alternatives.length ? ` AND (${alternatives.join(' OR ')})` : ''
  return { filter, concrete }
}

/** Bounded detail read: filtering and pagination precede expensive card projection. */
export function listPlaylistVideoPage(id: number, query: PlaylistPageQuery = {}): PlaylistVideosPage | null {
  const db = getDb()
  return db.transaction(() => {
    const playlist = db.prepare('SELECT default_sort FROM playlists WHERE id = ?').get(id) as Pick<Playlist, 'default_sort'> | undefined
    if (!playlist) return null
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 60)))
    const offset = Math.max(0, Math.trunc(query.offset ?? 0))
    const orderBy = playlistVideoOrderBy(playlist, query)
    const { filter, concrete } = playlistVideoFilter(query)
    const total = (db.prepare('SELECT COUNT(*) AS n FROM playlist_video WHERE playlist_id = ?').get(id) as { n: number }).n
    const filteredTotal = !filter ? total : (db.prepare(`SELECT COUNT(*) AS n
      FROM playlist_video pv JOIN videos v ON v.id = pv.video_id
      WHERE pv.playlist_id = ?${filter}`).get(id, ...concrete) as { n: number }).n
    const rows = db.prepare(`WITH page AS MATERIALIZED (
      SELECT pv.video_id, pv.added_at, pv.position FROM playlist_video pv
      JOIN videos v ON v.id = pv.video_id WHERE pv.playlist_id = ?${filter}
      ORDER BY ${orderBy} LIMIT ? OFFSET ?
    ) SELECT ${videoCardSelect()} FROM page pv JOIN videos v ON v.id = pv.video_id
      ORDER BY ${orderBy}`).all(id, ...concrete, limit, offset) as VideoCardProjectionRow[]
    return { videos: hydrateVideoCardRows(rows), total, filteredTotal, limit, offset }
  })()
}

export function getPlaylistMetadata(id: number, sort: PlaylistVideoSort = {}): PlaylistMetadata | null {
  const db = getDb()
  return db.transaction(() => {
    const playlist = getPlaylistById(id)
    if (!playlist) return null
    const orderBy = playlistVideoOrderBy(playlist, sort)
    const preview = db.prepare(`SELECT v.cover_path FROM playlist_video pv JOIN videos v ON v.id = pv.video_id
      WHERE pv.playlist_id = ? AND v.cover_path IS NOT NULL AND v.cover_path != ''
      ORDER BY ${orderBy} LIMIT 1`).get(id) as { cover_path: string } | undefined
    return { ...playlist, preview_cover_path: preview?.cover_path ?? null,
      links: readRelatedLinks(db, 'playlist_links', 'playlist_id', id) }
  })()
}

/** Combined read retained for callers needing one snapshot of metadata and the page. */
export function getPlaylistPage(id: number, query: PlaylistPageQuery = {}): PlaylistPage | null {
  return getDb().transaction(() => {
    const metadata = getPlaylistMetadata(id, query)
    const page = metadata ? listPlaylistVideoPage(id, query) : null
    return metadata && page ? { ...metadata, ...page } : null
  })()
}

export function listPlaylistsForVideo(videoId: number): PlaylistVideoMembership[] {
  const db = getDb()
  const rows = db
    .prepare(
      `${playlistListSelect(
        `, CASE WHEN EXISTS (
           SELECT 1 FROM playlist_video pvm
           WHERE pvm.playlist_id = p.id AND pvm.video_id = @videoId
         ) THEN 1 ELSE 0 END AS contains_video`
      )}
       GROUP BY p.id
       ORDER BY p.created_at DESC, p.id DESC`
    )
    .all({ videoId }) as Array<Omit<PlaylistVideoMembership, 'contains_video'> & {
      contains_video: 0 | 1
    }>
  return rows.map((row) => ({ ...row, contains_video: Boolean(row.contains_video) }))
}

export function addVideoToPlaylist({ playlistId, videoId }: PlaylistVideoTarget): boolean {
  const db = getDb()
  return db.transaction(() => appendPlaylistVideos(playlistId, [videoId]) > 0)()
}

/** Call inside the same transaction as the destination's version check. */
export function appendPlaylistVideos(playlistId: number, videoIds: readonly number[]): number {
  const db = getDb()
  const start = db.prepare('SELECT coalesce(max(position),-1)+1 FROM playlist_video WHERE playlist_id=?')
    .pluck().get(playlistId) as number
  const add = db.prepare(`INSERT INTO playlist_video(playlist_id,video_id,position,added_at)
    VALUES(?,?,?,?) ON CONFLICT(playlist_id,video_id) DO NOTHING`)
  const now = nowIso()
  let added = 0
  for (const id of videoIds) added += add.run(playlistId, id, start + added, now).changes
  if (added) db.prepare('UPDATE playlists SET revision=revision+1,updated_at=? WHERE id=?').run(now, playlistId)
  return added
}

export function removeVideoFromPlaylist({ playlistId, videoId }: PlaylistVideoTarget): boolean {
  const db = getDb()
  return db.transaction(() => {
    const info = db.prepare('DELETE FROM playlist_video WHERE playlist_id = ? AND video_id = ?').run(playlistId, videoId)
    if (info.changes) db.prepare('UPDATE playlists SET revision=revision+1,updated_at=? WHERE id=?').run(nowIso(), playlistId)
    return info.changes > 0
  })()
}

export function deletePlaylistRecord(id: number): string | null {
  const db = getDb()
  const playlist = getPlaylistById(id)
  if (!playlist) return null
  if (playlist.system_kind) throw new Error('默认清单不能删除，可以移出其中的影片')
  db.prepare('DELETE FROM playlists WHERE id = ?').run(id)
  return playlist.cover_path
}
