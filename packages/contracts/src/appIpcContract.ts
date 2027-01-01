import type { ScanAuditSnapshotIdentity, ScanAuditIndexQuery, ScanAuditIndexPage, ScanAuditReadHeader, ScanAuditViewQuery, ScanAuditViewPage } from './scanAuditReadTypes'
import type { ClassificationPageQuery, ClassificationListPage } from './classificationTypes'
import type { NetworkProxyFeature, NetworkProxyRoute } from './networkProxy'
import type { WebAccessInput, WebAccessStatus } from './webTypes'
import { IPC } from './ipc-channels'
import type { ServerUpdateCommand, ServerUpdateSnapshot } from './serverUpdateTypes'
import type { ExpectedVersions } from './protocol/versions'
import type {
  ModelCandidate,
  ModelManagementApplyInput,
  ModelManagementApplyResult,
  ModelManagementSnapshot,
  ModelTestResult
} from './modelManagementTypes'
import type {
  AssetCryptoProgress,
  LibraryOverviewStats,
  LibraryPathRemovalPreview,
  LibraryScanAudit,
  LibraryScanEvent,
  LibraryScanLatestSnapshot,
  LibraryScanProgressEvent,
  ManualImportResult,
  PendingLibraryPathCleanup,
  PendingAuditIds,
  PendingScanQueueQuery,
  PendingScanQueuePage,
  PendingScanGroup,
  PendingScanGroupResolution,
  PendingScanGroupResolutionResult,
  PlayResult,
  RenameImportResult,
  ScanCompletionResult
} from './libraryTypes'
import type { TagListItem, TagLabel, TagOptionsQuery, TagOptionsPage, TagFilterOptionsPage, SortDir } from './commonTypes'
import type {
  PlaylistCreateInput,
  PlaylistDetail,
  PlaylistPage,
  PlaylistMetadata,
  PlaylistVideosPage,
  PlaylistPageQuery,
  PlaylistListItem,
  PlaylistListQuery,
  PlaylistListPage,
  PlaylistUpdateInput,
  PlaylistVideoMembership,
  PlaylistVideoSortBy
} from './playlistTypes'
import type {
  PluginDevAgentEvent,
  PluginDevAgentMessageInput,
  PluginDevAgentSnapshot,
  PluginDevAgentSessionResult,
  PluginDevAgentStartInput,
  PluginDevDryRunInput,
  PluginDevDryRunResult,
  PluginDevInstallInput
} from './pluginDevTypes'
import type { ScraperPluginDescriptor } from './scraperPluginTypes'
import type { RendererSettingsPatch, SettingsSnapshot } from './settingsTypes'
import type { StartupPasswordSettingsCommand, StartupPasswordSettingsStatus } from './desktop/startupPassword'
import type {
  DesktopSessionSnapshot,
  DesktopWriterClaimRequest,
  DesktopWriterClaimResult
} from './desktop/session'
import type {
  RemoteConnectionProbeResult,
  ThisComputerSettings,
  ThisComputerSettingsPatch,
  ThisComputerSettingsUpdateResult
} from './desktop/settings'
import type { VideoResourceImportTarget } from './videoTypes'
import type {
  LibraryCuratorMessageInput,
  LibraryCuratorResult,
  LibraryCuratorSnapshot,
  LibraryCuratorStartInput
} from './libraryCuratorTypes'
import type {
  PlaylistImportControlCommand,
  PlaylistImportSnapshot,
  PlaylistImportSnapshotChangedEvent,
  PlaylistImportStartInput
} from './playlistImportTypes'
import type {
  IpcContractArgs,
  IpcContractChannel,
  IpcContractResult,
  IpcEventChannel,
  IpcEventPayload
} from './typedIpcContract'
import type { ProjectPage, UpdateCheckState } from './updateTypes'
import type {
  ClassificationEntityRef,
  ClassificationImageCandidate,
  ClassificationImageInput,
  ClassificationImageUpdateResult,
  DirectorDetail,
  DirectorDeleteImpact,
  DirectorDeleteResult,
  DirectorListItem,
  DirectorListQuery,
  DirectorMergeInput,
  DirectorMergeResult,
  DirectorOption,
  DirectorProfileInput,
  DirectorUpdateInput,
  OrganizationCreateInput,
  OrganizationDeleteImpact,
  OrganizationDeleteResult,
  OrganizationDetail,
  OrganizationListItem,
  OrganizationListQuery,
  OrganizationMergeInput,
  OrganizationMergeOption,
  OrganizationMergeResult,
  OrganizationOption,
  OrganizationRole,
  OrganizationRoleRemovalImpact,
  OrganizationRoleRemovalResult,
  OrganizationUpdateInput,
  SeriesDetail,
  SeriesDeleteImpact,
  SeriesDeleteResult,
  SeriesListItem,
  SeriesListQuery,
  SeriesMergeInput,
  SeriesMergeResult,
  SeriesOption,
  SeriesProfileInput,
  SeriesUpdateInput
} from './classificationTypes'
import type {
  AgentMetadataApplyInput,
  AgentMetadataApplyOutcome,
  AgentMetadataDiscardInput,
  AgentMetadataDraft,
  AgentMetadataPlanInput,
  AgentMetadataResumeInput,
  AgentMetadataReview,
  AgentMetadataSnapshot,
  AgentMetadataSnapshotChangedEvent,
  AgentMetadataStartInput,
  AgentMetadataTarget
} from './agentMetadataTypes'

export interface RemoteImagePreviewResult {
  mimeType: string
  dataBase64: string
}

export interface AppIpcContract {
  [IPC.WEB_ACCESS_PAIR_OPEN]: { args: []; result: WebAccessStatus }
  [IPC.WEB_ACCESS_PAIR_CLOSE]: { args: []; result: WebAccessStatus }
  [IPC.WEB_ACCESS_PAIR_INSPECT]: { args: [string]; result: { name: string; expires: number; remember: boolean } }
  [IPC.WEB_ACCESS_PAIR_DECIDE]: { args: [string, boolean]; result: WebAccessStatus }
  [IPC.WEB_ACCESS_PLAYER_REMOVE]: { args: [string]; result: WebAccessStatus }
  [IPC.WEB_ACCESS_DEVICE_REMOVE]: { args: [string]; result: WebAccessStatus }
  [IPC.WEB_ACCESS_DEVICE_RENAME]: { args: [string, string]; result: WebAccessStatus }
  [IPC.WEB_ACCESS_DEVICE_RESET]: { args: []; result: WebAccessStatus }
  [IPC.WEB_ACCESS_STATUS]: { args: []; result: WebAccessStatus }
  [IPC.WEB_ACCESS_APPLY]: { args: [WebAccessInput]; result: WebAccessStatus }
  [IPC.WEB_ACCESS_REVOKE]: { args: []; result: WebAccessStatus }
  [IPC.SETTINGS_GET]: { args: []; result: SettingsSnapshot }
  [IPC.SETTINGS_UPDATE]: { args: [patch: RendererSettingsPatch]; result: SettingsSnapshot }
  [IPC.SETTINGS_STARTUP_PASSWORD]: { args: [command: StartupPasswordSettingsCommand]; result: StartupPasswordSettingsStatus }
  [IPC.BACKUP_CONTROL]: { args: [import('./protocol/backup').BackupRequest]; result: import('./protocol/backup').BackupResponse }
  [IPC.BACKUP_FILE]: { args: [import('./protocol/backup').DesktopBackupFileRequest]; result: import('./protocol/backup').DesktopBackupFileResult }
  [IPC.DESKTOP_SESSION_GET]: { args: []; result: DesktopSessionSnapshot }
  [IPC.DESKTOP_RECONNECT]: { args: []; result: DesktopSessionSnapshot }
  [IPC.DESKTOP_POINTER_TIMING]: { args: []; result: import('./desktop/input').PointerTiming }
  [IPC.DESKTOP_IMAGE_PREVIEW_ACTIVE]: { args: [layerId: string, active: boolean]; result: void }
  [IPC.THIS_COMPUTER_GET]: { args: []; result: ThisComputerSettings }
  [IPC.THIS_COMPUTER_UPDATE]: {
    args: [patch: ThisComputerSettingsPatch]
    result: ThisComputerSettingsUpdateResult
  }
  [IPC.THIS_COMPUTER_PROBE]: { args: [baseUrl: string]; result: RemoteConnectionProbeResult }
  [IPC.THIS_COMPUTER_RESTART]: { args: []; result: void }
  [IPC.THIS_COMPUTER_PICK_PLAYER]: { args: [currentPath: string | null]; result: string | null }
  [IPC.WRITER_CLAIM]: {
    args: [input: DesktopWriterClaimRequest]
    result: DesktopWriterClaimResult
  }
  [IPC.SETTINGS_PICK_FOLDER]: { args: []; result: string[] }
  [IPC.SETTINGS_LIBRARY_PATH_REMOVE_PREVIEW]: {
    args: [libraryId: number, rootId: number]
    result: LibraryPathRemovalPreview
  }
  [IPC.SETTINGS_LIBRARY_PATH_REMOVE_CONFIRM]: {
    args: [
      libraryId: number,
      rootId: number,
      expectedRevision: number,
      expectedImpactRevision: string
    ]
    result: PendingLibraryPathCleanup
  }
  [IPC.SETTINGS_MODEL_MANAGEMENT_GET]: { args: []; result: ModelManagementSnapshot }
  [IPC.LOCAL_MODELS_SNAPSHOT]: { args: []; result: import('./desktop/localModels').LocalModelSnapshot }
  [IPC.LOCAL_MODELS_COMMAND]: { args: [command: import('./desktop/localModels').LocalModelCommand]; result: import('./desktop/localModels').LocalModelSnapshot }
  [IPC.SETTINGS_MODEL_MANAGEMENT_APPLY]: {
    args: [input: ModelManagementApplyInput]
    result: ModelManagementApplyResult
  }
  [IPC.SETTINGS_MODEL_MANAGEMENT_DISCOVER_MODELS]: {
    args: [connectionId: string]
    result: ModelCandidate[]
  }
  [IPC.SETTINGS_MODEL_MANAGEMENT_TEST_MODEL]: {
    args: [modelRef: string]
    result: ModelTestResult
  }
  [IPC.SETTINGS_RECOVERY_REVEAL_BACKUP]: { args: []; result: boolean }
  [IPC.SETTINGS_PROXY_TEST]: { args: [feature: NetworkProxyFeature, route: NetworkProxyRoute]; result: string }
  [IPC.SETTINGS_OVERVIEW_STATS]: { args: []; result: LibraryOverviewStats }

  [IPC.APP_UPDATE_GET_STATE]: { args: []; result: UpdateCheckState }
  [IPC.SERVER_UPDATE_CONTROL]: { args: [command: ServerUpdateCommand]; result: ServerUpdateSnapshot }
  [IPC.APP_UPDATE_CHECK]: { args: []; result: UpdateCheckState }
  [IPC.APP_UPDATE_OPEN_RELEASE]: { args: []; result: boolean }
  [IPC.APP_UPDATE_OPEN_PROJECT_PAGE]: { args: [page: ProjectPage]; result: boolean }
  [IPC.EXTERNAL_LINK_OPEN]: { args: [url: string]; result: boolean }
  [IPC.APP_UPDATE_IGNORE_VERSION]: { args: [version: string]; result: UpdateCheckState }

  [IPC.SCAN_RUN]: {
    args: [libraryId: number, rootIds?: number[]]
    result: ScanCompletionResult
  }
  [IPC.SCAN_CANCEL]: { args: [runId: string]; result: boolean }
  [IPC.SCAN_ACTIVE_GET]: { args: []; result: LibraryScanProgressEvent[] }
  [IPC.SCAN_LATEST_GET]: {
    args: [libraryId: number]
    result: LibraryScanLatestSnapshot
  }
  [IPC.SCAN_AUDIT_HEADER]: { args: [libraryId: number]; result: ScanAuditReadHeader }
  [IPC.SCAN_AUDIT_PAGE]: { args: [snapshot: ScanAuditSnapshotIdentity, query: ScanAuditIndexQuery]; result: ScanAuditIndexPage }
  [IPC.SCAN_AUDIT_VIEW_PAGE]: { args: [snapshot: ScanAuditSnapshotIdentity, query: ScanAuditViewQuery]; result: ScanAuditViewPage }
  [IPC.SCAN_AUDIT_GET]: {
    args: [libraryId: number]
    result: LibraryScanAudit | null
  }
  [IPC.SCAN_AUDIT_REVEAL_FILE]: {
    args: [libraryId: number, filePath: string]
    result: PlayResult
  }
  [IPC.FILE_RENAME]: {
    args: [
      libraryId: number,
      rootId: number,
      oldPath: string,
      newName: string
    ]
    result: RenameImportResult
  }
  [IPC.FILE_IMPORT_MANUAL]: {
    args: [
      libraryId: number,
      rootId: number,
      filePath: string,
      code: string,
      target: VideoResourceImportTarget
    ]
    result: ManualImportResult
  }
  [IPC.PENDING_AUDIT_PRESENCE]: { args: [libraryId: number, ids: PendingAuditIds]; result: PendingAuditIds }
  [IPC.PENDING_SCAN_QUEUE_PAGE]: { args: [query: PendingScanQueueQuery]; result: PendingScanQueuePage }
  [IPC.PENDING_SCAN_QUEUE_COUNT]: { args: [libraryId?: number]; result: number }
  [IPC.PENDING_SCAN_GET]: { args: [libraryId: number, groupId: number]; result: PendingScanGroup | null }
  [IPC.PENDING_SCAN_LIST]: {
    args: [libraryId: number]
    result: PendingScanGroup[]
  }
  [IPC.PENDING_SCAN_RESOLVE]: {
    args: [libraryId: number, groupId: number, resolution: PendingScanGroupResolution]
    result: PendingScanGroupResolutionResult
  }

  [IPC.PLAYLIST_LIST_PAGE]: { args: [query: PlaylistListQuery]; result: PlaylistListPage }
  [IPC.PLAYLIST_LIST]: { args: []; result: PlaylistListItem[] }
  [IPC.PLAYLIST_GET]: {
    args: [id: number, sortBy?: PlaylistVideoSortBy, sortDir?: SortDir]
    result: PlaylistDetail | null
  }
  [IPC.PLAYLIST_METADATA]: { args: [id: number, sortBy?: PlaylistVideoSortBy, sortDir?: SortDir]; result: PlaylistMetadata | null }
  [IPC.PLAYLIST_VIDEO_PAGE]: { args: [id: number, query: PlaylistPageQuery]; result: PlaylistVideosPage | null }
  [IPC.PLAYLIST_GET_PAGE]: { args: [id: number, query: PlaylistPageQuery]; result: PlaylistPage | null }
  [IPC.PLAYLIST_CREATE]: { args: [input: PlaylistCreateInput]; result: number }
  [IPC.PLAYLIST_UPDATE]: { args: [id: number, input: PlaylistUpdateInput, expectedVersions?: ExpectedVersions]; result: boolean }
  [IPC.PLAYLIST_DELETE]: { args: [id: number, expectedVersions?: ExpectedVersions]; result: boolean }
  [IPC.PLAYLIST_LIST_FOR_VIDEO]: { args: [videoId: number]; result: PlaylistVideoMembership[] }
  [IPC.PLAYLIST_ADD_VIDEO]: { args: [playlistId: number, videoId: number, expectedVersions?: ExpectedVersions]; result: boolean }
  [IPC.PLAYLIST_REMOVE_VIDEO]: { args: [playlistId: number, videoId: number, expectedVersions?: ExpectedVersions]; result: boolean }

  [IPC.TAG_LIST]: { args: []; result: TagListItem[] }
  [IPC.TAG_LIST_MANUAL]: { args: []; result: TagListItem[] }
  [IPC.TAG_LABELS]: { args: [ids: number[]]; result: TagLabel[] }
  [IPC.TAG_FILTER_OPTIONS]: { args: [query: TagOptionsQuery]; result: TagFilterOptionsPage }
  [IPC.TAG_MANUAL_OPTIONS]: { args: [query: TagOptionsQuery]; result: TagOptionsPage }
  [IPC.ORGANIZATION_PAGE]: { args: [query: OrganizationListQuery & ClassificationPageQuery]; result: ClassificationListPage<OrganizationListItem> }
  [IPC.SERIES_PAGE]: { args: [query: SeriesListQuery & ClassificationPageQuery]; result: ClassificationListPage<SeriesListItem> }
  [IPC.ORGANIZATION_LIST]: {
    args: [query: OrganizationListQuery]
    result: OrganizationListItem[]
  }
  [IPC.ORGANIZATION_GET]: {
    args: [id: number, role: OrganizationRole]
    result: OrganizationDetail | null
  }
  [IPC.ORGANIZATION_OPTIONS]: {
    args: [search?: string]
    result: OrganizationOption[]
  }
  [IPC.ORGANIZATION_MERGE_OPTIONS]: {
    args: [search?: string]
    result: OrganizationMergeOption[]
  }
  [IPC.ORGANIZATION_CREATE]: { args: [input: OrganizationCreateInput]; result: number }
  [IPC.ORGANIZATION_UPDATE]: {
    args: [id: number, input: OrganizationUpdateInput, expectedVersions?: ExpectedVersions]
    result: boolean
  }
  [IPC.ORGANIZATION_MERGE]: {
    args: [input: OrganizationMergeInput, expectedVersions?: ExpectedVersions]
    result: OrganizationMergeResult
  }
  [IPC.ORGANIZATION_ROLE_REMOVE_PREVIEW]: {
    args: [id: number, role: OrganizationRole]
    result: OrganizationRoleRemovalImpact
  }
  [IPC.ORGANIZATION_ROLE_REMOVE]: {
    args: [id: number, role: OrganizationRole, planDigest?: string, expectedVersions?: ExpectedVersions]
    result: OrganizationRoleRemovalResult
  }
  [IPC.ORGANIZATION_DELETE_PREVIEW]: {
    args: [id: number]
    result: OrganizationDeleteImpact
  }
  [IPC.ORGANIZATION_DELETE]: {
    args: [id: number, planDigest?: string, expectedVersions?: ExpectedVersions]
    result: OrganizationDeleteResult
  }
  [IPC.DIRECTOR_PAGE]: { args: [query: DirectorListQuery & ClassificationPageQuery]; result: ClassificationListPage<DirectorListItem> }
  [IPC.DIRECTOR_LIST]: { args: [query: DirectorListQuery]; result: DirectorListItem[] }
  [IPC.DIRECTOR_GET]: { args: [id: number]; result: DirectorDetail | null }
  [IPC.DIRECTOR_OPTIONS]: { args: [search?: string]; result: DirectorOption[] }
  [IPC.DIRECTOR_CREATE]: { args: [input: DirectorProfileInput]; result: number }
  [IPC.DIRECTOR_UPDATE]: { args: [id: number, input: DirectorUpdateInput, expectedVersions?: ExpectedVersions]; result: boolean }
  [IPC.DIRECTOR_MERGE]: { args: [input: DirectorMergeInput, expectedVersions?: ExpectedVersions]; result: DirectorMergeResult }
  [IPC.DIRECTOR_DELETE_PREVIEW]: { args: [id: number]; result: DirectorDeleteImpact }
  [IPC.DIRECTOR_DELETE]: { args: [id: number, planDigest?: string, expectedVersions?: ExpectedVersions]; result: DirectorDeleteResult }
  [IPC.SERIES_LIST]: { args: [query: SeriesListQuery]; result: SeriesListItem[] }
  [IPC.SERIES_GET]: { args: [id: number]; result: SeriesDetail | null }
  [IPC.SERIES_OPTIONS]: { args: [search?: string]; result: SeriesOption[] }
  [IPC.SERIES_CREATE]: { args: [input: SeriesProfileInput]; result: number }
  [IPC.SERIES_UPDATE]: { args: [id: number, input: SeriesUpdateInput, expectedVersions?: ExpectedVersions]; result: boolean }
  [IPC.SERIES_MERGE]: { args: [input: SeriesMergeInput, expectedVersions?: ExpectedVersions]; result: SeriesMergeResult }
  [IPC.SERIES_DELETE_PREVIEW]: { args: [id: number]; result: SeriesDeleteImpact }
  [IPC.SERIES_DELETE]: { args: [id: number, planDigest?: string, expectedVersions?: ExpectedVersions]; result: SeriesDeleteResult }
  [IPC.CLASSIFICATION_IMAGE_PAGE]: { args: [entity: ClassificationEntityRef, query?: ClassificationPageQuery]; result: ClassificationListPage<ClassificationImageCandidate> }
  [IPC.CLASSIFICATION_IMAGE_CANDIDATES]: {
    args: [entity: ClassificationEntityRef]
    result: ClassificationImageCandidate[]
  }
  [IPC.CLASSIFICATION_IMAGE_SET]: {
    args: [entity: ClassificationEntityRef, input: ClassificationImageInput | null, expectedVersions?: ExpectedVersions]
    result: ClassificationImageUpdateResult
  }

  [IPC.PLUGIN_DEV_AGENT_START]: {
    args: [input: PluginDevAgentStartInput]
    result: PluginDevAgentSessionResult
  }
  [IPC.PLUGIN_DEV_AGENT_MESSAGE]: {
    args: [input: PluginDevAgentMessageInput]
    result: PluginDevAgentSessionResult
  }
  [IPC.PLUGIN_DEV_AGENT_CANCEL]: { args: [sessionId: string]; result: void }
  [IPC.PLUGIN_DEV_AGENT_RELEASE_BROWSER]: { args: [sessionId: string]; result: void }
  [IPC.PLUGIN_DEV_AGENT_SNAPSHOT]: {
    args: [sessionId?: string]
    result: PluginDevAgentSnapshot | null
  }
  [IPC.PLUGIN_DEV_AGENT_CLEAR_HISTORY]: { args: []; result: number }
  [IPC.PLUGIN_DEV_AGENT_DISCARD_UNRECOVERABLE]: { args: []; result: number }
  [IPC.PLUGIN_DEV_AGENT_EXPORT_WORK_LOG]: { args: [sessionId: string]; result: string | null }
  [IPC.PLUGIN_DEV_DRY_RUN]: { args: [input: PluginDevDryRunInput]; result: PluginDevDryRunResult }
  [IPC.PLUGIN_DEV_INSTALL]: {
    args: [input: PluginDevInstallInput]
    result: ScraperPluginDescriptor
  }
  [IPC.LIBRARY_CURATOR_START]: {
    args: [input?: LibraryCuratorStartInput]
    result: LibraryCuratorResult
  }
  [IPC.LIBRARY_CURATOR_MESSAGE]: {
    args: [input: LibraryCuratorMessageInput]
    result: LibraryCuratorResult
  }
  [IPC.LIBRARY_CURATOR_CANCEL]: { args: [runId: string]; result: void }
  [IPC.LIBRARY_CURATOR_SNAPSHOT]: {
    args: [runId?: string]
    result: LibraryCuratorSnapshot | null
  }
  [IPC.AGENT_METADATA_START]: {
    args: [input: AgentMetadataStartInput]
    result: AgentMetadataSnapshot
  }
  [IPC.AGENT_METADATA_RESUME]: {
    args: [input: AgentMetadataResumeInput]
    result: AgentMetadataSnapshot
  }
  [IPC.AGENT_METADATA_CANCEL]: { args: [runId: string]; result: void }
  [IPC.AGENT_METADATA_SNAPSHOT]: {
    args: [runId: string]
    result: AgentMetadataSnapshot | null
  }
  [IPC.AGENT_METADATA_FIND_READY]: {
    args: [target: AgentMetadataTarget]
    result: AgentMetadataDraft | null
  }
  [IPC.AGENT_METADATA_PLAN]: {
    args: [input: AgentMetadataPlanInput]
    result: AgentMetadataReview
  }
  [IPC.AGENT_METADATA_APPLY]: {
    args: [input: AgentMetadataApplyInput]
    result: AgentMetadataApplyOutcome
  }
  [IPC.AGENT_METADATA_DISCARD]: { args: [input: AgentMetadataDiscardInput]; result: void }

  [IPC.PLAYLIST_IMPORT_START]: {
    args: [input: PlaylistImportStartInput]
    result: PlaylistImportSnapshot
  }
  [IPC.PLAYLIST_IMPORT_SNAPSHOT]: {
    args: [runId?: string]
    result: PlaylistImportSnapshot | null
  }
  [IPC.PLAYLIST_IMPORT_CONTROL]: {
    args: [runId: string, command: PlaylistImportControlCommand]
    result: PlaylistImportSnapshot
  }

  [IPC.PLAYER_PLAY]: {
    args: [libraryId: number, videoId: number, source?: 'card', origin?: import('./desktop/filmQueue').FilmQueueSource]
    result: PlayResult
  }
  [IPC.PLAYBACK_AVAILABILITY]: { args: []; result: import('./desktop/playback').PlaybackAvailability }
  [IPC.FILM_QUEUE_COMMAND]: { args: [command: import('./desktop/filmQueue').FilmQueueCommand]; result: PlayResult }
  [IPC.FILM_QUEUE_PAGE]: { args: [query: import('./desktop/filmQueue').FilmQueuePageQuery & { catalogId: string }]; result: import('./desktop/filmQueue').FilmQueuePage }
  [IPC.FILM_QUEUE_SAVE]: { args: [input: import('./desktop/filmQueue').FilmQueueSave]; result: import('./desktop/filmQueue').FilmQueueSaveResult }
  [IPC.FILM_QUEUE_RANGE]: { args: [input: import('./desktop/filmQueue').FilmRange]; result: number[] }
  [IPC.FILM_QUEUE_STATE]: { args: []; result: import('./desktop/filmQueue').FilmQueueState }
  [IPC.RECENT_PLAYBACK_METADATA]: { args: []; result: import('./desktop/recentPlayback').RecentPlaybackMetadata }
  [IPC.RECENT_PLAYBACK_PAGE]: { args: [query: import('./desktop/recentPlayback').RecentPlaybackPageQuery]; result: PlaylistVideosPage }
  [IPC.RECENT_PLAYBACK_REMOVE]: { args: [videoId: number]; result: void }
  [IPC.RECENT_PLAYBACK_CLEAR]: { args: []; result: void }
  [IPC.PLAYBACK_OPEN]: { args: [target: import('./desktop/playback').PlaybackTarget, origin?: import('./desktop/filmQueue').FilmQueueSource]; result: PlayResult }
  [IPC.PLAYBACK_SNAPSHOT]: { args: []; result: import('./desktop/playback').PlaybackObservation }
  [IPC.PLAYBACK_PROBE_RESOLUTION]: {
    args: [command: import('./desktop/playback').ResolutionProbeCommand]
    result: import('./desktop/playback').VideoResolution | null
  }
  [IPC.PLAYBACK_COVER_FRAME]: { args: [command: import('./desktop/playback').CoverFrameCommand]; result: import('./desktop/playback').CoverFrame | null }
  [IPC.PLAYBACK_CONTROL]: { args: [sessionId: string, command: import('./desktop/playback').PlaybackControl]; result: void }
  [IPC.PLAYBACK_NOTE_MOTION]: { args: [command: import('./desktop/playback').NoteMotionCommand]; result: import('./desktop/playback').NoteMotionFrame | null }
  [IPC.PLAYBACK_NOTE_PREVIEW]: { args: [command: import('./desktop/playback').NotePreviewCommand]; result: string | null }
  [IPC.PLAYBACK_NOTE_CAPTURE]: { args: [command: import('./videoNotes').NoteCapture]; result: import('./videoNotes').NoteDraftShot }
  [IPC.PLAYBACK_NOTE_QUEUE]: { args: [sessionId: string]; result: import('./desktop/playback').NotePlaybackCommand | null }
  [IPC.PLAYBACK_NOTES]: { args: [command: import('./desktop/playback').NotePlaybackCommand]; result: PlayResult }
  [IPC.PLAYBACK_SEEK_PREVIEW]: { args: [sessionId: string, seconds: number | null, exact: boolean]; result: string | null }
  [IPC.PLAYBACK_VIEWPORT]: { args: [viewport: import('./desktop/playback').PlaybackViewport]; result: void }
  [IPC.PLAYBACK_SUBTITLE]: { args: [sessionId: string]; result: void }
  [IPC.PLAYBACK_AI_SUBTITLE_SNAPSHOT]: { args: []; result: import('./desktop/aiSubtitles').AiSubtitleSnapshot }
  [IPC.SUBTITLE_TASKS_SNAPSHOT]: { args: [target?: import('./desktop/playback').PlaybackTarget]; result: import('./desktop/subtitleTasks').SubtitleTasksSnapshot }
  [IPC.SUBTITLE_BATCH_CONTEXT]: { args: []; result: string }
  [IPC.SUBTITLE_BATCH_PREVIEW]: { args: [context: string, libraryId: number, videoId: number, resourceId: number | null, requestId: string]; result: import('./desktop/subtitleTasks').BatchSubtitlePreview }
  [IPC.SUBTITLE_BATCH_SUBMIT]: { args: [context: string, libraryId: number, output: import('./desktop/subtitleTasks').SubtitleOutput, items: import('./desktop/subtitleTasks').BatchSubtitleItem[]]; result: import('./desktop/subtitleTasks').BatchSubtitleResult[] }
  [IPC.SUBTITLE_INSPECTION_CANCEL]: { args: [requestId: string]; result: void }
  [IPC.SUBTITLE_TASKS_PREPARE]: { args: [target: import('./desktop/playback').PlaybackTarget, requestId: string]; result: import('./desktop/subtitleTasks').SubtitlePreparation }
  [IPC.SUBTITLE_TASKS_COMMAND]: { args: [command: import('./desktop/subtitleTasks').SubtitleTaskCommand]; result: import('./desktop/subtitleTasks').SubtitleTasksSnapshot }
  [IPC.SUBTITLE_ONLINE_OPEN]: { args: [target: import('./desktop/playback').PlaybackTarget]; result: import('./desktop/onlineSubtitles').OnlineSubtitleContext }
  [IPC.SUBTITLE_ONLINE_SEARCH]: { args: [scope: string, provider: import('./desktop/onlineSubtitles').SubtitleProvider, keyword: string]; result: import('./desktop/onlineSubtitles').OnlineCandidate[] }
  [IPC.SUBTITLE_ONLINE_LANGUAGES]: { args: [scope: string, id: string]; result: import('./desktop/onlineSubtitles').SubtitleVariant[] }
  [IPC.SUBTITLE_ONLINE_SAVE]: { args: [scope: string, id: string, action: import('./desktop/onlineSubtitles').OnlineSaveAction]; result: import('./desktop/onlineSubtitles').OnlineSaveResult }
  [IPC.SUBTITLE_ONLINE_PLAYBACK]: { args: [scope: string]; result: import('./desktop/onlineSubtitles').OnlineSubtitlePlayback | null }
  [IPC.SUBTITLE_ONLINE_USE]: { args: [scope: string, id: string, session: string]; result: void }
  [IPC.SUBTITLE_ONLINE_CLOSE]: { args: [scope: string]; result: void }
  [IPC.SUBTITLE_FILES_LIST]: { args: [target: import('./desktop/playback').PlaybackTarget]; result: import('./desktop/subtitleTasks').SubtitleFilesSnapshot }
  [IPC.SUBTITLE_FILES_ADD]: { args: [target: import('./desktop/playback').PlaybackTarget]; result: import('./desktop/subtitleTasks').SubtitleFilesSnapshot | null }
  [IPC.SUBTITLE_FILES_DELETE]: { args: [target: import('./desktop/playback').PlaybackTarget, revision: string]; result: import('./desktop/subtitleTasks').SubtitleFilesSnapshot }
  [IPC.PLAYBACK_SUBTITLE_REFRESH]: { args: [sessionId: string]; result: string | null }
  [IPC.PLAYBACK_AI_SUBTITLE_COMMAND]: { args: [sessionId: string, command: import('./desktop/aiSubtitles').AiSubtitleCommand]; result: import('./desktop/aiSubtitles').AiSubtitleSnapshot }
  [IPC.PLAYBACK_CLEAR_PROGRESS]: { args: [input: import('./desktop/playback').PlaybackClearProgress]; result: void }
  [IPC.PLAYER_REVEAL]: {
    args: [libraryId: number, videoId: number]
    result: PlayResult
  }
  [IPC.PLAYER_OPEN_RESOURCE]: {
    args: [libraryId: number, resourceId: number, videoId?: number, player?: 'external', origin?: import('./desktop/filmQueue').FilmQueueSource]
    result: PlayResult
  }
  [IPC.PLAYER_REVEAL_RESOURCE]: {
    args: [libraryId: number, resourceId: number]
    result: PlayResult
  }

  [IPC.ASSET_CRYPTO_SET]: { args: [enabled: boolean]; result: SettingsSnapshot }
  [IPC.ASSET_STORAGE_RELOCATE]: { args: [targetPath?: string | null]; result: SettingsSnapshot }
  [IPC.ASSET_FETCH_REMOTE_IMAGE]: { args: [url: string]; result: RemoteImagePreviewResult }
  [IPC.LLM_TRANSLATE_TO_CHINESE]: { args: [text: string]; result: string }
  [IPC.METADATA_TRANSLATION_MODEL]: { args: []; result: import('./desktop/metadataTranslationTasks').TranslationModelView }
  [IPC.METADATA_TRANSLATION_START]: { args: [import('./desktop/metadataTranslationTasks').TranslationStart]; result: import('./desktop/metadataTranslationTasks').TranslationStartResult }
  [IPC.METADATA_TRANSLATION_LIST]: { args: []; result: import('./desktop/metadataTranslationTasks').TranslationOverview }
  [IPC.METADATA_TRANSLATION_PAGE]: { args: [offset: number, filter?: import('./desktop/metadataTranslationTasks').TranslationReviewFilter]; result: import('./desktop/metadataTranslationTasks').TranslationTaskPage }
  [IPC.METADATA_TRANSLATION_BULK_TARGETS]: { args: [operation: import('./desktop/metadataTranslationTasks').TranslationBulkOperation]; result: import('./desktop/metadataTranslationTasks').TranslationFilmRef[] }
  [IPC.METADATA_TRANSLATION_SELECTION]: { args: []; result: import('./desktop/metadataTranslationTasks').TranslationFieldSelection[] }
  [IPC.METADATA_TRANSLATION_COMMAND]: { args: [import('./desktop/metadataTranslationTasks').TranslationTaskCommand]; result: import('./desktop/metadataTranslationTasks').TranslationDraftRef | undefined }
}

export interface AppIpcEventContract {
  [IPC.PLAYBACK_CHANGED]: import('./desktop/playback').PlaybackObservation
  [IPC.PLAYBACK_QUALITY_CHANGED]: number
  [IPC.FILM_QUEUE_CHANGED]: import('./desktop/filmQueue').FilmQueueState
  [IPC.RECENT_PLAYBACK_CHANGED]: null
  [IPC.METADATA_TRANSLATION_APPLIED]: null
  [IPC.PLAYBACK_AI_SUBTITLE_CHANGED]: import('./desktop/aiSubtitles').AiSubtitleSnapshot
  [IPC.LOCAL_MODELS_CHANGED]: import('./desktop/localModels').LocalModelSnapshot
  [IPC.APP_UPDATE_STATE_CHANGED]: UpdateCheckState
  [IPC.SCAN_PROGRESS]: LibraryScanProgressEvent
  [IPC.PERSONAL_COVERS_CHANGED]: number
  [IPC.SCAN_STATE_CHANGED]: LibraryScanEvent
  [IPC.PLUGIN_DEV_AGENT_EVENT]: PluginDevAgentEvent
  [IPC.ASSET_CRYPTO_PROGRESS]: AssetCryptoProgress
  [IPC.AGENT_METADATA_SNAPSHOT_CHANGED]: AgentMetadataSnapshotChangedEvent
  [IPC.PLAYLIST_IMPORT_SNAPSHOT_CHANGED]: PlaylistImportSnapshotChangedEvent
  [IPC.DESKTOP_SESSION_CHANGED]: DesktopSessionSnapshot
  [IPC.DESKTOP_IMAGE_PREVIEW_CLOSE]: string
}

export type AppIpcChannel = IpcContractChannel<AppIpcContract>
export type AppIpcArgs<Channel extends AppIpcChannel> = IpcContractArgs<AppIpcContract, Channel>
export type AppIpcResult<Channel extends AppIpcChannel> = IpcContractResult<AppIpcContract, Channel>
export type AppIpcEventChannel = IpcEventChannel<AppIpcEventContract>
export type AppIpcEvent<Channel extends AppIpcEventChannel> = IpcEventPayload<AppIpcEventContract, Channel>
