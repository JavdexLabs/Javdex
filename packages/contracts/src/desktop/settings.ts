import type { PlaybackRenderMode } from './playback'

export const DEFAULT_NETWORK_SEEK_PREVIEW = true

export type DesktopSettingsScope = 'thisComputer' | 'currentCatalog'

export interface FilmQueueSettings {
  filmAutoQueue?: boolean
  rememberFilmQueue?: boolean
  filmAutomaticStart?: import('./filmQueue').FilmAutomaticStart
  filmCountdown?: boolean
}

export interface ThisComputerSettings extends FilmQueueSettings {
  mode: 'local' | 'remote'
  remoteBaseUrl: string | null
  closeToTray: boolean
  theme: string
  playerPath: string | null
  /** Local file association preference. A legacy configuration without this field uses its saved path, when present. */
  useSystemPlayer?: boolean
  playerPreference: 'external' | 'builtin'
  playbackRenderMode?: PlaybackRenderMode
  playbackVolume: number
  resumePlayback: boolean
  networkSeekPreview?: boolean
  noteMotion?: boolean
  noteNetworkHover?: boolean
  onlineSubtitleSources?: import('./onlineSubtitles').SubtitleSources
  proxyUrl: string
  proxyUrlEnabled: boolean
  llmProxyUrl: string
  llmProxyUrlEnabled: boolean
}

export interface ThisComputerSettingsPatch extends FilmQueueSettings {
  mode?: 'local' | 'remote'
  remoteBaseUrl?: string | null
  playerPath?: string | null
  useSystemPlayer?: boolean
  playerPreference?: 'external' | 'builtin'
  playbackRenderMode?: PlaybackRenderMode
  resumePlayback?: boolean
  networkSeekPreview?: boolean
  noteMotion?: boolean
  noteNetworkHover?: boolean
  onlineSubtitleSources?: import('./onlineSubtitles').SubtitleSources
}

export interface ThisComputerSettingsUpdateResult {
  settings: ThisComputerSettings
  restartRequired: boolean
}

export interface RemoteConnectionProbeResult {
  status: 'reachable' | 'notBound' | 'versionMismatch' | 'notReady' | 'unavailable'
  message: string
  serverVersion: string | null
  serverId: string | null
  catalogId: string | null
}

export interface CurrentCatalogSettingsView {
  overviewStats: unknown
  browserAccessEnabled: boolean
}
