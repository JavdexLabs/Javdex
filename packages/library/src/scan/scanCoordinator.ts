import { protectsMissingSource } from '@library/db/videoNoteProtection'
import { NetworkScan } from './networkScan'
import { checkNetworkRoot, readNetworkBinding } from './networkMount'
import { notifyPersonalImports } from './personalFiles'
import fs from 'node:fs'
import { createScanCleanupPages, SCAN_CLEANUP_PAGE_SIZE, type CleanupCandidates } from '@library/scan/scanCleanupPages'
import { createProgressPublisher } from '@library/scan/progressPublisher'
import { beginCatalogScanTask, completeCatalogScanTask, recordCatalogScanProgress } from '@library/catalog/catalogTasks'
import { randomUUID } from 'node:crypto'
import type {
  LibraryScanAudit,
  LibraryScanEvent,
  LibraryScanDeletedVideoAuditEntry,
  LibraryScanResourceAuditEntry,
  LibraryScanSummary,
  LibraryScanTrigger,
  PendingLibraryPathCleanup,
  ScanProgress,
  ScanCompletionResult,
  ScanExecutionResult
} from '@shared/libraryTypes'
import { getUnrecognizedFileCount, toScanCompletionResult } from '@shared/scanResult'
import { LEGACY_CLEANUP_WAITING_ERROR } from '@shared/legacyLibraryCleanup'
import { sanitizeLibraryScanError } from '@shared/libraryScanSummary'
import { normalizeLocalPathIdentity } from '@library/localPathIdentity'
import type { MediaLibraryRoot, MediaLibraryScanSnapshot } from '@shared/mediaLibraryTypes'
import type { Video, VideoResource } from '@shared/videoTypes'
import {
  getVideoById,
  getVideoResourceInLibrary,
  iterateSourceManagedVideoResourceRefs,
  listVideoResources,
  removeVideoResourceRecord,
  setPrimaryVideoResource,
  type LocalVideoResourceRef
} from '@library/db/videoRepo'
import { getDb } from '@library/db/database'
import { originalRecognitionFromConfig } from '@library/db/editionRecognitionSettings'
import {
  bindOnlineMediaLibraryRootIdentities,
  readMediaLibraryScanSnapshot,
  resolveMediaLibraryRootPath
} from '@library/db/mediaLibraryRepo'
import {
  removeResourceLessMemberships,
  removeResourceLessMembershipPage,
  removeResourceLessMembershipsWithAudit,
  type RemovedResourceLessMembership
} from '@library/db/libraryMembershipRepo'
import {
  beginLibraryScanRun,
  finishLibraryScanRun,
  finishLibraryScanEntriesRun,
  type LibraryUnrecognizedFileInput
} from '@library/db/libraryScanRepo'
import { reconcilePendingScanResources } from '@library/db/pendingScanRepo'
import { createScanAuditWriter } from '@library/db/scanAuditWriter'
import { iterateScanAuditUnrecognizedPaths } from '@library/db/scanAuditUnrecognizedPaths'
import { readPendingScanAuditEntries } from '@library/db/pendingScanAuditRepo'
import { maintenanceTaskGate, type MaintenanceTaskGate } from '@library/scan/maintenanceTaskGate'
import {
  authorizeMediaLibraryRoot,
  authorizeMediaLibraryRootDeletionTarget,
  authorizeMediaLibraryRootFile
} from '@library/scan/mediaLibraryRootFileGuard'
import { selectPrimaryVideoResourceCandidate } from '@shared/videoResourcePromotion'
import {
  applyPendingLibraryPathCleanups,
  createPendingLibraryPathCleanupPages,
  listPendingLibraryPathCleanupRoots,
  recoverLegacyLibraryPathCleanups,
  type RecoverLegacyLibraryPathCleanupResult,
  type LibraryPathCleanupAuditEvent
} from '@library/scan/libraryPathCleanupService'
import { createLibraryRootMatcher } from '@library/scan/libraryRootMatcher'
import {
  scanFolders,
  ScanFoldersFailure,
  type ScanFoldersRequest,
  type ScanOptions,
  type ScanProgressFn
} from './scanner'
import { inspectJavdexRootMarker } from './javdexRootMarker'
import { resolveMinScanImportDurationSeconds } from '@library/scan/videoDuration'

export type ScanTrigger = LibraryScanTrigger

export interface ScanCoordinatorRequest {
  libraryId: number
  taskId?: string
  rootIds?: number[]
  trigger?: ScanTrigger
  onProgress?: (progress: ScanProgress) => void
}

type LocalPathState = 'present' | 'missing' | 'unknown'

interface FinishRunInput {
  libraryId: number
  runId: string
  status: 'completed' | 'failed' | 'cancelled'
  summary: LibraryScanSummary
  audit: LibraryScanAudit
  replaceUnrecognizedRootIds?: readonly number[]
  unrecognizedFiles?: readonly LibraryUnrecognizedFileInput[]
}

export type ScanCleanupAuditEvent = LibraryPathCleanupAuditEvent | {
  section: 'deletedVideos'
  entry: LibraryScanDeletedVideoAuditEntry
}

export interface ScanCoordinatorDependencies {
  /** Explicit legacy compatibility for injected fixtures; production defaults to entries. */
  auditStorage?: 'json' | 'entries'
  /** Explicit synchronous compatibility oracle. Entries production uses cooperative pages. */
  cleanupMode?: 'atomic' | 'cooperative'
  readScanSnapshot: (libraryId: number) => MediaLibraryScanSnapshot
  bindRootIdentities: typeof bindOnlineMediaLibraryRootIdentities
  inspectRoot: (root: Readonly<MediaLibraryRoot>) => Promise<boolean>
  authorizeRoot: typeof authorizeMediaLibraryRoot
  authorizeRootFile: typeof authorizeMediaLibraryRootFile
  authorizeRootDeletionTarget: typeof authorizeMediaLibraryRootDeletionTarget
  scanFolders: (
    request: ScanFoldersRequest,
    onProgress?: ScanProgressFn,
    options?: ScanOptions
  ) => Promise<ScanExecutionResult>
  listLocalResources: (libraryId: number) => Iterable<LocalVideoResourceRef>
  getResourceById: (libraryId: number, resourceId: number) => VideoResource | null
  getVideoById: (videoId: number) => Video | null
  listResources: (libraryId: number, videoId: number) => VideoResource[]
  protectsMissingSource: (videoId: number, resourceId: number, personal: boolean) => boolean
  removeResourceRecord: (libraryId: number, resourceId: number) => void
  setPrimaryResource: (libraryId: number, videoId: number, resourceId: number) => void
  inspectPath: (filePath: string) => LocalPathState
  reconcilePendingScanResources: typeof reconcilePendingScanResources
  recoverPendingPathCleanups: (libraryId: number) => RecoverLegacyLibraryPathCleanupResult
  listPendingPathCleanups: (libraryId: number) => PendingLibraryPathCleanup[]
  applyPendingPathCleanups: typeof applyPendingLibraryPathCleanups
  /** Synchronous, inside the cleanup transaction; durable sinks must use its database connection. */
  recordCleanupAudit?: (
    identity: { libraryId: number; runId: string },
    event: ScanCleanupAuditEvent
  ) => void
  runCleanupTransaction: <T>(operation: () => T) => T
  /** Atomic compatibility path only; cooperative cleanup uses the page dependency below. */
  removeResourceLessMemberships: (libraryId: number, allowLastMembership?: boolean) => RemovedResourceLessMembership[]
  /** Atomic compatibility path with a synchronous audit sink. */
  removeResourceLessMembershipsWithAudit: (
    libraryId: number,
    onRemoved: Parameters<typeof removeResourceLessMembershipsWithAudit>[1],
    allowLastMembership?: boolean
  ) => number
  /** Cooperative path; called synchronously inside the business/audit page transaction. */
  removeResourceLessMembershipPage: typeof removeResourceLessMembershipPage
  readPendingScanAuditEntries: typeof readPendingScanAuditEntries
  beginRun: typeof beginLibraryScanRun
  finishRun: (input: FinishRunInput) => void
  now: () => string
  createRunId: () => string
  gate: MaintenanceTaskGate
}

async function inspectStableRoot(root: Readonly<MediaLibraryRoot>): Promise<boolean> {
  try {
    if (root.networkBinding) {
      checkNetworkRoot(root)
      return true
    }
    const current = resolveMediaLibraryRootPath(root.path)
    if (!current.realPath || !current.normalizedRealPath) return false
    await fs.promises.access(current.realPath, fs.constants.R_OK)
    await fs.promises.readdir(current.realPath)
    if (
      root.normalizedRealPath != null &&
      current.normalizedRealPath !== root.normalizedRealPath
    ) {
      return false
    }
    if (root.deviceId != null && current.deviceId !== root.deviceId) return false
    if (root.inode != null && current.inode !== root.inode) return false
    return inspectJavdexRootMarker(root)
  } catch {
    return false
  }
}

function inspectLocalPath(filePath: string): LocalPathState {
  try {
    fs.statSync(filePath)
    return 'present'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown'
  }
}

type TestScanUnmountPhase = 'afterEnumerate' | 'beforeCleanupPage'

/** Test-only: if `JAVDEX_TEST_UMOUNT_SCAN` names an instruction file, pause so the test can umount. */
async function waitForTestScanUnmount(
  phase: TestScanUnmountPhase,
  context?: { kind?: string; pageIndex?: number }
): Promise<void> {
  const instructionPath = process.env.JAVDEX_TEST_UMOUNT_SCAN
  if (!instructionPath || !fs.existsSync(instructionPath)) return
  let parsed: { phase?: string; kind?: string; afterPages?: number }
  try {
    parsed = JSON.parse(fs.readFileSync(instructionPath, 'utf8')) as typeof parsed
  } catch {
    return
  }
  if (parsed.phase !== phase) return
  if (parsed.kind != null && parsed.kind !== context?.kind) return
  if (parsed.afterPages != null && parsed.afterPages !== (context?.pageIndex ?? 0)) return
  try {
    fs.unlinkSync(instructionPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  fs.writeFileSync(`${instructionPath}.ready`, phase)
  const donePath = `${instructionPath}.done`
  const deadline = Date.now() + 15_000
  while (!fs.existsSync(donePath)) {
    if (Date.now() > deadline) {
      throw new Error(`JAVDEX_TEST_UMOUNT_SCAN timed out waiting for ${phase}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function runCleanupTransaction<T>(operation: () => T): T {
  return getDb().transaction(operation)()
}

export class ScanCoordinator {
  private activeProgress: LibraryScanEvent | null = null
  private activeRun: { runId: string; controller: AbortController } | null = null
  private stopping = false
  private readonly pendingRuns = new Set<Promise<ScanCompletionResult>>()
  private readonly listeners = new Set<(event: LibraryScanEvent) => void>()

  constructor(private readonly dependencies: ScanCoordinatorDependencies) {}

  get running(): boolean {
    return this.activeRun !== null
  }

  get activeRunId(): string | null {
    return this.activeRun?.runId ?? null
  }

  /** Snapshot for a renderer opened after the scan started; events alone are insufficient. */
  getActiveProgress(): LibraryScanEvent | null {
    return this.activeRun ? this.activeProgress : null
  }

  subscribe(listener: (event: LibraryScanEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  cancel(runId?: string): boolean {
    if (!this.activeRun || (runId != null && runId !== this.activeRun.runId)) return false
    this.activeRun.controller.abort()
    return true
  }

  run(request: ScanCoordinatorRequest): Promise<ScanCompletionResult> {
    if (this.stopping) return Promise.reject(new Error('扫描协调器正在关闭'))
    const task = this.runInternal(request)
    this.pendingRuns.add(task)
    void task.then(() => this.pendingRuns.delete(task), () => this.pendingRuns.delete(task))
    return task
  }

  /** Stop admission immediately; cancellation drains the current committed unit before DB close. */
  async stopAndDrain(): Promise<void> {
    this.stopping = true
    this.cancel()
    await Promise.allSettled([...this.pendingRuns])
  }

  /** Next runtime start may admit scans again after a previous stopAndDrain. */
  resetAfterStop(): void {
    this.stopping = false
    this.activeRun = null
  }

  private async runInternal(request: ScanCoordinatorRequest): Promise<ScanCompletionResult> {
    if (!Number.isSafeInteger(request.libraryId) || request.libraryId <= 0) {
      throw new Error('媒体库 ID 无效')
    }
    const lease = this.dependencies.gate.tryAcquire('scan')
    if (!lease) throw new Error('已有扫描或资源维护任务正在运行')

    const trigger = request.trigger ?? 'manual'
    const startedAt = this.dependencies.now()
    const runId = request.taskId ?? this.dependencies.createRunId()
    const controller = new AbortController()
    this.activeRun = { runId, controller }
    this.activeProgress = { phase: 'started', libraryId: request.libraryId, runId, trigger }
    const useEntries = this.dependencies.auditStorage !== 'json'
    const personalIds: number[] = []
    let result = this.emptyResult(request.libraryId, runId, useEntries)
    const network = new NetworkScan()
    const offlineRoots: Readonly<MediaLibraryRoot>[] = []
    let eventFailure: string | null = null
    let snapshot: MediaLibraryScanSnapshot | null = null
    let selectedRoots: Readonly<MediaLibraryRoot>[] = []
    let beganRun = false
    let writer: ReturnType<typeof createScanAuditWriter> | undefined
    let storageFailed = false
    let finalizationFailed = false
    const persist = <T>(operation: () => T): T => {
      try { return operation() } catch (error) { storageFailed = true; throw error }
    }
    const progressPublisher = createProgressPublisher<ScanProgress>((progress) => {
      if (request.taskId) {
        try { recordCatalogScanProgress(request.taskId, progress) }
        catch (error) { console.error('Failed to save scan progress:', sanitizeLibraryScanError(error)) }
      }
      this.emit({ phase: 'progress', libraryId: request.libraryId, runId, trigger, progress })
    })
    const auditState: Omit<
      LibraryScanAudit,
      | 'schemaVersion'
      | 'libraryId'
      | 'runId'
      | 'configRevision'
      | 'trigger'
      | 'startedAt'
      | 'finishedAt'
      | 'status'
    > = {
      files: [],
      removedResources: [],
      promotedResources: [],
      deletedVideos: [],
      pendingGroups: []
    }

    const finish = (status: LibraryScanSummary['status'], error: string | null,
      safeRoots: readonly Readonly<MediaLibraryRoot>[]): void => {
      try {
        const publish = (): void => {
          this.recordSummary(snapshot!, runId, trigger, startedAt, status, result, error, auditState, safeRoots, writer)
          if (request.taskId) {
            const completed = toScanCompletionResult(result)
            completeCatalogScanTask(request.taskId, status === 'failed' || (status === 'completed_with_errors' && !!error && safeRoots.length === 0)
              ? { state: 'failed', error: error ?? '扫描失败', result: completed }
              : { state: status === 'cancelled' ? 'cancelled' : 'succeeded', result: completed, warning: error ?? undefined })
          }
        }
        if (request.taskId) getDb().transaction(publish)()
        else publish()
      } catch (failure) {
        finalizationFailed = true
        throw failure
      }
    }

    try {
      const legacyCleanupRecovery = !request.rootIds?.length
        ? this.dependencies.recoverPendingPathCleanups(request.libraryId)
        : { recovered: 0, waiting: 0 }
      snapshot = this.dependencies.readScanSnapshot(request.libraryId)
      selectedRoots = this.selectRoots(snapshot, request.rootIds)
      const unboundRootIds = selectedRoots
        .filter((root) => !root.normalizedRealPath || !root.deviceId || !root.inode)
        .map((root) => root.id)
      if (unboundRootIds.length > 0) {
        const binding = this.dependencies.bindRootIdentities({
          libraryId: request.libraryId,
          rootIds: unboundRootIds,
          expectedRevision: snapshot.libraryRevision
        })
        if (binding.boundRootIds.length > 0) {
          snapshot = this.dependencies.readScanSnapshot(request.libraryId)
          selectedRoots = this.selectRoots(snapshot, request.rootIds)
        }
      }
      const pendingPathCleanups = request.rootIds?.length
        ? []
        : this.dependencies.listPendingPathCleanups(request.libraryId)
      const hasNoRunnableWork = selectedRoots.length === 0 && pendingPathCleanups.length === 0
      if (hasNoRunnableWork && legacyCleanupRecovery.waiting === 0) {
        throw new Error('尚未配置可扫描的媒体库根目录')
      }
      const begin = (): void => {
        this.dependencies.beginRun({
          libraryId: request.libraryId, runId, configRevision: snapshot!.configRevision, trigger, startedAt
        })
        if (useEntries) {
          writer = createScanAuditWriter(getDb(), { libraryId: request.libraryId, runId })
          persist(() => writer!.start({
            schemaVersion: 2, libraryId: request.libraryId, runId,
            configRevision: snapshot!.configRevision, trigger, startedAt, finishedAt: startedAt, status: 'success'
          }))
        }
        if (request.taskId) beginCatalogScanTask(request.taskId)
      }
      if (useEntries || request.taskId) getDb().transaction(begin)()
      else begin()
      beganRun = true
      this.emit({ phase: 'started', libraryId: request.libraryId, runId, trigger })
      if (hasNoRunnableWork) throw new Error(LEGACY_CLEANUP_WAITING_ERROR)

      const accessibleRoots: Readonly<MediaLibraryRoot>[] = []
      await network.probe(selectedRoots)
      for (const root of selectedRoots) {
        if (controller.signal.aborted) {
          result = this.cancelledResult(request.libraryId, runId, offlineRoots, useEntries)
          finish('cancelled', null, [])
          return toScanCompletionResult(result)
        }
        if (network.begin(root) && await this.dependencies.inspectRoot(root)) accessibleRoots.push(root)
        else offlineRoots.push(root)
      }

      const isFullScan =
        !request.rootIds?.length &&
        selectedRoots.length === snapshot.roots.length &&
        selectedRoots.every((root) => snapshot?.roots.some((item) => item.id === root.id))
      result = await this.dependencies.scanFolders(
        {
          libraryId: request.libraryId,
          runId,
          roots: accessibleRoots
        },
        (progress) => {
          request.onProgress?.(progress)
          progressPublisher.update(progress)
        },
        {
          signal: controller.signal,
          includeNonFileEntries: isFullScan && accessibleRoots.length > 0 && offlineRoots.length === 0,
          networkScan: network,
          unavailableRootIds: snapshot.roots.filter(root => !accessibleRoots.some(item => item.id === root.id)).map(root => root.id),
          minImportDurationSeconds: resolveMinScanImportDurationSeconds(
            snapshot.config.minImportDurationMinutes
          ),
          autoMergeSameCodeResources: snapshot.config.autoMergeSameCodeResources,
          useFilenameAsCode: snapshot.config.useFilenameAsCode,
          editionRecognition: snapshot.config.editionRecognition,
          originalRecognition: originalRecognitionFromConfig(snapshot.config),
          autoImportLocalNfo: snapshot.config.autoImportLocalNfo,
          onPersonalCreated: (id) => personalIds.push(id),
          ...(writer ? { resultMode: 'summary', auditSink: {
            recordFile: (entry) => persist(() => writer!.writeBatch('files', [entry])),
            readFileNfo: (filePath) => persist(() => writer!.readFileNfo(filePath)),
            patchNfo: (filePath, nfo) => persist(() => writer!.patchNfo(filePath, nfo))
          } satisfies NonNullable<ScanOptions['auditSink']> } : {
            resultMode: 'detailed',
            onFileResult: (entry: LibraryScanAudit['files'][number]) => { auditState.files.push(entry) }
          })
        }
      )
      await waitForTestScanUnmount('afterEnumerate')
      await network.probe(accessibleRoots)

      let safeRoots: Readonly<MediaLibraryRoot>[] = []
      for (const root of accessibleRoots) {
        if (!network.hasIssue(root) && await this.dependencies.inspectRoot(root)) safeRoots.push(root)
        else if (!offlineRoots.some((offline) => offline.id === root.id)) offlineRoots.push(root)
      }
      result.offlineFolders = offlineRoots.map((root) => root.path)
      if (!writer) this.refreshPendingAudit(request.libraryId, auditState)
      if (controller.signal.aborted || result.cancelled) {
        result.cancelled = true
        finish('cancelled', null, [])
        return toScanCompletionResult(result)
      }

      const processingFailures = Math.max(
        0,
        result.failed -
          getUnrecognizedFileCount(result) -
          result.strmFailures.length -
          result.omittedStrmFailures
      )
      if (processingFailures > 0) {
        eventFailure = [`有 ${processingFailures} 个文件处理失败，已跳过资源清理`, network.summary()].filter(Boolean).join('。')
        finish('failed', eventFailure, [])
        return toScanCompletionResult(result)
      }

      let safeRootIds = new Set(safeRoots.map((root) => root.id))
      let safeRootsById = new Map(safeRoots.map((root) => [root.id, root] as const))
      let matchPendingRoot = createLibraryRootMatcher(safeRoots, true)
      const refreshSafeRoots = (): void => {
        safeRootIds = new Set(safeRoots.map((root) => root.id))
        safeRootsById = new Map(safeRoots.map((root) => [root.id, root] as const))
        matchPendingRoot = createLibraryRootMatcher(safeRoots, true)
        result.offlineFolders = offlineRoots.map((root) => root.path)
      }
      const dropUnsafeRoots = async (): Promise<void> => {
        const stillSafe: Readonly<MediaLibraryRoot>[] = []
        for (const root of safeRoots) {
          if (!network.hasIssue(root) && await this.dependencies.inspectRoot(root)) stillSafe.push(root)
          else if (!offlineRoots.some((offline) => offline.id === root.id)) offlineRoots.push(root)
        }
        if (
          stillSafe.length === safeRoots.length &&
          stillSafe.every((root, index) => root.id === safeRoots[index]?.id)
        ) {
          return
        }
        safeRoots = stillSafe
        refreshSafeRoots()
      }
      const cleanupPageIndex = new Map<string, number>()
      const beforeCleanupPage = async (kind: CleanupCandidates | 'atomic'): Promise<void> => {
        const pageIndex = cleanupPageIndex.get(kind) ?? 0
        cleanupPageIndex.set(kind, pageIndex + 1)
        await waitForTestScanUnmount('beforeCleanupPage', { kind, pageIndex })
        if (kind === 'atomic') await network.probe(safeRoots)
        await dropUnsafeRoots()
      }
      const recordCleanupAudit = (event: ScanCleanupAuditEvent): void => {
        if (writer) persist(() => {
          if (event.section === 'deletedVideos') writer!.writeBatch('deletedVideos', [event.entry])
          else writer!.writeBatch(event.section, [event.entry])
        })
        const returned: unknown = this.dependencies.recordCleanupAudit?.(
          { libraryId: request.libraryId, runId }, event
        )
        if (returned != null && (typeof returned === 'object' || typeof returned === 'function') &&
            typeof (returned as { then?: unknown }).then === 'function') {
          void Promise.resolve(returned).catch(() => {})
          throw new Error('Cleanup audit callback must be synchronous')
        }
      }
      const personal = snapshot.productionType === 'personal'
      const missingPolicy = !personal ? 'studio'
        : snapshot.config.removeMissingPersonalResources === false ? 'keep' : 'remove'
      const deletedVideoEntry = (video: RemovedResourceLessMembership): LibraryScanDeletedVideoAuditEntry => ({
        ...video,
        ...(personal ? { personal: true } : {}),
        reason: 'resource_less'
      })
      const recordRemovedMembership = (video: RemovedResourceLessMembership): void => {
        recordCleanupAudit({ section: 'deletedVideos', entry: deletedVideoEntry(video) })
      }
      const cleanupResources = <T,>(
        apply: (record: (event: LibraryPathCleanupAuditEvent) => void) => T,
        onRemoved = recordRemovedMembership
      ): { value: T; removedMembershipCount: number } => {
        const affectedVideos = new Map<number, LibraryScanResourceAuditEntry>()
        const value = apply(event => {
          recordCleanupAudit(event)
          if (event.section === 'removedResources') affectedVideos.set(event.entry.videoId, event.entry)
        })
        let removedMembershipCount = 0
        // personal_cleanup_after_detach deletes the video and membership with the last source.
        if (personal) {
          for (const [videoId, { videoCode, videoTitle }] of affectedVideos) {
            if (this.dependencies.getVideoById(videoId)) continue
            onRemoved({ videoId, videoCode, videoTitle })
            removedMembershipCount++
          }
          return { value, removedMembershipCount }
        }
        // Confirmed resource removals can prune their own extra memberships even
        // if the scan cannot safely sweep the entire library.
        const ids = [...affectedVideos.keys()]
        for (let i = 0; i < ids.length; i += SCAN_CLEANUP_PAGE_SIZE) {
          removedMembershipCount += this.dependencies.removeResourceLessMembershipPage(
            request.libraryId, ids.slice(i, i + SCAN_CLEANUP_PAGE_SIZE), onRemoved, undefined, false
          )
        }
        return { value, removedMembershipCount }
      }
      // Network cleanup is one rollback boundary, including the final mount check.
      if (this.dependencies.cleanupMode === 'cooperative' && !safeRoots.some(root => root.networkBinding)) {
        const pages = createScanCleanupPages(getDb(), request.libraryId)
        let cleanupFailure = false
        let cleanupError: unknown
        try {
          const authorize = () => {
            for (const root of safeRoots) this.dependencies.authorizeRoot(request.libraryId, root.id, root)
          }
          const inspect = (filePath: string): LocalPathState => {
            const root = matchPendingRoot(filePath)
            if (!root) return 'unknown'
            const state = this.dependencies.inspectPath(filePath)
            if (state === 'present') this.dependencies.authorizeRootFile(request.libraryId, root.id, filePath, root)
            else if (state === 'missing') this.dependencies.authorizeRootDeletionTarget(request.libraryId, root.id, filePath, root)
            else this.dependencies.authorizeRoot(request.libraryId, root.id, root)
            return state
          }
          const transaction = this.dependencies.runCleanupTransaction
          const noop = () => {}
          const countResourceCleanup = ({ value, removedMembershipCount }: {
            value: { removed: number; promoted: number }
            removedMembershipCount: number
          }): void => {
            result.removed += value.removed
            result.promoted += value.promoted
            result.deletedVideos += removedMembershipCount
          }
          await pages.each('pendingScan', controller.signal, transaction, ids => {
            authorize()
            this.dependencies.reconcilePendingScanResources(request.libraryId, [...safeRootIds], inspect, ids)
          }, noop, () => beforeCleanupPage('pendingScan'))
          await pages.each('resources', controller.signal, transaction, ids => {
            authorize()
            const refs: LocalVideoResourceRef[] = []
            for (const id of ids) {
              const resource = this.dependencies.getResourceById(request.libraryId, id)
              if (resource && (resource.kind === 'local' || resource.strm_source_path)) refs.push({
                library_id: request.libraryId, resource_id: id, video_id: resource.video_id,
                locator: resource.kind === 'local' ? resource.locator : resource.strm_source_path!
              })
            }
            return cleanupResources(record =>
              this.removeMissingAccessibleResources(request.libraryId, safeRootsById, record, false, refs, missingPolicy)
            )
          }, countResourceCleanup, () => beforeCleanupPage('resources'))
          if (!controller.signal.aborted && isFullScan && pendingPathCleanups.length) {
            const deferred = createPendingLibraryPathCleanupPages(pendingPathCleanups, pages.resourceHighWater)
            await pages.each('resources', controller.signal, transaction,
              ids => cleanupResources(record => deferred.resources(ids, record)), countResourceCleanup,
              () => beforeCleanupPage('resources'))
            for (const kind of ['pendingScan', 'unrecognized'] as const) {
              await pages.each(kind, controller.signal, transaction, ids => deferred.pending(kind, ids), noop,
                () => beforeCleanupPage(kind))
            }
            await pages.each('pendingGroups', controller.signal, transaction, ids => deferred.emptyGroups(ids), noop,
              () => beforeCleanupPage('pendingGroups'))
            if (!controller.signal.aborted) transaction(() => deferred.finish())
          }
          if (isFullScan) {
            await pages.each('memberships', controller.signal, transaction, ids => {
              if (offlineRoots.length > 0) return 0
              authorize()
              return this.dependencies.removeResourceLessMembershipPage(request.libraryId, ids, recordRemovedMembership,
                undefined, Boolean(snapshot?.config.removeResourceLessMemberships))
            }, count => { result.deletedVideos += count }, () => beforeCleanupPage('memberships'))
          }
        } catch (error) { cleanupFailure = true; cleanupError = error }
        finally {
          try { pages.dispose() } catch (error) {
            if (!cleanupFailure) { cleanupFailure = true; cleanupError = error }
          }
        }
        if (cleanupFailure) throw cleanupError
        if (controller.signal.aborted) {
          result.cancelled = true
          finish('cancelled', null, [])
          return toScanCompletionResult(result)
        }
      } else {
      await beforeCleanupPage('atomic')
      const cleanup = this.dependencies.runCleanupTransaction(() => {
        for (const root of safeRoots) {
          this.dependencies.authorizeRoot(request.libraryId, root.id, root)
          network.beforeCleanup(root)
        }
        const inspectAuthorizedPendingPath = (filePath: string): LocalPathState => {
          const root = matchPendingRoot(filePath)
          if (!root) return 'unknown'
          const state = this.dependencies.inspectPath(filePath)
          if (state === 'present') {
            this.dependencies.authorizeRootFile(request.libraryId, root.id, filePath, root)
          } else if (state === 'missing') {
            this.dependencies.authorizeRootDeletionTarget(
              request.libraryId,
              root.id,
              filePath,
              root
            )
          } else {
            this.dependencies.authorizeRoot(request.libraryId, root.id, root)
          }
          return state
        }
        this.dependencies.reconcilePendingScanResources(
          request.libraryId,
          [...safeRootIds],
          inspectAuthorizedPendingPath
        )
        const deferredRemoved: LibraryScanResourceAuditEntry[] = []
        const deferredPromoted: LibraryScanResourceAuditEntry[] = []
        const removedMemberships: RemovedResourceLessMembership[] = []
        const recordAtomicMembership = (video: RemovedResourceLessMembership): void => {
          recordRemovedMembership(video)
          if (!writer) removedMemberships.push(video)
        }
        const resourceCleanup = cleanupResources(record => {
          const missingResources = this.removeMissingAccessibleResources(request.libraryId, safeRootsById, record, !writer, undefined, missingPolicy)
          const deferredCleanup = isFullScan && pendingPathCleanups.length > 0
            ? this.dependencies.applyPendingPathCleanups(pendingPathCleanups, event => {
                record(event)
                if (!writer) {
                  if (event.section === 'removedResources') deferredRemoved.push(event.entry)
                  else deferredPromoted.push(event.entry)
                }
              })
            : { removed: 0, promoted: 0, consumedRoots: [] }
          return { missingResources, deferredCleanup }
        }, recordAtomicMembership)
        let removedMembershipCount = resourceCleanup.removedMembershipCount
        if (isFullScan && offlineRoots.length === 0) {
          if (writer) {
            removedMembershipCount += this.dependencies.removeResourceLessMembershipsWithAudit(
              request.libraryId, recordRemovedMembership, Boolean(snapshot?.config.removeResourceLessMemberships)
            )
          } else {
            const swept = this.dependencies.removeResourceLessMemberships(request.libraryId, Boolean(snapshot?.config.removeResourceLessMemberships))
            for (const video of swept) recordAtomicMembership(video)
            removedMembershipCount += swept.length
          }
        }
        for (const root of safeRoots) network.commit(root)
        return { ...resourceCleanup.value, removedMemberships, removedMembershipCount, deferredRemoved, deferredPromoted }
      })
      result.removed += cleanup.missingResources.removed + cleanup.deferredCleanup.removed
      result.promoted += cleanup.missingResources.promoted + cleanup.deferredCleanup.promoted
      result.deletedVideos = cleanup.removedMembershipCount
      for (const resource of cleanup.missingResources.removedResources) {
        auditState.removedResources.push(resource)
      }
      for (const resource of cleanup.missingResources.promotedResources) {
        auditState.promotedResources.push(resource)
      }
      for (const resource of cleanup.deferredRemoved) auditState.removedResources.push(resource)
      for (const resource of cleanup.deferredPromoted) auditState.promotedResources.push(resource)
      if (!writer) for (const video of cleanup.removedMemberships) {
        auditState.deletedVideos.push(deletedVideoEntry(video))
      }
      }
      for (const root of offlineRoots) network.skip(root, null)
      const problem = network.summary()
      const status =
        problem || result.strmFailures.length + result.omittedStrmFailures > 0
          ? 'completed_with_errors'
          : 'success'
      finish(status, problem, safeRoots)
      return toScanCompletionResult(result)
    } catch (error) {
      if (error instanceof ScanFoldersFailure && error.partialResult.libraryId === request.libraryId &&
          error.partialResult.runId === runId) {
        result = error.partialResult
      }
      const errorSummary = sanitizeLibraryScanError(error)
      eventFailure = errorSummary
      result.offlineFolders = offlineRoots.map((root) => root.path)
      if (snapshot && beganRun) {
        // Storage marks a rolled-back operation, not persistent unavailability.
        // Finalization wins when both flags are set; never repeat that attempt.
        const failurePhase = finalizationFailed ? 'finalization' : storageFailed ? 'storage' : 'scan'
        if (writer && failurePhase === 'finalization') {
          try { this.failUnpublishedRun(request.libraryId, runId, errorSummary, request.taskId) } catch {
            // Startup recovery handles unavailable storage; keep the original failure.
          }
        } else {
          try {
            // File/NFO business and audit writes roll back together. Publish the
            // remaining committed entries with partial counts when storage permits.
            if (!writer) this.refreshPendingAudit(request.libraryId, auditState)
            finish('failed', errorSummary, [])
          } catch {
            if (writer) {
              try { this.failUnpublishedRun(request.libraryId, runId, errorSummary, request.taskId) } catch {
                // Never replace the triggering error with a secondary finalization error.
              }
            }
          }
        }
      }
      throw new Error(errorSummary)
    } finally {
      network.close()
      progressPublisher.close()
      if (this.activeRun?.controller === controller) this.activeRun = null
      // Each file commits independently. Cancelling or failing later does not undo those imports.
      notifyPersonalImports(request.libraryId, personalIds)
      lease.release()
      if (beganRun) {
        this.emit(
          eventFailure
            ? {
                phase: 'failed',
                libraryId: request.libraryId,
                runId,
                trigger,
                error: eventFailure
              }
            : {
                phase: 'completed',
                libraryId: request.libraryId,
                runId,
                trigger,
                result: toScanCompletionResult(result)
              }
        )
      }
    }
  }

  /** Keep incomplete audit staging hidden; startup recovery will abandon it. */
  private failUnpublishedRun(libraryId: number, runId: string, error: string, taskId?: string): void {
    const database = getDb(), finishedAt = this.dependencies.now()
    database.transaction(() => {
      const changed = database.prepare(`UPDATE library_scan_runs SET status='failed',finished_at=?,error_summary=?
        WHERE id=? AND library_id=? AND status='running' AND NOT EXISTS (
          SELECT 1 FROM library_scan_audit_manifests WHERE run_id=? AND state='published'
        )`).run(finishedAt, error, runId, libraryId, runId)
      if (changed.changes === 0) return
      database.prepare(`UPDATE media_library_scan_state SET active_run_id=NULL,last_status='failed',
        last_finished_at=?,last_error=?,revision=revision+1 WHERE library_id=? AND active_run_id=?`)
        .run(finishedAt, error, libraryId, runId)
      if (taskId) completeCatalogScanTask(taskId, { state: 'failed', error })
    })()
  }

  private selectRoots(
    snapshot: MediaLibraryScanSnapshot,
    requestedRootIds: number[] | undefined
  ): Readonly<MediaLibraryRoot>[] {
    if (!requestedRootIds?.length) return [...snapshot.roots]
    const rootIds = new Set(requestedRootIds)
    if (
      rootIds.size !== requestedRootIds.length ||
      requestedRootIds.some((rootId) => !Number.isSafeInteger(rootId) || rootId <= 0)
    ) {
      throw new Error('扫描根目录选择无效')
    }
    const selected = snapshot.roots.filter((root) => rootIds.has(root.id))
    if (selected.length !== rootIds.size) throw new Error('扫描根目录不属于该媒体库或已停用')
    return selected
  }

  private refreshPendingAudit(
    libraryId: number,
    auditState: Pick<LibraryScanAudit, 'files' | 'pendingGroups'>
  ): void {
    const groupIds = new Set<number>()
    const pendingPaths = new Set<string>()
    for (const entry of auditState.files) {
      if (entry.outcome !== 'pending') continue
      pendingPaths.add(entry.filePath)
      if (entry.groupId != null) groupIds.add(entry.groupId)
    }
    auditState.pendingGroups = groupIds.size === 0
      ? []
      : this.dependencies.readPendingScanAuditEntries(libraryId, groupIds, pendingPaths)
  }

  private emit(event: LibraryScanEvent): void {
    this.activeProgress = event.phase === 'started' || event.phase === 'progress' ? event : null
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        console.error('Failed to publish scan state:', sanitizeLibraryScanError(error))
      }
    }
  }

  private emptyResult(libraryId: number, runId: string, summary: boolean): ScanExecutionResult {
    return {
      libraryId,
      runId,
      scannedFiles: 0,
      imported: 0,
      skipped: 0,
      skippedShort: 0,
      failed: 0,
      pendingGroups: 0,
      pendingResources: 0,
      relocated: 0,
      refreshed: 0,
      removed: 0,
      promoted: 0,
      deletedVideos: 0,
      offlineFolders: [],
      ...(summary ? { unrecognizedCount: 0 } : { newCodes: [], unrecognizedFiles: [] }),
      strmFailures: [],
      omittedStrmFailures: 0
    }
  }

  private cancelledResult(
    libraryId: number,
    runId: string,
    offlineRoots: readonly Readonly<MediaLibraryRoot>[],
    summary: boolean
  ): ScanExecutionResult {
    return {
      ...this.emptyResult(libraryId, runId, summary),
      cancelled: true,
      offlineFolders: offlineRoots.map((root) => root.path)
    }
  }

  private recordSummary(
    snapshot: MediaLibraryScanSnapshot,
    runId: string,
    trigger: LibraryScanTrigger,
    startedAt: string,
    status: LibraryScanSummary['status'],
    result: ScanExecutionResult,
    errorSummary: string | null,
    auditState: Omit<
      LibraryScanAudit,
      | 'schemaVersion'
      | 'libraryId'
      | 'runId'
      | 'configRevision'
      | 'trigger'
      | 'startedAt'
      | 'finishedAt'
      | 'status'
    >,
    safeRoots: readonly Readonly<MediaLibraryRoot>[],
    writer?: ReturnType<typeof createScanAuditWriter>
  ): void {
    const completedSafely = status === 'success' || status === 'completed_with_errors'
    if (completedSafely) {
      for (const root of safeRoots) {
        this.dependencies.authorizeRoot(snapshot.libraryId, root.id, root)
      }
    }
    const finishedAt = this.dependencies.now()
    const summary: LibraryScanSummary = {
      libraryId: snapshot.libraryId,
      runId,
      configRevision: snapshot.configRevision,
      trigger,
      startedAt,
      finishedAt,
      status,
      scannedFiles: result.scannedFiles,
      resourcesAdded: result.imported,
      resourcesUpdated: result.relocated + result.refreshed,
      resourcesRemoved: result.removed,
      primaryResourcesPromoted: result.promoted,
      videosDeleted: result.deletedVideos,
      skippedFiles: result.skipped,
      failedFiles: result.failed,
      pendingScanGroups: result.pendingGroups,
      pendingScanResources: result.pendingResources,
      offlineFolders: [...result.offlineFolders],
      ...(result.strmFailures.length > 0 ? { strmFailures: [...result.strmFailures] } : {}),
      ...(result.strmFailures.length > 0 || result.omittedStrmFailures > 0
        ? { omittedStrmFailures: result.omittedStrmFailures }
        : {}),
      errorSummary
    }
    if (writer) {
      const database = getDb()
      const matchUnrecognizedRoot = createLibraryRootMatcher(safeRoots)
      const authorize = this.dependencies.authorizeRootFile
      // A fresh generator for this attempt; finish does not consume it for failed
      // or cancelled runs. Each source query completes before authorization/write.
      function* unrecognizedFiles(): Generator<LibraryUnrecognizedFileInput> {
        for (const filePath of iterateScanAuditUnrecognizedPaths(database, { libraryId: snapshot.libraryId, runId })) {
          const root = matchUnrecognizedRoot(filePath)
          if (!root) continue
          authorize(snapshot.libraryId, root.id, filePath, root)
          yield { rootId: root.id, filePath, normalizedPath: normalizeLocalPathIdentity(filePath), reason: 'unrecognized_code' }
        }
      }
      database.transaction(() => {
        writer.refreshPendingGroups()
        writer.seal({ schemaVersion: 2, libraryId: snapshot.libraryId, runId,
          configRevision: snapshot.configRevision, trigger, startedAt, finishedAt, status })
        finishLibraryScanEntriesRun({
          libraryId: snapshot.libraryId, runId,
          status: completedSafely ? 'completed' : status === 'cancelled' ? 'cancelled' : 'failed',
          summary,
          ...(completedSafely ? { replaceUnrecognizedRootIds: safeRoots.map((root) => root.id),
            unrecognizedFiles: unrecognizedFiles() } : {})
        })
      })()
      return
    }
    if (!('unrecognizedFiles' in result)) {
      throw new Error('Legacy JSON audit requires detailed scan results')
    }
    const audit: LibraryScanAudit = {
      schemaVersion: 2,
      libraryId: snapshot.libraryId,
      runId,
      configRevision: snapshot.configRevision,
      trigger,
      startedAt,
      finishedAt,
      status,
      ...auditState
    }
    const matchUnrecognizedRoot = createLibraryRootMatcher(safeRoots)
    const unrecognizedFiles: LibraryUnrecognizedFileInput[] = result.unrecognizedFiles.flatMap(
      (filePath) => {
        const root = matchUnrecognizedRoot(filePath)
        if (!root) return []
        this.dependencies.authorizeRootFile(snapshot.libraryId, root.id, filePath, root)
        return [
          {
            rootId: root.id,
            filePath,
            normalizedPath: normalizeLocalPathIdentity(filePath),
            reason: 'unrecognized_code'
          }
        ]
      }
    )
    this.dependencies.finishRun({
      libraryId: snapshot.libraryId,
      runId,
      status:
        status === 'success' || status === 'completed_with_errors'
          ? 'completed'
          : status === 'cancelled'
            ? 'cancelled'
            : 'failed',
      summary,
      audit,
      ...(completedSafely
        ? {
            replaceUnrecognizedRootIds: safeRoots.map((root) => root.id),
            unrecognizedFiles
          }
        : {})
    })
  }

  private removeMissingAccessibleResources(
    libraryId: number,
    accessibleRoots: ReadonlyMap<number, Readonly<MediaLibraryRoot>>,
    recordAudit: (event: LibraryPathCleanupAuditEvent) => void,
    collectEntries = true,
    candidates?: Iterable<LocalVideoResourceRef>,
    missingPolicy: 'studio' | 'keep' | 'remove' = 'studio'
  ): {
    removed: number
    promoted: number
    removedResources: LibraryScanResourceAuditEntry[]
    promotedResources: LibraryScanResourceAuditEntry[]
  } {
    let removed = 0
    let promoted = 0
    const removedResources: LibraryScanResourceAuditEntry[] = []
    const promotedResources: LibraryScanResourceAuditEntry[] = []
    const restore = (resource: VideoResource, root: Readonly<MediaLibraryRoot>, source: string) => {
      if (!resource.is_missing) return resource
      this.dependencies.authorizeRootFile(libraryId, root.id, source, root)
      getDb().prepare('UPDATE video_resources SET is_missing=0 WHERE id=? AND library_id=?')
        .run(resource.id, libraryId)
      return { ...resource, is_missing: 0 }
    }
    for (const ref of candidates ?? this.dependencies.listLocalResources(libraryId)) {
      const resource = this.dependencies.getResourceById(libraryId, ref.resource_id)
      if (!resource?.root_id) continue
      const root = accessibleRoots.get(resource.root_id)
      if (!root) continue
      if (resource.kind !== 'local' && !resource.strm_source_path) continue
      let pathState = this.dependencies.inspectPath(ref.locator)
      if (pathState === 'missing') {
        this.dependencies.authorizeRootDeletionTarget(libraryId, root.id, ref.locator, root)
        // Authorization also permits existing files. Confirm absence before a cascading deletion.
        if (missingPolicy === 'remove' || root.networkBinding) pathState = this.dependencies.inspectPath(ref.locator)
      }
      if (pathState === 'present') {
        restore(resource, root, ref.locator)
        continue
      }
      if (pathState === 'unknown') {
        throw new Error(`无法确认本地资源是否存在：${ref.locator}`)
      }

      // Studio libraries preserve the entry point of a multipart version while later discs remain.
      // Promoting another version here silently changes the user's default.
      const keepFirstDisc = missingPolicy === 'studio' && resource.part_number === 1 && resource.version_key &&
        this.dependencies.listResources(libraryId, ref.video_id)
          .some(item => item.version_key === resource.version_key && (item.part_number ?? 1) > 1)
      const keepForNote = missingPolicy !== 'keep' &&
        this.dependencies.protectsMissingSource(ref.video_id, resource.id, missingPolicy === 'remove')
      if (missingPolicy === 'keep' || keepFirstDisc || keepForNote) {
        getDb().prepare('UPDATE video_resources SET is_missing=1 WHERE id=? AND library_id=? AND is_missing=0').run(resource.id,libraryId)
        continue
      }
      const removedAudit = this.resourceAuditEntry(resource, 'missing')
      if (!removedAudit && (!collectEntries || this.dependencies.recordCleanupAudit)) {
        throw new Error('Cannot record cleanup audit for a missing video')
      }
      // A lost mount can also produce ENOENT. Recheck its identity before the last-source cascade.
      if (missingPolicy === 'remove') this.dependencies.authorizeRoot(libraryId, root.id, root)
      this.dependencies.removeResourceRecord(libraryId, resource.id)
      if ((!collectEntries || this.dependencies.recordCleanupAudit) && this.dependencies.getResourceById(libraryId, resource.id)) {
        throw new Error('Cleanup resource deletion did not take effect')
      }
      removed += 1
      if (removedAudit) {
        recordAudit({ section: 'removedResources', entry: removedAudit })
        if (collectEntries) removedResources.push(removedAudit)
      }
      if (!resource.is_primary) continue
      const remaining = this.dependencies.listResources(libraryId, ref.video_id)
        .filter((item) => item.id !== resource.id)
      // A sibling may be on a later cleanup page. Check its source now so a restored
      // file can be selected and a missing STRM file is never promoted as an ordinary link.
      const eligible = remaining.flatMap(item => {
        const source = item.kind === 'local' ? item.locator : item.strm_source_path
        if (!source) return [item]
        const owner = item.root_id && accessibleRoots.get(item.root_id)
        // Never stat a skipped share or promote a STRM from an unverified mount.
        if (!owner && item.root_id && readNetworkBinding(item.root_id)) return []
        if (missingPolicy !== 'remove' && (!owner || !owner.networkBinding)) return [item]
        if (owner && owner.networkBinding) this.dependencies.authorizeRootDeletionTarget(libraryId, owner.id, source, owner)
        if (!owner || this.dependencies.inspectPath(source) !== 'present') return []
        return [restore(item, owner, source)]
      })
      const promotedResource = selectPrimaryVideoResourceCandidate(
        eligible,
        (locator) => missingPolicy === 'remove' || this.dependencies.inspectPath(locator) === 'present'
      )
      if (!promotedResource) continue
      this.dependencies.setPrimaryResource(libraryId, ref.video_id, promotedResource.id)
      if (!collectEntries || this.dependencies.recordCleanupAudit) {
        const current = this.dependencies.getResourceById(libraryId, promotedResource.id)
        if (!current || current.video_id !== ref.video_id || current.is_primary !== 1) {
          throw new Error('Cleanup primary resource promotion did not take effect')
        }
      }
      promoted += 1
      const promotedAudit = this.resourceAuditEntry(promotedResource, 'promoted_after_removal')
      if (!promotedAudit && (!collectEntries || this.dependencies.recordCleanupAudit)) {
        throw new Error('Cannot record promotion audit for a missing video')
      }
      if (promotedAudit) {
        recordAudit({ section: 'promotedResources', entry: promotedAudit })
        if (collectEntries) promotedResources.push(promotedAudit)
      }
    }
    return { removed, promoted, removedResources, promotedResources }
  }

  private resourceAuditEntry(
    resource: VideoResource,
    reason: LibraryScanResourceAuditEntry['reason']
  ): LibraryScanResourceAuditEntry | null {
    const video = this.dependencies.getVideoById(resource.video_id)
    if (!video) return null
    return {
      ...(!video.code ? { personal: true as const } : {}),
      resourceId: resource.id,
      videoId: video.id,
      videoCode: video.code,
      videoTitle: video.title,
      resourceKind: resource.kind,
      sourcePath: resource.kind === 'local' ? resource.locator : resource.strm_source_path,
      displayName: resource.display_name,
      reason
    }
  }
}

export function createScanCoordinator(
  dependencies: Partial<ScanCoordinatorDependencies> = {}
): ScanCoordinator {
  return new ScanCoordinator({
    auditStorage: dependencies.auditStorage ?? 'entries',
    cleanupMode: dependencies.cleanupMode ?? (dependencies.auditStorage === 'json' ? 'atomic' : 'cooperative'),
    readScanSnapshot: dependencies.readScanSnapshot ?? readMediaLibraryScanSnapshot,
    bindRootIdentities:
      dependencies.bindRootIdentities ?? bindOnlineMediaLibraryRootIdentities,
    inspectRoot: dependencies.inspectRoot ?? inspectStableRoot,
    authorizeRoot: dependencies.authorizeRoot ?? authorizeMediaLibraryRoot,
    authorizeRootFile: dependencies.authorizeRootFile ?? authorizeMediaLibraryRootFile,
    authorizeRootDeletionTarget:
      dependencies.authorizeRootDeletionTarget ?? authorizeMediaLibraryRootDeletionTarget,
    scanFolders: dependencies.scanFolders ?? scanFolders,
    listLocalResources: dependencies.listLocalResources ?? iterateSourceManagedVideoResourceRefs,
    getResourceById: dependencies.getResourceById ?? getVideoResourceInLibrary,
    getVideoById: dependencies.getVideoById ?? getVideoById,
    listResources: dependencies.listResources ?? listVideoResources,
    protectsMissingSource: dependencies.protectsMissingSource ??
      ((videoId, resourceId, personal) => protectsMissingSource(getDb(), videoId, resourceId, personal)),
    removeResourceRecord: dependencies.removeResourceRecord ?? removeVideoResourceRecord,
    setPrimaryResource: dependencies.setPrimaryResource ?? setPrimaryVideoResource,
    inspectPath: dependencies.inspectPath ?? inspectLocalPath,
    reconcilePendingScanResources:
      dependencies.reconcilePendingScanResources ?? reconcilePendingScanResources,
    recoverPendingPathCleanups:
      dependencies.recoverPendingPathCleanups ?? recoverLegacyLibraryPathCleanups,
    listPendingPathCleanups:
      dependencies.listPendingPathCleanups ?? listPendingLibraryPathCleanupRoots,
    applyPendingPathCleanups:
      dependencies.applyPendingPathCleanups ?? applyPendingLibraryPathCleanups,
    recordCleanupAudit: dependencies.recordCleanupAudit,
    runCleanupTransaction: dependencies.runCleanupTransaction ?? runCleanupTransaction,
    removeResourceLessMemberships:
      dependencies.removeResourceLessMemberships ?? ((id, allowLast) => removeResourceLessMemberships(id, undefined, allowLast)),
    removeResourceLessMembershipsWithAudit:
      dependencies.removeResourceLessMembershipsWithAudit ?? ((id, sink, allowLast) => removeResourceLessMembershipsWithAudit(id, sink, undefined, allowLast)),
    removeResourceLessMembershipPage:
      dependencies.removeResourceLessMembershipPage ?? removeResourceLessMembershipPage,
    readPendingScanAuditEntries: dependencies.readPendingScanAuditEntries ?? readPendingScanAuditEntries,
    beginRun: dependencies.beginRun ?? beginLibraryScanRun,
    finishRun: dependencies.finishRun ?? finishLibraryScanRun,
    now: dependencies.now ?? (() => new Date().toISOString()),
    createRunId: dependencies.createRunId ?? randomUUID,
    gate: dependencies.gate ?? maintenanceTaskGate
  })
}

export const scanCoordinator = createScanCoordinator()
