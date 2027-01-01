import type { FilmQueueDestination, FilmQueueSaveResult } from '@shared/desktop/filmQueue'
import type { PlaylistSelectionResult } from '@shared/playlistTypes'
import { DIRECT_ID_BATCH_MAX } from '@shared/protocol/limits'
import { expectedPlaylistVersion } from '@shared/protocol/versions'
import type { CatalogBackend } from '../application/catalogBackend'
import { ipcMutation } from '../application/mutationContext'

export async function saveFilmQueue(
  backend: CatalogBackend,
  videoIds: readonly number[],
  destination: FilmQueueDestination
): Promise<FilmQueueSaveResult> {
  if (!videoIds.length) throw new Error('请选择要保存的影片')
  const generation = backend.generation
  const catalogId = backend.identity.catalogId
  let added = 0
  let target = destination
  let last: PlaylistSelectionResult | undefined
  for (let offset = 0; offset < videoIds.length; offset += DIRECT_ID_BATCH_MAX) {
    if (backend.generation !== generation || backend.identity.catalogId !== catalogId) throw new Error('资料库已变化，已停止保存')
    const batch = videoIds.slice(offset, offset + DIRECT_ID_BATCH_MAX)
    try {
      last = 'name' in target
        ? await backend.playlists.saveSelection({ name: target.name, videoIds: batch }, ipcMutation())
        : await backend.playlists.saveSelection({ playlistId: target.playlistId, videoIds: batch },
          ipcMutation(undefined, expectedPlaylistVersion(target)))
    } catch (error) {
      if (!last || backend.generation !== generation || backend.identity.catalogId !== catalogId) throw error
      return { ...last, added, incomplete: true }
    }
    added += last.added
    target = { playlistId: last.playlistId, ...last.versions.P }
  }
  return { ...last!, added }
}
