import type Database from 'better-sqlite3'
import type { PlaylistImportWriteInput } from '@shared/playlistImportCommit'
import { ensureVideoMembership } from '@library/db/libraryMembershipRepo'
import { appendRelatedLinks } from '@library/db/relatedLinkStore'
import { insertVideoWithDefaults } from '@library/db/playbackVersions'
import { readOriginalRecognition } from '@library/db/editionRecognitionSettings'

/** Formal catalog writes only. Preview validation and transport authorization stay with callers. */
export function writePlaylistImport(input: PlaylistImportWriteInput, database: Database.Database) {
  return database.transaction(() => {
    const library = database.prepare('SELECT status FROM media_libraries WHERE id = ?')
      .get(input.libraryId) as { status: string } | undefined
    if (!library || library.status !== 'active') throw new Error('TARGET_LIBRARY_UNAVAILABLE')
    const at = new Date().toISOString()
    let playlistId: number
    if (input.destination.kind === 'append') {
      playlistId = input.destination.playlistId
      const playlist = database.prepare('SELECT system_kind FROM playlists WHERE id = ?')
        .get(playlistId) as { system_kind: string | null } | undefined
      if (!playlist) {
        throw new Error('TARGET_PLAYLIST_NOT_FOUND')
      }
      if (playlist.system_kind) throw new Error('内置清单不支持从网页导入，请选择自定义清单。')
    } else {
      const name = input.destination.name.trim()
      if (!name) throw new Error('清单名称不能为空')
      playlistId = Number(database.prepare(
        'INSERT INTO playlists (name, cover_path, created_at, updated_at) VALUES (?, ?, ?, ?)'
      ).run(name, input.destination.coverPath ?? null, at, at).lastInsertRowid)
    }
    const playlistRelatedLinksAdded = appendRelatedLinks(
      database, 'playlist_links', 'playlist_id', playlistId, input.sourceLinks ?? []
    )
    const initialMembers = new Set((database.prepare('SELECT video_id FROM playlist_video WHERE playlist_id = ?')
      .all(playlistId) as Array<{ video_id: number }>).map(row => row.video_id))
    let nextPosition = (database.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM playlist_video WHERE playlist_id = ?')
      .get(playlistId) as { n: number }).n
    const originalRecognition = readOriginalRecognition(database, input.libraryId)
    const entries = input.entries.map(entry => {
      const created = entry.kind === 'create'
      const personalTarget = database.prepare("SELECT 1 FROM media_libraries WHERE id=? AND production_type='personal'").get(input.libraryId)
      if (created && personalTarget) throw new Error('个人拍摄库不能由清单创建无资源影片')
      const videoId = entry.kind === 'existing'
        ? entry.videoId : insertVideoWithDefaults(database, input.libraryId, entry.code, entry.title, originalRecognition)
      if (!database.prepare('SELECT 1 FROM videos WHERE id = ?').get(videoId)) throw new Error('MATCH_SNAPSHOT_STALE')
      const membershipAdded = (created || (!personalTarget && input.reusedMembership === 'ensure-target' &&
        !database.prepare(`SELECT 1 FROM library_video_memberships m JOIN media_libraries l ON m.library_id=l.id
          WHERE m.video_id=? AND l.production_type='personal'`).get(videoId))) && ensureVideoMembership({
        libraryId: input.libraryId, videoId, addedVia: 'manual'
      }, database)
      const relatedLinksAdded = appendRelatedLinks(database, 'video_links', 'video_id', videoId, entry.links ?? [])
      const addedToPlaylist = database.prepare(
        'INSERT OR IGNORE INTO playlist_video (playlist_id, video_id, position, added_at) VALUES (?, ?, ?, ?)'
      ).run(playlistId, videoId, nextPosition, at).changes > 0
      if (addedToPlaylist) nextPosition += 1
      return { videoId, created, membershipAdded, relatedLinksAdded, addedToPlaylist,
        alreadyInPlaylist: !addedToPlaylist && initialMembers.has(videoId) }
    })
    if (input.destination.kind === 'append' && (playlistRelatedLinksAdded || entries.some(entry => entry.addedToPlaylist))) {
      database.prepare('UPDATE playlists SET revision=revision+1,updated_at=? WHERE id=?').run(at, playlistId)
    }
    return { playlistId, playlistRelatedLinksAdded, entries }
  })()
}
