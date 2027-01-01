import type Database from 'better-sqlite3'
import type { VideoSelectionPage, VideoSelectionCard } from '@shared/catalogTypes'
import { videoCardsByIds } from './videoRepo'
import { playbackEditionLabel } from '@shared/playbackVersions'
import type { VideoResource } from '@shared/videoTypes'
import { canPlayBuiltinResource } from '@shared/videoResourceLinks'
import type { ManageOperationInput } from '@shared/manage/inputs'
import { getDb } from './database'
import { readSnapshotRevision } from './revisionReadCache'
import { readScopedSelection } from './scopedVideoCatalogRepo'
import { playlistVideoFilter, playlistVideoOrderBy } from './playlistRepo'
import type { Playlist } from '@shared/playlistTypes'

// Match the global detail route. Do not discard a playlist member with no active membership.
// Without the video lookup SQLite can walk the recent-items index once per film
// to satisfy ORDER BY. Sort only the memberships of this one film.
const preferredLibrary = `(SELECT m.library_id FROM library_video_memberships m INDEXED BY idx_library_video_memberships_video
  JOIN media_libraries l ON l.id=m.library_id
  WHERE m.video_id=v.id AND m.is_hidden=0 AND l.status='active' ORDER BY m.added_at DESC, m.library_id LIMIT 1)`

export function videoSelectionPage(
  { source, limit, offset }: ManageOperationInput<'videos.selectionPage'>,
  db: Database.Database = getDb()
): VideoSelectionPage | null {
  return db.transaction(() => {
    const readRevision = readSnapshotRevision(db)
    if (source.kind === 'ids') {
      const label = source.withLabels ? ", coalesce(v.code,'') || char(10) || coalesce(v.title,'') AS label" : ''
      const rows = db.prepare(`SELECT v.id AS videoId,${preferredLibrary} AS libraryId${label}
        FROM json_each(?) ids JOIN videos v ON v.id=ids.value ORDER BY ids.key`)
        .all(JSON.stringify(source.videoIds)) as VideoSelectionPage['items']
      return { readRevision, total: rows.length, items: rows.slice(offset, offset + limit) }
    }
    if (source.kind === 'actress') {
      if (!db.prepare('SELECT 1 FROM actresses WHERE id=?').get(source.actressId)) return null
      const from = `FROM video_actress va JOIN videos v ON v.id=va.video_id
        WHERE va.actress_id=? AND ${preferredLibrary} IS NOT NULL`
      const total = db.prepare(`SELECT count(*) ${from}`).pluck().get(source.actressId) as number
      const items = db.prepare(`SELECT v.id AS videoId,${preferredLibrary} AS libraryId
        ${from} ORDER BY v.release_date DESC, v.add_time DESC, v.id ASC LIMIT ? OFFSET ?`)
        .all(source.actressId, limit, offset) as VideoSelectionPage['items']
      return { readRevision, total, items }
    }
    if (source.kind === 'playlist') {
      const playlist = db.prepare('SELECT default_sort FROM playlists WHERE id=?')
        .get(source.playlistId) as Pick<Playlist, 'default_sort'> | undefined
      if (!playlist) return null
      const { filter, concrete } = playlistVideoFilter(source)
      const from = `FROM playlist_video pv JOIN videos v ON v.id=pv.video_id WHERE pv.playlist_id=?${filter}`
      const params = [source.playlistId, ...concrete]
      const total = db.prepare(`SELECT count(*) ${from}`).pluck().get(...params) as number
      const items = db.prepare(`SELECT v.id AS videoId,${preferredLibrary} AS libraryId
        ${from} ORDER BY ${playlistVideoOrderBy(playlist, source)} LIMIT ? OFFSET ?`)
        .all(...params, limit, offset) as VideoSelectionPage['items']
      return { readRevision, total, items }
    }
    if (source.works) {
      const { directorId, seriesId, makerOrganizationId, publisherOrganizationId } = source.query
      const entity = directorId ? 'directors' : seriesId ? 'series' : 'organizations'
      const id = directorId ?? seriesId ?? makerOrganizationId ?? publisherOrganizationId
      if (!id || !db.prepare(`SELECT 1 FROM ${entity} WHERE id=?`).get(id)) return null
    }
    const page = readScopedSelection(db, source.scope, source.query, limit, offset)
    return page && { ...page, readRevision }
  })()
}

/** Return display data only. Locators and the raw STRM path never leave the catalog. */
export function videoSelectionCards(
  { entries }: ManageOperationInput<'videos.selectionCards'>,
  db: Database.Database = getDb()
): VideoSelectionCard[] {
  return db.transaction(() => {
    const cards = new Map(videoCardsByIds(entries.map(item => item.videoId), db).map(card => [card.id, card]))
    const rows = db.prepare(`SELECT ids.key AS idx, v.id AS videoId, l.id AS libraryId, r.id, r.kind, r.is_missing,
        r.version_label,r.quality,r.edition,r.strm_source_path,coalesce(v.duration_seconds,r.duration_seconds) AS duration
      FROM json_each(?) ids JOIN videos v ON v.id=json_extract(ids.value,'$.videoId')
      LEFT JOIN library_video_memberships m ON m.video_id=v.id AND m.library_id=json_extract(ids.value,'$.libraryId') AND m.is_hidden=0
      LEFT JOIN media_libraries l ON l.id=m.library_id AND l.status='active'
      LEFT JOIN video_resources r ON r.video_id=v.id AND r.library_id=l.id AND
        CASE WHEN json_extract(ids.value,'$.resourceId') IS NULL THEN r.is_primary=1
        ELSE r.id=json_extract(ids.value,'$.resourceId') END
      ORDER BY ids.key`).all(JSON.stringify(entries)) as Array<{
        idx: number; videoId: number; libraryId: number | null; duration: number | null; id: number | null
      } & Pick<VideoResource, 'kind' | 'strm_source_path' | 'is_missing' | 'version_label' | 'quality' | 'edition'>>
    return rows.map(row => {
      const card = cards.get(row.videoId)!
      const pinned = entries[row.idx].resourceId != null
      const unavailable = !row.libraryId ? '媒体库不可用' : !row.id ? pinned ? '指定版本已失效' : '暂无默认资源'
        : row.is_missing ? '文件缺失' : !canPlayBuiltinResource(row) ? '不支持内置播放' : null
      const versionName = row.id ? row.version_label?.trim() || [playbackEditionLabel(card, row.edition), row.quality]
        .filter(Boolean).join(' · ') || (pinned ? '指定版本' : '默认版本') : null
      return { ...card, durationSeconds: row.duration, versionName, unavailable }
    })
  })()
}
