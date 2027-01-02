export interface FilmQueueEntry {
  videoId: number
  libraryId: number | null
  /** An explicit version. Omit to resolve this library's current default at playback. */
  resourceId?: number
}

export type FilmRepeat = 'off' | 'all' | 'one'

export type FilmQueueDestination = { name: string } | { playlistId: number; generation: number; revision: number }
export type FilmQueueSave = { catalogId: string; destination: FilmQueueDestination; videoIds?: number[] }
/** Only confirmed batches count. A retry appends to this same playlist. */
export type FilmQueueSaveResult = import('../playlistTypes').PlaylistSelectionResult & { incomplete?: true }

export type FilmListSource = { kind: 'recentAdded'; limit: number } | { kind: 'actress'; actressId: number } | {
  kind: 'catalog'
  scope: import('../mediaLibraryTypes').CatalogScope
  query: import('../videoTypes').VideoQuery
  /** Entity pages own their works predicate. Library filters remain manual selections. */
  works?: boolean
} | ({ kind: 'playlist'; playlistId: number } & Omit<import('../playlistTypes').PlaylistPageQuery, 'offset' | 'limit'>)

export type FilmQueueSource = FilmListSource | { kind: 'snapshot'; entries: FilmQueueEntry[] }
  | { kind: 'recent'; resourceKinds?: import('../videoTypes').VideoResourceFilter[] }

export interface FilmSelection {
  source: FilmQueueSource
  selection?: number[]
}

export type FilmRange = { catalogId: string; source?: FilmQueueSource; anchor: number; end: number }

export type FilmAutomaticStart = 'start' | 'resume' | 'ask'

export type FilmQueueRow = FilmQueueEntry & import('../catalogTypes').VideoSelectionCard & { position: number; resumeSeconds?: number; posterPath?: string | null }
export type FilmQueuePageQuery = { offset?: number; limit?: number; search?: string; videoId?: number; waiting?: boolean; next?: boolean }
export type FilmQueuePage = { items: FilmQueueRow[]; total: number; offset: number }

/** Queue observations are independent of the much faster playback clock. */
export interface FilmQueueState {
  catalogId: string
  revision: number
  total: number
  index: number
  current: FilmQueueEntry | null
  shuffle: boolean
  repeat: FilmRepeat
  ended: boolean
  countdown?: { target: FilmQueueEntry; seconds: number }
  build?: { done: number; total: number }
  failures: { videoId: number; reason: string }[]
  offline?: boolean
  serverId?: string
  audio?: { volume: number; muted: boolean }
  manualFailure?: { videoId: number; reason: string }
  allUnavailable?: boolean
  blocked: boolean
  blockedReason?: string
}

export type FilmQueueCommand = { catalogId: string } & FilmQueueAction
export type FilmQueueAction = (
  | { action: 'audio'; volume: number; muted: boolean }
  | { action: 'schedule'; selection: FilmSelection }
  | { action: 'move'; videoIds: number[]; beforeId: number | null | 'start' }
  | { action: 'remove' | 'playNext'; videoIds: number[] }
  | { action: 'version'; entry: FilmQueueEntry }
  | { action: 'mode'; repeat?: FilmRepeat; shuffle?: boolean }
  | { action: 'start'; selection: FilmSelection }
  | { action: 'pick'; videoId: number; presentation?: 'expanded' | 'docked' }
  | { action: 'restart'; presentation?: 'expanded' | 'docked' }
  | { action: 'clear' | 'next' | 'previous' | 'recheck' | 'refresh' | 'cancelBuild' | 'cancelCountdown' | 'playNow' }
)
