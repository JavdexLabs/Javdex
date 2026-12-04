import { createActressAvatarCropSnapshot } from '@library/db/actressAvatarCropSnapshot'
import type { ActressAvatarCropTargetPage } from '@shared/actressAvatarCropTypes'
import { randomUUID } from 'node:crypto'
import { createProgressPublisher } from '@library/scan/progressPublisher'
import { IPC } from '@shared/ipc-channels'
import type { ScrapeIpcEvent, ScrapeIpcEventChannel } from '@shared/scrapeIpcContract'
import type {
  ActressAvatarAutoCropOutcome,
  ActressAvatarAutoCropResponse,
  ActressAvatarAutoCropTarget,
  ActressBatchScrapeFilter,
  ActressBatchScrapeRequest,
  ActressScrapeDisposition,
  ActressScrapeField,
  ActressScrapeUpdateMode,
  ScrapeResult,
  VideoBatchScrapeFilter,
  VideoBatchScrapeRequest,
  VideoBatchScrapeStatus,
  VideoClassificationResolutionOutcome,
  VideoDirectorChoiceRequired,
  VideoRematchBatchRequest,
  VideoRematchScope,
  VideoScrapeField,
  VideoScrapeTranslation,
  VideoScrapeOneResult,
  VideoScrapeUpdateMode
} from '@shared/scrapeTypes'
import type { BatchProgress, BatchScrapeState } from '@shared/batchScrapeTypes'
import type {
  PendingVideoScrape,
  PendingVideoScrapePage,
  PendingVideoScrapePageQuery,
  PendingVideoScrapeConfirmInput,
  PendingVideoScrapeResolutionResult
} from '@shared/videoScrapeTypes'
import { ALL_VIDEO_SCRAPE_FIELDS } from '@shared/scrapeTypes'
import type { ActressDetail } from '@shared/actressTypes'
import type { BatchScrapeCheckpointPort } from './batchScrapeCheckpointPort'
import {
  actressScrapeQueue,
  createActressScrapeQueue
} from './actressScrapeQueue'
import { VideoBatchScrapeQueue } from './videoBatchScrapeQueue'
import { scrapeRunCoordinator } from './scrapeRunCoordinator'
import {
  assertActressBatchJobRecoverable,
  assertBatchScrapeAvailable,
  createBatchScrapeJob,
  discardBatchScrapeJob,
  finishBatchScrapeJob,
  getBatchScrapeState,
  markBatchScrapePaused,
  persistBatchScrapeCheckpoint,
  restoreTargetsFromJob
} from './batchScrapeControl'
import {
  jobToBatchProgress,
  loadBatchScrapeJob
} from './batchScrapeJobStore'
import type { PersistedBatchScrapeJob } from './batchScrapeJobStore'
import { estimateActressBatchScrapeTargetCount } from './actressBatchScrapeTargets'
import { resolveVideoScrapeFieldSources } from '../scrapers/scraperManager'
import { createScrapeCatalogBinding, type DesktopVideoBatchScrapeRequest, type ScrapeTranslationService } from './scrapeCatalogBinding'
import {
  countRemoteActressTargets,
  countRemoteVideoTargets
} from './catalogRemoteBatch'
import type { CatalogBackend } from '../application/catalogBackend'
import { DesktopIpcError } from '@shared/protocol/errors'
import type { StructuredError } from '@shared/protocol/errors'
import { getActressDetail } from '@library/db/actressRepo'
import { hasActiveVisibleVideoMembership } from '@library/db/libraryMembershipRepo'
import { countVideosForRematch } from '@library/db/videoRepo'
import { resolveVideoBatchTargets } from './videoScrapeApplyService'
import { videoPendingScrapeService } from './videoPendingScrapeService'
import {
  AvatarAutoCropMediator,
  type AvatarAutoCropMediatorDependencies
} from './avatarAutoCropMediator'

export type { ScrapeTranslationService } from './scrapeCatalogBinding'

type ProgressListener = (progress: BatchProgress) => void

interface BatchQueue<Request> {
  isRunning(): boolean
  getProgress(): BatchProgress
  setListener(listener: ProgressListener | null): void
  start(request?: Request | string): Promise<void>
  resume(): Promise<void>
  pause(): void
  discard(): void
  setCheckpointPort(port: BatchScrapeCheckpointPort): void
}

interface ActressBatchQueue extends BatchQueue<ActressBatchScrapeRequest> {
  setAvatarAutoCropListener(
    listener: (target: ActressAvatarAutoCropTarget) => Promise<ActressAvatarAutoCropOutcome>
  ): void
}

interface RunCoordinator {
  isRunning(): boolean
  getActiveLabel(): string | null
  runExclusive<T>(label: string, run: () => Promise<T>): Promise<T>
}

interface VideoScrapeOutcome {
  ok: boolean
  result?: ScrapeResult | null
  skipped?: boolean
  warnings?: string[]
  classifications?: VideoClassificationResolutionOutcome[]
  directorChoice?: VideoDirectorChoiceRequired
  pending?: boolean
  pendingScrapeId?: number
  error?: string
  errorDetails?: StructuredError
}

export interface ScrapeJobControllerDependencies {
  coordinator: RunCoordinator
  assertBatchAvailable(): void
  getBatchState(): BatchScrapeState
  videoQueue: BatchQueue<VideoBatchScrapeRequest>
  actressQueue: ActressBatchQueue
  scrapeVideo(
    videoId: number,
    scraperName?: string,
    options?: {
      fields?: VideoScrapeField[]
      mode?: VideoScrapeUpdateMode
      directorSelectionId?: number
      libraryId?: number
      translation?: VideoScrapeTranslation
      directorAmbiguity?: 'choice' | 'preserve'
    }
  ): Promise<VideoScrapeOutcome>
  scrapeActress(
    actressId: number,
    scraperName?: string,
    options?: {
      fields?: ActressScrapeField[]
      mode?: ActressScrapeUpdateMode
      queryName?: string
      useAliases?: boolean
    }
  ): Promise<ActressScrapeDisposition>
  getActress(id: number): ActressDetail | null | Promise<ActressDetail | null>
  hasVideoInLibraryScope(libraryId: number, videoId: number): boolean | Promise<boolean>
  countVideos(filter: VideoBatchScrapeFilter & Record<string, unknown>): number | Promise<number>
  countRematches(scope: VideoRematchScope): number | Promise<number>
  countActresses(filter: ActressBatchScrapeFilter): number | Promise<number>
  resolveVideoFieldSources(scraperName?: string): Record<string, unknown>
  emit<Channel extends ScrapeIpcEventChannel>(
    channel: Channel,
    payload: ScrapeIpcEvent<Channel>
  ): void
  rendererAvailable(): boolean
  checkpoints: BatchScrapeCheckpointPort
  pendingVideoScrapes: {
    count(): number
    existingIds(ids: number[]): number[]
    page(query: PendingVideoScrapePageQuery): PendingVideoScrapePage
    get(id: number): PendingVideoScrape | null
    list(): PendingVideoScrape[]
    confirm(input: PendingVideoScrapeConfirmInput): PendingVideoScrapeResolutionResult
    discard(pendingScrapeId: number): boolean
  }
  avatarAutoCrop?: AvatarAutoCropMediator
  avatarAutoCropOptions?: Partial<
    Pick<AvatarAutoCropMediatorDependencies, 'randomId' | 'autoCropTimeoutMs' | 'createBatchTargets'>
  >
}

export class ScrapeJobController {
  private readonly avatarAutoCrop: AvatarAutoCropMediator

  constructor(private readonly dependencies: ScrapeJobControllerDependencies) {
    this.avatarAutoCrop =
      dependencies.avatarAutoCrop ??
      new AvatarAutoCropMediator({
        emit: (channel, payload) => this.dependencies.emit(channel, payload),
        rendererAvailable: () => this.dependencies.rendererAvailable(),
        randomId: dependencies.avatarAutoCropOptions?.randomId ?? randomUUID,
        autoCropTimeoutMs: dependencies.avatarAutoCropOptions?.autoCropTimeoutMs ?? 5_000,
        assertCanBeginBatch: () => this.assertQueuesIdleForNewBatch(),
        createBatchTargets: dependencies.avatarAutoCropOptions?.createBatchTargets ?? createActressAvatarCropSnapshot
      })
  }

  initialize(): void {
    this.avatarAutoCrop.clearBatchToken()
    try {
      const interrupted = this.dependencies.checkpoints.load()
      if (interrupted?.status === 'running') {
        this.dependencies.checkpoints.markPaused(
          interrupted,
          this.dependencies.checkpoints.toProgress(interrupted)
        )
      }
    } catch (error) {
      // Preserve unreadable checkpoints and keep the app available; state/resume still surface the error.
      console.error('Failed to recover batch scrape checkpoint:', error)
    }
    this.dependencies.actressQueue.setAvatarAutoCropListener((target) =>
      this.avatarAutoCrop.request(target)
    )
    this.dependencies.videoQueue.setCheckpointPort(this.dependencies.checkpoints)
    this.dependencies.actressQueue.setCheckpointPort(this.dependencies.checkpoints)
  }

  rendererDisconnected(): void {
    this.avatarAutoCrop.rendererDisconnected()
  }

  requestAvatarAutoCrop(
    target: ActressAvatarAutoCropTarget
  ): Promise<ActressAvatarAutoCropOutcome> {
    return this.avatarAutoCrop.request(target)
  }

  completeAvatarAutoCrop(response: ActressAvatarAutoCropResponse): boolean {
    return this.avatarAutoCrop.complete(response)
  }

  async scrapeOneVideo(
    videoId: number,
    scraperName?: string,
    fields?: VideoScrapeField[],
    mode?: VideoScrapeUpdateMode,
    directorSelectionId?: number,
    libraryId?: number,
    translation?: VideoScrapeTranslation
  ): Promise<VideoScrapeOneResult> {
    if (
      libraryId !== undefined &&
      !(await this.dependencies.hasVideoInLibraryScope(libraryId, videoId))
    ) {
      throw new Error('影片不属于当前活动媒体库，无法刮削')
    }
    this.dependencies.assertBatchAvailable()
    const outcome = await this.dependencies.coordinator.runExclusive('影片刮削', () =>
      this.dependencies.scrapeVideo(videoId, scraperName, {
        fields,
        mode,
        directorSelectionId,
        directorAmbiguity: 'choice',
        ...(translation && { translation, libraryId })
      })
    )
    if (!outcome.ok) {
      if (outcome.errorDetails) throw new DesktopIpcError(outcome.errorDetails)
      throw new Error(outcome.error)
    }
    return {
      result: outcome.result ?? undefined,
      applied: !outcome.skipped,
      pending: outcome.pending,
      pendingScrapeId: outcome.pendingScrapeId,
      warnings: outcome.warnings ?? [],
      classifications: outcome.classifications ?? [],
      directorChoice: outcome.directorChoice
    }
  }

  scrapeOneActress(
    actressId: number,
    scraperName?: string,
    fields?: ActressScrapeField[],
    mode?: ActressScrapeUpdateMode,
    queryName?: string,
    useAliases?: boolean,
    autoCropAvatar?: boolean
  ): Promise<ActressScrapeDisposition> {
    this.dependencies.assertBatchAvailable()
    return this.dependencies.coordinator.runExclusive('演员刮削', async () => {
      const result = await this.dependencies.scrapeActress(actressId, scraperName, {
        fields,
        mode,
        queryName,
        useAliases
      })
      if (
        result.status === 'success' &&
        autoCropAvatar &&
        fields?.includes('avatar') &&
        result.avatarUpdated &&
        !result.skipped
      ) {
        const actress = await this.dependencies.getActress(actressId)
        if (actress) {
          await this.avatarAutoCrop.request({ actressId, mainName: actress.main_name })
        }
      }
      return result
    })
  }

  getBatchState(): BatchScrapeState {
    const running = this.runningBatch()
    return running
      ? { kind: running.kind, progress: running.queue.getProgress(), recoverable: true }
      : this.dependencies.getBatchState()
  }

  private runningBatch(): { kind: PersistedBatchScrapeJob['kind']; queue: Pick<BatchQueue<unknown>, 'getProgress' | 'pause' | 'discard'> } | null {
    const { videoQueue, actressQueue } = this.dependencies
    if (videoQueue.isRunning()) return { kind: 'video', queue: videoQueue }
    if (actressQueue.isRunning()) return { kind: 'actress', queue: actressQueue }
    return null
  }

  countPendingVideoScrapes(): number {
    return this.dependencies.pendingVideoScrapes.count()
  }

  existingPendingVideoScrapeIds(ids: number[]): number[] {
    return this.dependencies.pendingVideoScrapes.existingIds(ids)
  }

  pagePendingVideoScrapes(query: PendingVideoScrapePageQuery): PendingVideoScrapePage {
    return this.dependencies.pendingVideoScrapes.page(query)
  }

  getPendingVideoScrape(id: number): PendingVideoScrape | null {
    return this.dependencies.pendingVideoScrapes.get(id)
  }

  listPendingVideoScrapes(): PendingVideoScrape[] {
    return this.dependencies.pendingVideoScrapes.list()
  }

  confirmPendingVideoScrape(
    input: PendingVideoScrapeConfirmInput
  ): PendingVideoScrapeResolutionResult {
    return this.dependencies.pendingVideoScrapes.confirm(input)
  }

  discardPendingVideoScrape(pendingScrapeId: number): boolean {
    return this.dependencies.pendingVideoScrapes.discard(pendingScrapeId)
  }

  async countVideoBatch(filter: VideoBatchScrapeFilter): Promise<number> {
    return this.dependencies.countVideos({
      ...filter,
      ...this.dependencies.resolveVideoFieldSources(filter.scraperName)
    })
  }

  async countRematches(scope: VideoRematchScope): Promise<number> {
    return this.dependencies.countRematches(scope)
  }

  async countActressBatch(filter: ActressBatchScrapeFilter): Promise<number> {
    return this.dependencies.countActresses(filter)
  }

  startLegacyVideoBatch(scraperName?: string): boolean {
    return this.startVideoBatch(IPC.SCRAPE_BATCH_PROGRESS, {
      scraperName,
      status: 0,
      fields: ALL_VIDEO_SCRAPE_FIELDS,
      mode: 'replace'
    })
  }

  startVideoBatch(
    progressChannel:
      | typeof IPC.SCRAPE_BATCH_PROGRESS
      | typeof IPC.SCRAPE_VIDEO_BATCH_PROGRESS
      | typeof IPC.SCRAPE_REMATCH_BATCH_PROGRESS,
    request: DesktopVideoBatchScrapeRequest
  ): boolean {
    this.assertCanStartNewBatch()
    if (!request.fields?.length) throw new Error('请至少选择一个要更新的字段')
    void this.runBatch(this.dependencies.videoQueue, progressChannel, '影片批量更新',
      () => this.dependencies.videoQueue.start(request), 'video batch scrape failed:').catch(() => {})
    return true
  }

  startRematchBatch(request: VideoRematchBatchRequest): boolean {
    return this.startVideoBatch(IPC.SCRAPE_REMATCH_BATCH_PROGRESS, {
      scraperName: request.scraperName,
      fields: request.fields,
      status: rematchScopeToBatchStatus(request.scope),
      mode: request.mode ?? 'replace'
    })
  }

  startActressBatch(request?: ActressBatchScrapeRequest | string): boolean {
    this.assertCanStartNewBatch()
    if (typeof request !== 'string' && request && !request.fields?.length) {
      throw new Error('请至少选择一个要更新的字段')
    }
    void this.runBatch(this.dependencies.actressQueue, IPC.ACTRESS_SCRAPE_BATCH_PROGRESS, '演员批量刮削',
      () => this.dependencies.actressQueue.start(request), 'actress scrape batch failed:').catch(() => {})
    return true
  }

  pauseVideoBatch(): boolean {
    if (!this.dependencies.videoQueue.isRunning()) return false
    this.dependencies.videoQueue.pause()
    return true
  }

  pauseActressBatch(): boolean {
    if (!this.dependencies.actressQueue.isRunning()) return false
    this.dependencies.actressQueue.pause()
    return true
  }

  pauseActiveBatch(expectedJobId?: string): boolean {
    const running = this.runningBatch()
    if (!running || expectedJobId !== undefined && running.queue.getProgress().jobId !== expectedJobId) return false
    running.queue.pause()
    return true
  }

  async resumeActiveBatch(expectedJobId?: string): Promise<boolean> {
    const job = this.getResumableBatch(expectedJobId)
    if (!job) return false
    if (job.kind === 'video') {
      await this.runBatch(this.dependencies.videoQueue, IPC.SCRAPE_VIDEO_BATCH_PROGRESS, '影片批量更新',
        () => this.dependencies.videoQueue.resume(), 'video batch scrape resume failed:')
    } else {
      await this.runBatch(this.dependencies.actressQueue, IPC.ACTRESS_SCRAPE_BATCH_PROGRESS, '演员批量刮削',
        () => this.dependencies.actressQueue.resume(), 'actress batch scrape resume failed:')
    }
    return true
  }

  private runBatch(
    queue: Pick<BatchQueue<unknown>, 'setListener'>,
    channel: typeof IPC.SCRAPE_BATCH_PROGRESS | typeof IPC.SCRAPE_VIDEO_BATCH_PROGRESS |
      typeof IPC.SCRAPE_REMATCH_BATCH_PROGRESS | typeof IPC.ACTRESS_SCRAPE_BATCH_PROGRESS,
    label: string,
    run: () => Promise<void>,
    errorMessage: string
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      void this.dependencies.coordinator.runExclusive(label, async () => {
        const publisher = createProgressPublisher<BatchProgress>((progress) => {
          try {
            this.dependencies.emit(channel, progress)
          } catch (error) {
            console.error('batch progress delivery failed:', error)
          }
        })
        let failed = 0
        let requestedAction: BatchProgress['requestedAction']
        queue.setListener((progress) => {
          const immediate = progress.status !== 'running' || progress.failed > failed ||
            progress.requestedAction !== requestedAction
          failed = progress.failed
          requestedAction = progress.requestedAction
          publisher.update(progress, immediate)
          // Acknowledge admission without waiting for the batch to finish.
          if (progress.status === 'running') resolve()
        })
        try {
          await run()
        } finally {
          // Clear pending delivery before releasing the coordinator's exclusive run.
          publisher.close()
          queue.setListener(null)
        }
      }).then(() => resolve(), (error) => {
        console.error(errorMessage, error)
        reject(error)
      })
    })
  }

  discardActiveBatch(expectedJobId?: string): boolean {
    const running = this.runningBatch()
    if (running) {
      if (expectedJobId !== undefined && running.queue.getProgress().jobId !== expectedJobId) return false
      running.queue.discard()
      return true
    }
    const job = this.dependencies.checkpoints.load()
    if (!job || expectedJobId !== undefined && job.jobId !== expectedJobId) return false
    if (this.dependencies.coordinator.isRunning()) {
      throw new Error(`${this.dependencies.coordinator.getActiveLabel()}进行中，请稍后再试`)
    }
    const progress: BatchProgress = {
      ...this.dependencies.checkpoints.toProgress(job),
      currentCode: null,
      status: 'cancelled'
    }
    if (job.kind === 'video') {
      this.dependencies.videoQueue.discard()
      this.dependencies.emit(IPC.SCRAPE_VIDEO_BATCH_PROGRESS, progress)
      return true
    }
    this.dependencies.actressQueue.discard()
    this.dependencies.emit(IPC.ACTRESS_SCRAPE_BATCH_PROGRESS, progress)
    return true
  }

  beginAvatarAutoCropBatch(): string {
    return this.avatarAutoCrop.beginBatch()
  }

  pageAvatarAutoCropTargets(token: string, afterId: number): Promise<ActressAvatarCropTargetPage> {
    return this.avatarAutoCrop.pageBatchTargets(token, afterId)
  }

  endAvatarAutoCropBatch(token: string): boolean {
    return this.avatarAutoCrop.endBatch(token)
  }

  private assertQueuesIdleForNewBatch(): void {
    this.dependencies.assertBatchAvailable()
    if (this.dependencies.videoQueue.isRunning()) throw new Error('影片批量更新已在进行中')
    if (this.dependencies.actressQueue.isRunning()) throw new Error('演员批量刮削已在进行中')
  }

  private assertCanStartNewBatch(): void {
    if (this.avatarAutoCrop.hasActiveBatch()) {
      throw new Error('批量智能构图正在进行中，请完成或停止后再试')
    }
    this.assertQueuesIdleForNewBatch()
  }

  private getResumableBatch(expectedJobId?: string): PersistedBatchScrapeJob | null {
    if (this.avatarAutoCrop.hasActiveBatch()) {
      throw new Error('批量智能构图正在进行中，请完成或停止后再试')
    }
    if (this.dependencies.coordinator.isRunning()) {
      throw new Error(`${this.dependencies.coordinator.getActiveLabel()}进行中，请稍后再试`)
    }
    if (this.dependencies.videoQueue.isRunning() || this.dependencies.actressQueue.isRunning()) {
      throw new Error('批量刮削已在进行中')
    }
    const job = this.dependencies.checkpoints.load()
    if (expectedJobId !== undefined && job?.jobId !== expectedJobId) return null
    if (!job) throw new Error('没有可继续的批量刮削任务')
    return job.kind === 'actress' ? this.dependencies.checkpoints.assertActressRecoverable(job) : job
  }
}

export function createScrapeJobController(
  dependencies: ScrapeJobControllerDependencies
): ScrapeJobController {
  return new ScrapeJobController(dependencies)
}

export function createDefaultScrapeJobController(
  boundary: Pick<ScrapeJobControllerDependencies, 'emit' | 'rendererAvailable'> & {
    avatarAutoCropOptions?: ScrapeJobControllerDependencies['avatarAutoCropOptions']
    backend?: CatalogBackend
    translations?: ScrapeTranslationService
  }
): ScrapeJobController {
  const binding = createScrapeCatalogBinding(boundary.backend, boundary.translations)
  const remote = boundary.backend?.mode === 'remote' ? boundary.backend : null
  const catalogKey = remote ? () => catalogKeyFor(boundary.backend) : 'local'
  return createScrapeJobController({
    coordinator: scrapeRunCoordinator,
    assertBatchAvailable: assertBatchScrapeAvailable,
    getBatchState: getBatchScrapeState,
    videoQueue: new VideoBatchScrapeQueue(binding, catalogKey),
    actressQueue: remote
      ? createActressScrapeQueue(remote, catalogKey)
      : actressScrapeQueue,
    scrapeVideo: binding.scrapeVideo,
    scrapeActress: binding.scrapeActress,
    getActress: remote
      ? async (id) =>
          (await remote.actresses.get({ actressId: id })) as ActressDetail | null
      : getActressDetail,
    hasVideoInLibraryScope: remote
      ? async (libraryId, videoId) =>
          Boolean(
            await remote.queries.getVideo({
              scope: { kind: 'library', libraryId },
              videoId
            })
          )
      : hasActiveVisibleVideoMembership,
    countVideos: remote
      ? (filter) => countRemoteVideoTargets(remote, filter as VideoBatchScrapeFilter)
      : (filter) => resolveVideoBatchTargets(filter).length,
    countRematches: remote
      ? (scope) =>
          countRemoteVideoTargets(remote, {
            status: rematchScopeToBatchStatus(scope)
          })
      : countVideosForRematch,
    countActresses: remote
      ? (filter) => countRemoteActressTargets(remote, filter)
      : estimateActressBatchScrapeTargetCount,
    resolveVideoFieldSources: resolveVideoScrapeFieldSources,
    pendingVideoScrapes: videoPendingScrapeService,
    checkpoints: createDefaultBatchScrapeCheckpoints(),
    avatarAutoCropOptions: boundary.avatarAutoCropOptions,
    emit: boundary.emit,
    rendererAvailable: boundary.rendererAvailable
  })
}

async function catalogKeyFor(backend?: CatalogBackend): Promise<string> {
  if (!backend) return 'local'
  if (backend.mode === 'remote' && !backend.identity.catalogId) {
    await backend.reconnect()
  }
  const identity = backend.identity
  if (!identity.catalogId) throw new Error('远程资料库身份尚未就绪，无法恢复批量任务')
  return [identity.mode, identity.serverId ?? '-', identity.catalogId].join(':')
}

function createDefaultBatchScrapeCheckpoints(): BatchScrapeCheckpointPort {
  return {
    load: loadBatchScrapeJob,
    create: <TTarget extends { id: number }>(
      kind: PersistedBatchScrapeJob['kind'],
      request: PersistedBatchScrapeJob['request'],
      targets: TTarget[],
      getLabel: (target: TTarget) => string,
      catalogKey?: string
    ) => createBatchScrapeJob(kind, request, targets, getLabel, catalogKey ?? 'local'),
    persist: persistBatchScrapeCheckpoint,
    markPaused: markBatchScrapePaused,
    finish: finishBatchScrapeJob,
    discard: discardBatchScrapeJob,
    toProgress: jobToBatchProgress,
    restoreTargets: restoreTargetsFromJob,
    assertActressRecoverable: assertActressBatchJobRecoverable
  }
}

function rematchScopeToBatchStatus(scope: VideoRematchScope): VideoBatchScrapeStatus {
  if (scope === 'scraped') return 1
  if (scope === 'failed') return 2
  return 'all'
}
