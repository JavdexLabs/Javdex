import type { PlaylistCreateInput, PlaylistUpdateInput } from '@shared/playlistTypes'
import {
  appendPlaylistVideos,
  createPlaylistRecord,
  deletePlaylistRecord,
  getPlaylistById,
  updatePlaylistRecord
} from '@library/db/playlistRepo'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { getDb } from '@library/db/database'
import type { ExpectedVersions } from '@shared/protocol/versions'
import { structuredError } from '@shared/protocol/errors'
import { assertExpectedPlaylistVersion, readPlaylistAggregateVersion } from './catalogAggregateVersion'

/** A saved selection contains film IDs only. Position, versions and playing order stay on the device. */
export function savePlaylistSelection(
  input: { videoIds: number[] } & ({ name: string } | { playlistId: number }),
  expected: ExpectedVersions,
  operationId?: string
) {
  const db = getDb()
  return db.transaction(() => {
    if (!input.videoIds.length) throw structuredError('INVALID_INPUT', '请选择要保存的影片', {}, operationId)
    if ('playlistId' in input) {
      assertExpectedPlaylistVersion(input.playlistId, expected, operationId, db)
      if (getPlaylistById(input.playlistId)?.system_kind) {
        throw structuredError('INVALID_INPUT', '请选择自定义清单', { field: 'playlistId' }, operationId)
      }
    }
    const playlistId = 'playlistId' in input ? input.playlistId : createPlaylistRecord({ name: input.name })
    if ('name' in input) db.prepare("UPDATE playlists SET default_sort='manual' WHERE id=?").run(playlistId)
    const added = appendPlaylistVideos(playlistId, input.videoIds)
    return { playlistId, added, versions: { P: readPlaylistAggregateVersion(playlistId)! } }
  })()
}

export function createPlaylist(input: PlaylistCreateInput): number {
  const name = input.name.trim()
  if (!name) throw new Error('清单名称不能为空')
  const normalized: PlaylistCreateInput = {
    ...input,
    name,
    description: input.description?.trim() || null
  }
  return mediaAssetStore.coordinateDatabaseChange(() => {
    const coverRelPath = normalized.coverSourcePath
      ? mediaAssetStore.importPlaylistCover(normalized.name, normalized.coverSourcePath)
      : null
    return createPlaylistRecord(normalized, coverRelPath)
  })
}

export function updatePlaylist(id: number, input: PlaylistUpdateInput): void {
  const name = input.name.trim()
  if (!name) throw new Error('清单名称不能为空')
  const normalized: PlaylistUpdateInput = {
    ...input,
    name,
    description: input.description?.trim() || null
  }
  mediaAssetStore.coordinateDatabaseChange(() => {
    const coverRelPath = normalized.coverSourcePath
      ? mediaAssetStore.importPlaylistCover(normalized.name, normalized.coverSourcePath)
      : undefined
    const oldCoverPath = updatePlaylistRecord(id, normalized, coverRelPath)
    if (oldCoverPath && oldCoverPath !== coverRelPath) {
      mediaAssetStore.deleteBestEffort(oldCoverPath)
    }
  })
}

export function deletePlaylist(id: number): void {
  mediaAssetStore.coordinateDatabaseChange(() => {
    const playlist = getPlaylistById(id)
    if (!playlist) return
    const coverPath = deletePlaylistRecord(id)
    mediaAssetStore.deleteBestEffort(coverPath)
  })
}
