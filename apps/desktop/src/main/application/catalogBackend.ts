import type { DesktopCapabilityMap } from '@shared/desktop/capabilities'
import type {
  DesktopSession,
  DesktopWriterClaimRequest,
  DesktopWriterClaimResult
} from '@shared/desktop/session'
import type { CatalogOperationInput } from './catalogOperationInputs'
import type { CatalogOperationResults } from './catalogOperationResults'
import type { HandshakeResult } from '@shared/protocol/handshake'
import type { CatalogIdentity } from '@shared/protocol/identity'
import type { ExpectedVersions } from '@shared/protocol/versions'
import type { WriterClaimInput, WriterClaimResult, WriterStatus } from '@shared/protocol/writer'
import type { StructuredError } from '@shared/protocol/errors'

export interface MutationContext {
  operationId: string
  expectedVersions: ExpectedVersions
  signal?: AbortSignal
}

export interface CatalogQueryContext {
  signal?: AbortSignal
}

type Query<K extends keyof CatalogOperationResults> = (
  input: CatalogOperationInput<K>,
  ctx?: CatalogQueryContext
) => Promise<CatalogOperationResults[K]>
type Command<K extends keyof CatalogOperationResults> = (
  input: CatalogOperationInput<K>,
  ctx: MutationContext
) => Promise<CatalogOperationResults[K]>

export interface CatalogQueries {
  homeLoad: Query<'home.load'>
  homeSearch: Query<'home.search'>
  listVideos: Query<'videos.list'>
  videoSelectionCards: Query<'videos.selectionCards'>
  videoSelectionPage: Query<'videos.selectionPage'>
  videoCardsByIds: Query<'videos.cardsByIds'>
  getVideo: Query<'videos.get'>
  listVideoYears: Query<'videos.years'>
  resolveScrapeFields: Query<'scrape.fields'>
  listVideoSources: Query<'videos.sources'>
  getResource: Query<'videos.getResource'>
  listTags: Query<'tags.list'>
  listManualTags: Query<'tags.listManual'>
  tagLabels: Query<'tags.labels'>
  tagFilterOptions: Query<'tags.filterOptions'>
  tagManualOptions: Query<'tags.manualOptions'>
  overviewStats: Query<'catalog.overviewStats'>
}

export interface CatalogVideoCommands {
  edit: (input: CatalogOperationInput<'videos.edit'>, ctx: MutationContext, localCover?: Buffer) => Promise<CatalogOperationResults['videos.edit']>
  applyTranslation: Command<'videos.applyTranslation'>
  translationTargets: Query<'videos.translationTargets'>
  clearMeta: Command<'videos.clearMeta'>
  markScrapeSuccess: Command<'videos.markScrapeSuccess'>
  markScrapeFailed: Command<'videos.markScrapeFailed'>
  setRating: Command<'videos.setRating'>
  setPoster: Command<'videos.setPoster'>
  importSamples: Command<'videos.importSamples'>
  deleteSample: Command<'videos.deleteSample'>
  addManualTag: Command<'videos.addManualTag'>
  addExistingManualTag: Command<'videos.addExistingManualTag'>
  removeManualTag: Command<'videos.removeManualTag'>
  correctImport: Command<'videos.correctImport'>
  importResource: Command<'videos.importResource'>
  updateResource: Command<'videos.updateResource'>
  updateLocalResourceLabel: Command<'videos.updateLocalResourceLabel'>
  organize: Command<'videos.organize'>
  fillMissingResourceQuality: Command<'videos.fillMissingResourceQuality'>
  setPrimaryResource: Command<'videos.setPrimaryResource'>
  removeResource: Command<'videos.removeResource'>
  previewRemoveFromLibrary: Query<'videos.previewRemoveFromLibrary'>
  removeFromLibrary: Command<'videos.removeFromLibrary'>
  previewMoveResource: Query<'videos.previewMoveResource'>
  moveResource: Command<'videos.moveResource'>
  previewDeleteGlobal: Query<'videos.previewDeleteGlobal'>
  deleteGlobal: Command<'videos.deleteGlobal'>
  merge: Command<'videos.merge'>
  splitResource: Command<'videos.splitResource'>
  applyScrapeCandidate: Command<'videos.applyScrapeCandidate'>
}

export interface CatalogActressCommands {
  list: Query<'actresses.list'>
  listPage: Query<'actresses.listPage'>
  pickerPage: Query<'actresses.pickerPage'>
  pickerGet: Query<'actresses.pickerGet'>
  get: Query<'actresses.get'>
  profile: Query<'actresses.profile'>
  metadata: Query<'actresses.metadata'>
  videoPage: Query<'actresses.videoPage'>
  galleryPage: Query<'actresses.galleryPage'>
  avatarSourceInfo: Query<'actresses.avatarSourceInfo'>
  mergeCandidates: Query<'actresses.mergeCandidates'>
  edit: Command<'actresses.edit'>
  delete: Command<'actresses.delete'>
  deleteBatch: Command<'actresses.deleteBatch'>
  deletePreview: Query<'actresses.deletePreview'>
  clearMeta: Command<'actresses.clearMeta'>
  importGallery: Command<'actresses.importGallery'>
  deleteGallery: Command<'actresses.deleteGallery'>
  setPoster: Command<'actresses.setPoster'>
  merge: Command<'actresses.merge'>
  markScrapeSuccess: Command<'actresses.markScrapeSuccess'>
  markScrapeFailed: Command<'actresses.markScrapeFailed'>
  applyCrop: Command<'actresses.applyCrop'>
  applyScrapeCandidate: Command<'actresses.applyScrapeCandidate'>
  submitConflict: Command<'actressConflicts.submit'>
  testTargetPage: Query<'actresses.testTargetPage'>
  conflictList: Query<'actressConflicts.list'>
  conflictQueuePage: Query<'actressConflicts.queuePage'>
  conflictGet: Query<'actressConflicts.get'>
  conflictCount: Query<'actressConflicts.count'>
  conflictSummary: Query<'actressConflicts.summary'>
  inspectName: Query<'actressConflicts.inspectName'>
  discardConflict: Command<'actressConflicts.discard'>
  validateIllegal: Command<'actressConflicts.validateIllegal'>
  resolveConflict: Command<'actressConflicts.resolve'>
}

export interface CatalogClassificationCommands {
  listOrganizations: Query<'organizations.list'>
  pageOrganizations: Query<'organizations.page'>
  getOrganization: Query<'organizations.get'>
  createOrganization: Command<'organizations.create'>
  updateOrganization: Command<'organizations.update'>
  mergeOrganizations: Command<'organizations.merge'>
  deleteOrganization: Command<'organizations.delete'>
  organizationOptions: Query<'organizations.options'>
  organizationMergeOptions: Query<'organizations.mergeOptions'>
  organizationRoleRemovePreview: Query<'organizations.roleRemovePreview'>
  organizationRoleRemove: Command<'organizations.roleRemove'>
  organizationDeletePreview: Query<'organizations.deletePreview'>
  listDirectors: Query<'directors.list'>
  pageDirectors: Query<'directors.page'>
  getDirector: Query<'directors.get'>
  createDirector: Command<'directors.create'>
  updateDirector: Command<'directors.update'>
  mergeDirectors: Command<'directors.merge'>
  deleteDirector: Command<'directors.delete'>
  directorOptions: Query<'directors.options'>
  directorDeletePreview: Query<'directors.deletePreview'>
  listSeries: Query<'series.list'>
  pageSeries: Query<'series.page'>
  getSeries: Query<'series.get'>
  createSeries: Command<'series.create'>
  updateSeries: Command<'series.update'>
  mergeSeries: Command<'series.merge'>
  deleteSeries: Command<'series.delete'>
  seriesOptions: Query<'series.options'>
  seriesDeletePreview: Query<'series.deletePreview'>
  imagePage: Query<'classificationImages.page'>
  imageCandidates: Query<'classificationImages.candidates'>
  setImage: Command<'classificationImages.set'>
}

export interface CatalogPlaylistCommands {
  list: Query<'playlists.list'>
  listPage: Query<'playlists.listPage'>
  get: Query<'playlists.get'>
  getPage: Query<'playlists.getPage'>
  metadata: Query<'playlists.metadata'>
  videoPage: Query<'playlists.videoPage'>
  listForVideo: Query<'playlists.listForVideo'>
  create: Command<'playlists.create'>
  update: Command<'playlists.update'>
  delete: Command<'playlists.delete'>
  saveSelection: Command<'playlists.saveSelection'>
  addVideo: Command<'playlists.addVideo'>
  removeVideo: Command<'playlists.removeVideo'>
  applyImport: Command<'playlists.applyImport'>
}

export interface CatalogLibraryCommands {
  list: Query<'libraries.list'>
  get: Query<'libraries.get'>
  networkPreview: Query<'libraries.networkPreview'>
  networkCommit: Command<'libraries.networkCommit'>
  browseMount: Query<'libraries.browseMount'>
  create: Command<'libraries.create'>
  coverTargets: Query<'libraries.coverTargets'>
  fillCover: Command<'libraries.fillCover'>
  update: Command<'libraries.update'>
  updateConfig: Command<'libraries.updateConfig'>
  addRoot: Command<'libraries.addRoot'>
  updateRoot: Command<'libraries.updateRoot'>
  removeRoot: Command<'libraries.removeRoot'>
  previewRootRemoval: Query<'libraries.removeRootPreview'>
  cancelRootRemoval: Command<'libraries.cancelRootRemoval'>
  archive: Command<'libraries.archive'>
  restore: Command<'libraries.restore'>
  deletePreview: Query<'libraries.deletePreview'>
  delete: Command<'libraries.delete'>
  runScan: Command<'scans.run'>
  cancelScan: Command<'scans.cancel'>
  latestScan: Query<'scans.getLatest'>
  auditGet: Query<'scans.auditGet'>
  auditHeader: Query<'scans.auditHeader'>
  auditPage: Query<'scans.auditPage'>
  auditViewPage: Query<'scans.auditViewPage'>
  getPendingScan: Query<'pendingScan.get'>
  listPendingScans: Query<'pendingScan.list'>
  pagePendingScanQueue: Query<'pendingScan.queuePage'>
  countPendingScanQueue: Query<'pendingScan.queueCount'>
  pendingAuditPresence: (
    input: {
      libraryId: number
      groupIds: number[]
      scrapeIds: number[]
    },
    ctx?: CatalogQueryContext
  ) => Promise<{ groupIds: number[]; scrapeIds: number[] }>
  previewRenameFile: Query<'files.renamePreview'>
  renameFile: Command<'files.rename'>
  importManual: Command<'files.importManual'>
  resolvePendingScan: Command<'pendingScan.resolve'>
}

export interface CatalogNfoCommands {
  getOptions: Query<'nfo.getOptions'>
  updatePreferences: Command<'nfo.updatePreferences'>
  plan: Command<'nfo.plan'>
  discardPlan: Command<'nfo.discardPlan'>
  start: Command<'nfo.start'>
  terminate: Command<'nfo.terminate'>
  state: Query<'nfo.state'>
}

export interface CatalogBrowserCommands {
  status: Query<'browser.status'>
  setEnabled: Command<'browser.setEnabled'>
  pairOpen: Command<'browser.pairOpen'>
  pairClose: Command<'browser.pairClose'>
  pairInspect: Query<'browser.pairInspect'>
  pairDecide: Command<'browser.pairDecide'>
  playerRemove: Command<'browser.playerRemove'>
  deviceRemove: Command<'browser.deviceRemove'>
  deviceRename: Command<'browser.deviceRename'>
  deviceReset: Command<'browser.deviceReset'>
  revokeSessions: Command<'browser.revokeSessions'>
}

export interface CatalogTaskCommands {
  get: Query<'tasks.get'>
  list: Query<'tasks.list'>
  cancel: Command<'tasks.cancel'>
  getOperation: Query<'operations.get'>
  createTargetList: Command<'targetLists.create'>
  countTargets: Query<'targetLists.count'>
  pageTargetList: Query<'targetLists.page'>
}

export interface CatalogPendingVideoScrapeCommands {
  count: Query<'pendingVideoScrapes.count'>
  existingIds: Query<'pendingVideoScrapes.existingIds'>
  page: Query<'pendingVideoScrapes.page'>
  get: Query<'pendingVideoScrapes.get'>
  list: Query<'pendingVideoScrapes.list'>
  replace: Command<'pendingVideoScrapes.replace'>
  confirm: Command<'pendingVideoScrapes.confirm'>
  discard: Command<'pendingVideoScrapes.discard'>
}

export interface CatalogAgentMetadataCommands {
  preview: Query<'agentMetadata.preview'>
  findReady: Query<'agentMetadata.findReady'>
  apply: Command<'agentMetadata.apply'>
  discard: Command<'agentMetadata.discard'>
}

export interface CatalogAssetCommands {
  createUpload: Command<'uploads.create'>
  inspectUpload: Query<'uploads.inspect'>
  putUpload: (
    input: { uploadId: string; body: Buffer; contentType: string },
    ctx?: CatalogQueryContext
  ) => Promise<import('@shared/protocol/uploads').UploadInspectResult>
  grantPlayback: (
    input: CatalogOperationInput<'play.grant'>,
    ctx?: CatalogQueryContext & { sessionBound?: boolean; onReadError?: () => void }
  ) => Promise<CatalogOperationResults['play.grant']>
  inspectSubtitles: Query<'subtitles.inspect'>
  readSubtitle: Query<'subtitles.read'>
  publishSubtitle: Command<'subtitles.publish'>
  listSubtitleFiles: Query<'subtitles.listFiles'>
  readSubtitleFile: Query<'subtitles.readFile'>
  attachSubtitleFile: Command<'subtitles.attachFile'>
  deleteSubtitleFile: Command<'subtitles.deleteFile'>
  readImage: (
    input: { relPath: string; size?: 320 | 640 | 1280 },
    ctx?: CatalogQueryContext
  ) => Promise<{ body: Buffer; mime: string }>
}

export interface CatalogBackupCommands {
  request(input: import('@shared/protocol/backup').BackupRequest): Promise<import('@shared/protocol/backup').BackupResponse>
  upload(id: string, offset: number, data: Buffer): Promise<number>
  download(id: string, offset: number): Promise<Buffer>
}

export interface CatalogBackend {
  backup: CatalogBackupCommands
  readonly mode: 'local' | 'remote'
  readonly identity: CatalogIdentity
  readonly generation: number
  capabilities(): DesktopCapabilityMap
  supportsVideoSubtitleFiles?(): boolean
  session(): DesktopSession
  onSessionChanged?(listener: () => void): () => void
  /** Main-process local route only; does not revoke the server's scoped grant. */
  releasePlayback?(playbackHandle: string): void
  finishExternalPlayback?(playbackHandle: string, opened: boolean): void
  reconnect(): Promise<DesktopSession>
  claimWriter(input: DesktopWriterClaimRequest): Promise<DesktopWriterClaimResult>
  devices?: {
    list(): Promise<import('@shared/protocol/writer').TrustedDevice[]>
    revoke(id: string): Promise<import('@shared/protocol/writer').TrustedDevice[]>
  }
  queries: CatalogQueries
  videos: CatalogVideoCommands
  actresses: CatalogActressCommands
  classifications: CatalogClassificationCommands
  notes: {
    tags: Query<'notes.tags'>
    previewShift: Query<'notes.previewShift'>
    shift: Command<'notes.shift'>
    exportNotes: Query<'notes.exportNotes'>
    previewImport: Query<'notes.previewImport'>
    importNotes: Command<'notes.importNotes'>
    playlists: Query<'notes.playlists'>
    changePlaylist: Command<'notes.changePlaylist'>
    queue: Query<'notes.queue'>
    source: Query<'notes.source'>
    storage: Query<'notes.storage'>
    bulk: Command<'notes.bulk'>
    previewRemoval: Query<'notes.previewRemoval'>
    get: Query<'notes.get'>
    list: Query<'notes.list'>
    create: Command<'notes.create'>
    update: Command<'notes.update'>
    trash: Command<'notes.trash'>
    restore: Command<'notes.restore'>
    purge: Command<'notes.purge'>
  }
  playlists: CatalogPlaylistCommands
  libraries: CatalogLibraryCommands
  nfo: CatalogNfoCommands
  browser: CatalogBrowserCommands
  tasks: CatalogTaskCommands
  pendingVideoScrapes: CatalogPendingVideoScrapeCommands
  agentMetadata: CatalogAgentMetadataCommands
  assets: CatalogAssetCommands
  dispose(): Promise<void>
}

export interface RemoteWriterPort {
  status(): Promise<WriterStatus>
  claim(input: WriterClaimInput): Promise<WriterClaimResult>
}

export interface RemoteConnectionPort {
  handshake(): Promise<HandshakeResult>
  writer: RemoteWriterPort
}

export type CatalogCommandResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: StructuredError }
