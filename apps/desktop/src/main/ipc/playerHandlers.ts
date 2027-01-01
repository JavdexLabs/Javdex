import { IPC } from '@shared/ipc-channels'
import type { PlayResult } from '@shared/libraryTypes'
import { createPlayerService } from '../services/playerService'
import { appCommandAdapter } from './appContractAdapter'
import type { CatalogBackend } from '../application/catalogBackend'
import type { DesktopSettingsStore } from '../application/desktopPorts'
import type { PlaybackTarget } from '@shared/desktop/playback'

export function registerPlayerHandlers(
  backend: CatalogBackend,
  settings: DesktopSettingsStore,
  openBuiltin: (target: PlaybackTarget, options?: import('../player/filmPlayback').FilmOpenOptions, current?: () => boolean) => Promise<PlayResult>,
  recentStarted?: (videoId: number) => Promise<void>,
  beginOpen?: () => () => boolean
): void {
  const service = createPlayerService({
    catalog: backend,
    readExternalPlayer: () => settings.read(),
    readPlayerPreference: async () => (await settings.read()).playerPreference,
    openBuiltin,
    beginOpen,
    externalStarted: async (videoId, current) => {
      if (!current()) return
      await recentStarted?.(videoId)
    }
  })
  appCommandAdapter.register(IPC.PLAYER_PLAY, async (libraryId, videoId, source, origin): Promise<PlayResult> =>
    service.playVideo(libraryId, videoId, source, origin))

  appCommandAdapter.register(IPC.PLAYER_REVEAL, (libraryId, videoId): PlayResult =>
    service.revealVideo(libraryId, videoId) as PlayResult
  )

  appCommandAdapter.register(
    IPC.PLAYER_OPEN_RESOURCE,
    async (libraryId, resourceId, videoId, player, origin): Promise<PlayResult> =>
      service.openResource(libraryId, resourceId, videoId, player, origin)
  )

  appCommandAdapter.register(
    IPC.PLAYER_REVEAL_RESOURCE,
    (libraryId, resourceId): PlayResult =>
      service.revealResource(libraryId, resourceId) as PlayResult
  )
}
