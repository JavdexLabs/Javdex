import { createRemoteBackup } from './remoteBackup'
import { readRemoteWriterSecret } from './remoteWriterSecret'
import { catalogRemoteResult } from './catalogRemoteResults'
import { parseManageInput } from '@shared/manage/parse'
import type { CatalogOperationInput, CatalogWireInput } from '../../application/catalogOperationInputs'
import type { CatalogOperationResults } from '../../application/catalogOperationResults'
import { randomUUID } from 'node:crypto'
import { ManageHttpClient } from '@http/manageClient'
import type { VerifyServerCertificate } from '@http/pinnedFetch'
import type { LegacyServerConnectionMigration } from '../../desktop/legacyServerConnection'
import { createPlaybackBridge } from '@http/playbackBridge'
import { trustedDevicesSchema } from '@shared/serverUpdateTypes'
import { digestToken, generateSecret } from '@library/catalog/catalogSecrets'
import { structuredError, isStructuredError, type StructuredError } from '@shared/protocol/errors'
import type { HandshakeResult } from '@shared/protocol/handshake'
import type { CatalogIdentity } from '@shared/protocol/identity'
import type {
  DesktopSession,
  DesktopSessionState,
  DesktopWriterClaimRequest,
  DesktopWriterClaimResult
} from '@shared/desktop/session'
import type { CatalogBackend } from '../../application/catalogBackend'
import type { CatalogQueryContext, MutationContext } from '../../application/catalogBackend'
import type { DesktopCredentialStore } from '../../application/desktopPorts'
import { createRemoteSessionCapabilities } from '../../application/desktopCapabilities'
import {
  openRemoteImageDiskCache,
  type RemoteImageDiskCache
} from '../../services/remoteImageDiskCache'

export interface RemoteCatalogBackendOptions {
  baseUrl: string
  appVersion: string
  credentials: DesktopCredentialStore
  generation?: number
  timeoutMs?: number
  certificateSha256?: string
  verifyCertificate?: VerifyServerCertificate
  connectionMigration?: LegacyServerConnectionMigration
  /** Server-bound device identity survives an authorized catalog restore. */
  deviceIdentity?: { serverId: string; secret: string }
  workStore?: { putVerification(operationId: string, catalogId: string): void }
  userDataPath?: string
}

function requirePendingId(id: number | undefined): number {
  if (id == null) throw structuredError('INVALID_INPUT', '缺少待确认结果 ID')
  return id
}

export function createRemoteCatalogBackend(options: RemoteCatalogBackendOptions): CatalogBackend {
  const client = new ManageHttpClient({
    baseUrl: options.baseUrl,
    appVersion: options.appVersion,
    timeoutMs: options.timeoutMs,
    certificateSha256: options.certificateSha256,
    allowSelfSignedCertificate: !options.certificateSha256,
    verifyCertificate: options.verifyCertificate
  })
  const bridge = createPlaybackBridge(client.origin, client.fetch)
  const playback = new URL(client.origin).protocol === 'https:' ? bridge : null
  let generation = options.generation ?? 1
  const identity: CatalogIdentity = { mode: 'remote', catalogId: '' }
  let handshake: HandshakeResult | null = null
  let legacyHttpUpgradeRequired = false
  let secret: string | null = null
  let remoteImagesDir: string | null = null
  let sessionState: DesktopSessionState = 'disconnected'
  let sessionMessage: string | null = '尚未连接到远程资料库'
  let connectionRevision = 0
  let authorizationAbort = new AbortController()
  const sessionListeners = new Set<() => void>()
  const publishSession = (): void => { for (const listener of sessionListeners) listener() }
  const inFlight = new Set<AbortController>()
  let imageCache: RemoteImageDiskCache | null = null
  let imageCacheCatalogId: string | null = null

  const cacheFor = (catalogId: string): RemoteImageDiskCache | null => {
    if (!options.userDataPath || !catalogId) return null
    if (imageCache && imageCacheCatalogId === catalogId) return imageCache
    imageCache = openRemoteImageDiskCache({
      userDataPath: options.userDataPath,
      catalogId
    })
    imageCacheCatalogId = catalogId
    return imageCache
  }

  const session = (): DesktopSession => ({
    state: sessionState,
    mode: 'remote',
    remoteBaseUrl: options.baseUrl,
    legacyHttpUpgradeRequired,
    catalogId: identity.catalogId || null,
    serverId: identity.serverId ?? null,
    generation,
    writerEpoch: handshake?.writerEpoch ?? null,
    frozen: handshake?.ready === 'frozen' || sessionState === 'frozen',
    appVersion: handshake?.appVersion ?? null,
    desktopAppVersion: options.appVersion,
    schemaVersion: handshake?.schemaVersion ?? null,
    remoteImagesDir,
    message: sessionMessage
  })

  const trackSignal = (external?: AbortSignal): { signal: AbortSignal; done: () => void } => {
    const controller = new AbortController()
    const timeout = AbortSignal.timeout(client.timeoutMs)
    const onAbort = (): void => controller.abort()
    external?.addEventListener('abort', onAbort)
    if (external?.aborted) onAbort()
    timeout.addEventListener('abort', onAbort)
    inFlight.add(controller)
    return {
      signal: controller.signal,
      done: () => {
        inFlight.delete(controller)
        external?.removeEventListener('abort', onAbort)
        timeout.removeEventListener('abort', onAbort)
      }
    }
  }

  const abortInFlight = (): void => {
    for (const controller of [...inFlight]) controller.abort()
    inFlight.clear()
  }

  const markUnavailable = (error: StructuredError): never => {
    remoteImagesDir = null
    if (error.code === 'VERSION_MISMATCH') {
      sessionState = 'versionMismatch'
    } else if (error.code === 'AUTH_REQUIRED' || error.code === 'WRITER_REVOKED') {
      sessionState = 'authInvalid'
      secret = null
      connectionRevision += 1
      authorizationAbort.abort()
      abortInFlight()
    } else if (error.code === 'CATALOG_FROZEN') {
      sessionState = 'frozen'
    } else if (error.code === 'RECOVERY_REQUIRED') {
      sessionState = 'recoveryRequired'
    } else {
      sessionState = 'disconnected'
    }
    sessionMessage = error.message
    publishSession()
    throw error
  }

  // Authentication failures latch until an explicit reconnect or writer claim.
  // Late responses from an older connection must not invalidate a recovered session.
  const authenticated = async <T>(work: () => Promise<T>, refreshesIdentity = false): Promise<T> => {
    if (sessionState === 'authInvalid') throw structuredError('AUTH_REQUIRED', '写入授权已失效，请恢复授权后重试')
    const revision = connectionRevision
    // Another in-flight request may refresh the shared handshake before this
    // request receives its old-fence rejection. Compare to our starting fence.
    const previous = handshake
    for (let attempt = 0; ; attempt++) try {
      const result = await work()
      if (!refreshesIdentity && revision !== connectionRevision) throw structuredError('CONNECTION_UNAVAILABLE', '资料库连接已变化，请重新核对操作结果')
      return result
    } catch (error) {
      if (attempt === 0 && !refreshesIdentity && revision === connectionRevision && isStructuredError(error) && error.code === 'WRITER_REVOKED' && secret && previous) {
        const hello = await handshakeOnly()
        if (hello.writerEpoch !== previous.writerEpoch && hello.identity.serverId === previous.identity.serverId && hello.identity.catalogId === previous.identity.catalogId) {
          try {
            await client.post('writer.status', { serverId: hello.identity.serverId, catalogId: hello.identity.catalogId, writerEpoch: hello.writerEpoch, input: {} }, { bearer: secret })
          } catch (reason) {
            if (revision !== connectionRevision) throw structuredError('CONNECTION_UNAVAILABLE', '资料库连接已变化，请重新核对操作结果')
            if (isStructuredError(reason) && (reason.code === 'AUTH_REQUIRED' || reason.code === 'WRITER_REVOKED')) markUnavailable(reason)
            throw reason
          }
          if (revision !== connectionRevision) throw structuredError('CONNECTION_UNAVAILABLE', '资料库连接已变化，请重新核对操作结果')
          continue
        }
      }
      if (revision === connectionRevision && isStructuredError(error) && (error.code === 'AUTH_REQUIRED' || error.code === 'WRITER_REVOKED')) markUnavailable(error)
      throw error
    }
  }

  const handshakeOnly = async (signal?: AbortSignal): Promise<HandshakeResult> => {
    const revision = connectionRevision
    const migrating = options.connectionMigration
    const discovered = migrating?.handshake && !migrating.completed ? await migrating.handshake(
      signal ? AbortSignal.any([signal, authorizationAbort.signal]) : authorizationAbort.signal
    ) : undefined
    const hello = discovered ?? (await client.post(
      'handshake.get',
      { input: {} },
      { sendAppVersion: false, signal }
    )) as HandshakeResult
    if (revision !== connectionRevision) throw structuredError('CONNECTION_UNAVAILABLE', '资料库连接已变化')
    legacyHttpUpgradeRequired = Boolean(migrating && !migrating.completed && hello.appVersion === '0.8.0' && hello.schemaVersion === 19)
    if (migrating && !migrating.completed) migrating.checkIdentity(hello)
    identity.catalogId = hello.identity.catalogId
    identity.serverId = hello.identity.serverId
    handshake = hello
    if (hello.appVersion !== options.appVersion) {
      throw structuredError('VERSION_MISMATCH', '桌面与服务器应用版本不一致')
    }
    return hello
  }

  const ensureConnected = async (signal?: AbortSignal): Promise<HandshakeResult> => {
    if (sessionState === 'authInvalid') throw structuredError('AUTH_REQUIRED', '写入授权已失效，请恢复授权后重试')
    const revision = connectionRevision
    if (handshake && secret && (sessionState === 'available' || sessionState === 'frozen')) {
      return handshake
    }
    let claimRequired = false
    try {
      const hello = await handshakeOnly(signal)
      const storedSecret = await readRemoteWriterSecret(options, hello)
      if (revision !== connectionRevision) throw structuredError('CONNECTION_UNAVAILABLE', '资料库连接已变化')
      secret = storedSecret
      if (!secret || hello.writerEpoch === 0) {
        claimRequired = hello.writerEpoch === 0
        sessionState = hello.writerEpoch > 0 ? 'recoveryRequired' : 'claimRequired'
        sessionMessage =
          hello.writerEpoch > 0 ? '缺少写入凭据，需要重新领取' : '远程资料库尚未认主'
        throw structuredError(
          hello.writerEpoch > 0 ? 'RECOVERY_REQUIRED' : 'CONNECTION_UNAVAILABLE',
          sessionMessage
        )
      }
      await options.connectionMigration?.complete(hello, secret, signal ? AbortSignal.any([signal, authorizationAbort.signal]) : authorizationAbort.signal)
      if (revision !== connectionRevision) throw structuredError('CONNECTION_UNAVAILABLE', '资料库连接已变化')
      try {
        const storageInfo = (await client.post(
          'catalog.storageInfo',
          {
            serverId: hello.identity.serverId,
            catalogId: hello.identity.catalogId,
            writerEpoch: hello.writerEpoch,
            input: {}
          },
          {
            bearer: secret,
            signal: signal
              ? AbortSignal.any([signal, AbortSignal.timeout(3_000)])
              : AbortSignal.timeout(3_000)
          }
        )) as { imagesDir?: unknown }
        if (revision !== connectionRevision) throw structuredError('CONNECTION_UNAVAILABLE', '资料库连接已变化')
        remoteImagesDir = typeof storageInfo.imagesDir === 'string' && storageInfo.imagesDir.trim()
          ? storageInfo.imagesDir
          : null
      } catch (error) {
        if (revision !== connectionRevision) throw error
        // Missing optional metadata must not hide rejected authentication.
        if (isStructuredError(error) && (error.code === 'AUTH_REQUIRED' || error.code === 'WRITER_REVOKED')) throw error
        remoteImagesDir = null
        // Older metadata endpoints can be absent, but a public handshake is not authentication.
        if (hello.ready !== 'frozen') await client.post('writer.status', {
          serverId: hello.identity.serverId, catalogId: hello.identity.catalogId,
          writerEpoch: hello.writerEpoch, input: {}
        }, { bearer: secret, signal })
      }
      if (revision !== connectionRevision) throw structuredError('CONNECTION_UNAVAILABLE', '资料库连接已变化')
      if (hello.ready === 'frozen') {
        sessionState = 'frozen'
        sessionMessage = '资料库已冻结'
        return hello
      }
      sessionState = 'available'
      sessionMessage = null
      return hello
    } catch (error) {
      if (claimRequired || revision !== connectionRevision) throw error
      throw markUnavailable(
        isStructuredError(error) ? error : structuredError('CONNECTION_UNAVAILABLE', '无法连接远程资料库')
      )
    }
  }

  const wire = <K extends keyof CatalogOperationResults>(operation: K, input: unknown): CatalogWireInput<K> => {
    const parsed = parseManageInput(operation, input)
    if (!parsed.success) throw structuredError('INVALID_INPUT', `Invalid input for ${operation}`)
    return parsed.data as CatalogWireInput<K>
  }

  const query = async <K extends keyof CatalogOperationResults>(operation: K, input: CatalogWireInput<K>, signal?: AbortSignal): Promise<CatalogOperationResults[K]> => authenticated(async () => {
    const tracked = trackSignal(signal)
    try {
      const hello = await ensureConnected(tracked.signal)
      if (!secret) throw structuredError('RECOVERY_REQUIRED', '缺少写入凭据')
      return catalogRemoteResult(operation, await client.post(
        operation,
        {
          serverId: hello.identity.serverId,
          catalogId: hello.identity.catalogId,
          writerEpoch: hello.writerEpoch,
          input
        },
        { bearer: secret, signal: tracked.signal }
      ))
    } finally {
      tracked.done()
    }
  })

  const mutate = async <K extends keyof CatalogOperationResults>(
    operation: K,
    input: CatalogWireInput<K>,
    ctx: MutationContext
  ): Promise<CatalogOperationResults[K]> => authenticated(async () => {
    const tracked = trackSignal(ctx.signal)
    try {
      const hello = await ensureConnected(tracked.signal)
      if (!secret) throw structuredError('RECOVERY_REQUIRED', '缺少写入凭据')
      if (hello.writerEpoch < 1) {
        throw structuredError('AUTH_REQUIRED', '远程资料库尚未认主')
      }
      if (hello.identity.catalogId && !operation.startsWith('subtitles.')) {
        options.workStore?.putVerification(ctx.operationId, hello.identity.catalogId)
      }
      return catalogRemoteResult(operation, await client.post(
        operation,
        {
          operationId: ctx.operationId,
          serverId: hello.identity.serverId,
          catalogId: hello.identity.catalogId,
          writerEpoch: hello.writerEpoch,
          expectedVersions: ctx.expectedVersions,
          input
        },
        { bearer: secret, signal: tracked.signal }
      ))
    } finally {
      tracked.done()
    }
  })

  const q = <K extends keyof CatalogOperationResults>(operation: K) =>
    (input: CatalogOperationInput<K>, ctx?: CatalogQueryContext) =>
      query(operation, wire(operation, input), ctx?.signal)
  const m = <K extends keyof CatalogOperationResults>(operation: K) =>
    (input: CatalogOperationInput<K>, ctx: MutationContext) =>
      mutate(operation, wire(operation, input), ctx)
  const libraryMutation = (
    ctx: MutationContext,
    expectedRevision: number | undefined,
    field: 'L' | 'C',
    rootOperation = false
  ): MutationContext => ({
    ...ctx,
    expectedVersions: {
      ...ctx.expectedVersions,
      ...(expectedRevision == null ? {} : {
        [field]: ctx.expectedVersions[field] ?? { generation: 1, revision: expectedRevision }
      }),
      ...(rootOperation ? { G: ctx.expectedVersions.G ?? { generation: 1, revision: 1 } } : {})
    }
  })
  const libraryRevisionCommand = <K extends 'libraries.updateConfig' | 'libraries.archive' | 'libraries.restore' | 'libraries.cancelRootRemoval'>(operation: K) =>
    (input: CatalogOperationInput<K>, ctx: MutationContext) => {
      const { expectedRevision, ...rest } = input as CatalogOperationInput<K> & { expectedRevision?: number }
      return mutate(operation, wire(operation, rest), libraryMutation(ctx, expectedRevision,
        operation === 'libraries.updateConfig' ? 'C' : 'L', operation === 'libraries.cancelRootRemoval'))
    }
  const withPlan = (input: Record<string, unknown>, ctx: MutationContext): Record<string, unknown> => {
    const planDigest =
      typeof input.planDigest === 'string'
        ? input.planDigest
        : typeof input.expectedRevision === 'string'
          ? input.expectedRevision
          : typeof input.expectedImpactRevision === 'string'
            ? input.expectedImpactRevision
            : undefined
    const {
      expectedRevision: _expectedRevision,
      expectedImpactRevision: _expectedImpactRevision,
      operationId: _operationId,
      ...rest
    } = input
    return {
      ...rest,
      planId: typeof input.planId === 'string' ? input.planId : ctx.operationId,
      ...(planDigest ? { planDigest } : {})
    }
  }
  const mPlan = <K extends keyof CatalogOperationResults>(operation: K) => (input: CatalogOperationInput<K>, ctx: MutationContext) =>
    mutate(operation, wire(operation, withPlan(input as Record<string, unknown>, ctx)), ctx)
  const qPending = (qRev: number | undefined, ctx: MutationContext): MutationContext => ({
    ...ctx,
    expectedVersions: {
      ...ctx.expectedVersions,
      ...(qRev != null ? { Q: ctx.expectedVersions.Q ?? { generation: 1, revision: qRev } } : {})
    }
  })

  const reconnect = async (): Promise<DesktopSession> => {
    bridge.clear()
    connectionRevision += 1
    const revision = connectionRevision
    authorizationAbort.abort()
    authorizationAbort = new AbortController()
    abortInFlight()
    generation += 1
    handshake = null
    legacyHttpUpgradeRequired = false
    secret = null
    remoteImagesDir = null
    sessionState = 'disconnected'
    sessionMessage = '正在重新连接'
    try {
      await ensureConnected()
    } catch {
      // Session state already records the failure; callers read the snapshot.
    }
    if (revision === connectionRevision) publishSession()
    return session()
  }

  const claimWriter = async (input: DesktopWriterClaimRequest): Promise<DesktopWriterClaimResult> => {
    const tracked = trackSignal()
    try {
      const hello = await handshakeOnly(tracked.signal)
      const nextSecret = generateSecret()
      const result = (await client.post(
        'writer.claim',
        {
          serverId: hello.identity.serverId,
          catalogId: hello.identity.catalogId,
          input: {
            kind: input.kind,
            oneTimeToken: input.oneTimeToken,
            candidate: { claimId: randomUUID(), secretDigest: digestToken(nextSecret) }
          }
        },
        { signal: tracked.signal }
      )) as DesktopWriterClaimResult
      if (result.status === 'consumed' && result.bound) {
        await options.credentials.writeWriterSecret(hello.identity.catalogId, nextSecret)
      }
      await reconnect()
      return result
    } finally {
      tracked.done()
    }
  }

  const backup = createRemoteBackup(options, reconnect, () => authorizationAbort.signal, client)
  return {
    backup: {
      // A completed restore deliberately refreshes the catalog identity before returning its receipt.
      request: input => authenticated(() => backup.request(input), true),
      upload: (id, offset, data) => authenticated(() => backup.upload(id, offset, data)),
      download: (id, offset) => authenticated(() => backup.download(id, offset))
    },
    mode: 'remote',
    identity,
    get generation() {
      return generation
    },
    capabilities: () => createRemoteSessionCapabilities(sessionState, handshake?.ready === 'frozen'),
    supportsVideoSubtitleFiles: () => handshake?.capabilities?.videoSubtitleFiles === true,
    session,
    onSessionChanged(listener) { sessionListeners.add(listener); return () => { sessionListeners.delete(listener) } },
    reconnect,
    claimWriter,
    devices: {
      list: () => authenticated(async () => {
        const hello = await ensureConnected()
        return trustedDevicesSchema.parse(await client.post('devices.list', { serverId: hello.identity.serverId, catalogId: hello.identity.catalogId, writerEpoch: hello.writerEpoch, input: {} }, { bearer: secret! }))
      }),
      revoke: id => authenticated(async () => {
        const hello = await ensureConnected()
        const result = trustedDevicesSchema.parse(await client.post('devices.revoke', { serverId: hello.identity.serverId, catalogId: hello.identity.catalogId, writerEpoch: hello.writerEpoch,
          operationId: randomUUID(), expectedVersions: {}, input: { deviceId: id } }, { bearer: secret! }))
        await handshakeOnly()
        return result
      })
    },
    queries: {
      homeLoad: q('home.load'),
      homeSearch: q('home.search'),
      listVideos: q('videos.list'),
      videoSelectionCards: q('videos.selectionCards'),
      videoSelectionPage: q('videos.selectionPage'),
      videoCardsByIds: q('videos.cardsByIds'),
      getVideo: q('videos.get'),
      listVideoYears: q('videos.years'),
      resolveScrapeFields: q('scrape.fields'),
      listVideoSources: q('videos.sources'),
      getResource: q('videos.getResource'),
      listTags: q('tags.list'),
      listManualTags: q('tags.listManual'),
      tagLabels: q('tags.labels'),
      tagFilterOptions: q('tags.filterOptions'),
      tagManualOptions: q('tags.manualOptions'),
      overviewStats: (input, ctx) => query('catalog.overviewStats', input ?? {}, ctx?.signal)
    },
    videos: {
      edit: m('videos.edit'),
      applyTranslation: m('videos.applyTranslation'),
      translationTargets: q('videos.translationTargets'),
      setRating: m('videos.setRating'),
      clearMeta: m('videos.clearMeta'),
      markScrapeSuccess: m('videos.markScrapeSuccess'),
      markScrapeFailed: m('videos.markScrapeFailed'),
      deleteSample: m('videos.deleteSample'),
      addManualTag: m('videos.addManualTag'),
      addExistingManualTag: m('videos.addExistingManualTag'),
      removeManualTag: m('videos.removeManualTag'),
      correctImport: m('videos.correctImport'),
      importResource: m('videos.importResource'),
      updateResource: m('videos.updateResource'),
      updateLocalResourceLabel: m('videos.updateLocalResourceLabel'),
      organize: m('videos.organize'),
      fillMissingResourceQuality: m('videos.fillMissingResourceQuality'),
      setPrimaryResource: m('videos.setPrimaryResource'),
      removeResource: m('videos.removeResource'),
      previewRemoveFromLibrary: q('videos.previewRemoveFromLibrary'),
      removeFromLibrary: mPlan('videos.removeFromLibrary'),
      previewMoveResource: q('videos.previewMoveResource'),
      moveResource: mPlan('videos.moveResource'),
      previewDeleteGlobal: q('videos.previewDeleteGlobal'),
      deleteGlobal: mPlan('videos.deleteGlobal'),
      merge: m('videos.merge'),
      splitResource: m('videos.splitResource'),
      setPoster: m('videos.setPoster'),
      importSamples: m('videos.importSamples'),
      applyScrapeCandidate: m('videos.applyScrapeCandidate')
    },
    actresses: {
      list: q('actresses.list'),
      listPage: q('actresses.listPage'),
      pickerPage: q('actresses.pickerPage'),
      pickerGet: q('actresses.pickerGet'),
      get: q('actresses.get'),
      profile: q('actresses.profile'),
      metadata: q('actresses.metadata'),
      videoPage: q('actresses.videoPage'),
      galleryPage: q('actresses.galleryPage'),
      avatarSourceInfo: q('actresses.avatarSourceInfo'),
      mergeCandidates: q('actresses.mergeCandidates'),
      testTargetPage: q('actresses.testTargetPage'),
      deletePreview: q('actresses.deletePreview'),
      edit: m('actresses.edit'),
      delete: m('actresses.delete'),
      deleteBatch: m('actresses.deleteBatch'),
      clearMeta: m('actresses.clearMeta'),
      merge: m('actresses.merge'),
      markScrapeSuccess: m('actresses.markScrapeSuccess'),
      markScrapeFailed: m('actresses.markScrapeFailed'),
      deleteGallery: m('actresses.deleteGallery'),
      setPoster: m('actresses.setPoster'),
      importGallery: m('actresses.importGallery'),
      applyCrop: m('actresses.applyCrop'),
      applyScrapeCandidate: m('actresses.applyScrapeCandidate'),
      submitConflict: m('actressConflicts.submit'),
      conflictList: q('actressConflicts.list'),
      conflictQueuePage: q('actressConflicts.queuePage'),
      conflictGet: q('actressConflicts.get'),
      conflictCount: q('actressConflicts.count'),
      conflictSummary: q('actressConflicts.summary'),
      inspectName: (input, ctx) =>
        query('actressConflicts.inspectName', { name: (input as { name: string }).name }, ctx?.signal),
      discardConflict: (input, ctx) =>
        mutate(
          'actressConflicts.discard',
          { pendingId: (input as { pendingId: number }).pendingId },
          qPending((input as { expectedRevision?: number }).expectedRevision, ctx)
        ),
      validateIllegal: (input, ctx) =>
        mutate(
          'actressConflicts.validateIllegal',
          {
            pendingId: requirePendingId(
              (input as { pendingId?: number }).pendingId ??
              (input as { snapshot?: { candidates?: Array<{ pendingId: number }> } }).snapshot
                ?.candidates?.[0]?.pendingId),
            replacements: input
          },
          ctx
        ),
      resolveConflict: (input, ctx) => {
        const body = input as { pendingId?: number; snapshot?: { candidates?: Array<{ pendingId: number }> } }
        return mutate(
          'actressConflicts.resolve',
          {
            pendingId: requirePendingId(body.pendingId ?? body.snapshot?.candidates?.[0]?.pendingId),
            choices: input
          },
          ctx
        )
      }
    },
    classifications: {
      listOrganizations: q('organizations.list'),
      pageOrganizations: q('organizations.page'),
      getOrganization: q('organizations.get'),
      organizationOptions: q('organizations.options'),
      organizationMergeOptions: q('organizations.mergeOptions'),
      createOrganization: m('organizations.create'),
      updateOrganization: m('organizations.update'),
      mergeOrganizations: m('organizations.merge'),
      organizationRoleRemovePreview: q('organizations.roleRemovePreview'),
      organizationRoleRemove: mPlan('organizations.roleRemove'),
      organizationDeletePreview: q('organizations.deletePreview'),
      deleteOrganization: mPlan('organizations.delete'),
      listDirectors: q('directors.list'),
      pageDirectors: q('directors.page'),
      getDirector: q('directors.get'),
      directorOptions: q('directors.options'),
      createDirector: m('directors.create'),
      updateDirector: m('directors.update'),
      mergeDirectors: m('directors.merge'),
      directorDeletePreview: q('directors.deletePreview'),
      deleteDirector: mPlan('directors.delete'),
      listSeries: q('series.list'),
      pageSeries: q('series.page'),
      getSeries: q('series.get'),
      seriesOptions: q('series.options'),
      createSeries: m('series.create'),
      updateSeries: m('series.update'),
      mergeSeries: m('series.merge'),
      seriesDeletePreview: q('series.deletePreview'),
      deleteSeries: mPlan('series.delete'),
      imagePage: q('classificationImages.page'),
      imageCandidates: q('classificationImages.candidates'),
      setImage: m('classificationImages.set')
    },
    notes: {
      tags: q('notes.tags'),
      previewShift: q('notes.previewShift'),
      shift: m('notes.shift'),
      exportNotes: q('notes.exportNotes'),
      previewImport: q('notes.previewImport'),
      importNotes: m('notes.importNotes'),
      playlists: q('notes.playlists'),
      changePlaylist: m('notes.changePlaylist'),
      queue: q('notes.queue'),
      source: q('notes.source'),
      storage: q('notes.storage'),
      bulk: m('notes.bulk'),
      previewRemoval: q('notes.previewRemoval'),
      get: q('notes.get'),
      list: q('notes.list'),
      create: m('notes.create'),
      update: m('notes.update'),
      trash: m('notes.trash'),
      restore: m('notes.restore'),
      purge: m('notes.purge')
    },
    playlists: {
      list: q('playlists.list'),
      listPage: q('playlists.listPage'),
      get: q('playlists.get'),
      getPage: q('playlists.getPage'),
      metadata: q('playlists.metadata'),
      videoPage: q('playlists.videoPage'),
      listForVideo: q('playlists.listForVideo'),
      create: m('playlists.create'),
      update: m('playlists.update'),
      delete: m('playlists.delete'),
      saveSelection: m('playlists.saveSelection'),
      addVideo: m('playlists.addVideo'),
      removeVideo: m('playlists.removeVideo'),
      applyImport: m('playlists.applyImport')
    },
    libraries: {
      list: (input, ctx) => query('libraries.list', input ?? {}, ctx?.signal),
      get: q('libraries.get'),
      networkPreview: q('libraries.networkPreview'),
      networkCommit: ({ request, token, expectedRevision }, ctx) =>
        mutate('libraries.networkCommit', { request, token }, libraryMutation(ctx, expectedRevision, 'L', true)),
      browseMount: q('libraries.browseMount'),
      coverTargets: q('libraries.coverTargets'),
      fillCover: m('libraries.fillCover'),
      create: m('libraries.create'),
      update: (input, ctx) => {
        const { expectedRevision, ...rest } = input as CatalogOperationInput<'libraries.update'> & { expectedRevision?: number }
        const payload = 'patch' in rest ? { libraryId: rest.libraryId, ...rest.patch } : rest
        return mutate('libraries.update', wire('libraries.update', payload), libraryMutation(ctx, expectedRevision, 'L'))
      },
      updateConfig: libraryRevisionCommand('libraries.updateConfig'),
      archive: libraryRevisionCommand('libraries.archive'),
      restore: libraryRevisionCommand('libraries.restore'),
      deletePreview: q('libraries.deletePreview'),
      delete: (input, ctx) => {
        const local = (input ?? {}) as {
          libraryId: number
          expectedRevision?: number
          expectedImpactRevision?: string
          planId?: string
          planDigest?: string
        }
        return mutate(
          'libraries.delete',
          wire('libraries.delete', withPlan(
            {
              libraryId: local.libraryId,
              planId: local.planId,
              planDigest: local.planDigest ?? local.expectedImpactRevision
            },
            ctx
          )),
          {
            ...ctx,
            expectedVersions: {
              ...ctx.expectedVersions,
              ...(local.expectedRevision != null
                ? {
                    L: ctx.expectedVersions.L ?? { generation: 1, revision: local.expectedRevision }
                  }
                : {}),
              // The server's maintenance contract also requires the root
              // generation/resource scopes for destructive library removal.
              // IPC only carries the library revision and preview digest, so
              // keep the existing caller versions and fill the opaque scopes
              // with their first-generation sentinel when absent.
              G: ctx.expectedVersions.G ?? { generation: 1, revision: 1 },
              R: ctx.expectedVersions.R ?? { generation: 1, revision: 1 }
            }
          }
        )
      },
      addRoot: (input, ctx) => {
        const local = input as {
          libraryId: number
          expectedRevision?: number
          root: { mountSelectionId?: string; relativePath?: string; selectionRevision?: string; path?: string; position?: number; state?: 'active' | 'disabled' | 'pending_removal' }
        }
        if (local.root.path) {
          throw structuredError('INVALID_INPUT', '远程添加根目录不能发送主机路径')
        }
        if (!local.root.mountSelectionId) {
          throw structuredError('INVALID_INPUT', '远程添加根目录必须使用 mountSelectionId')
        }
        return mutate(
          'libraries.addRoot',
          {
            libraryId: local.libraryId,
            root: {
              mountSelectionId: local.root.mountSelectionId,
              ...(local.root.selectionRevision ? { selectionRevision: local.root.selectionRevision } : {}),
              ...(local.root.relativePath != null ? { relativePath: local.root.relativePath } : {}),
              ...(local.root.position != null ? { position: local.root.position } : {}),
              ...(local.root.state != null ? { state: local.root.state } : {})
            }
          },
          libraryMutation(ctx, local.expectedRevision, 'L', true)
        )
      },
      updateRoot: (input, ctx) => {
        const local = input as {
          libraryId: number
          expectedRevision?: number
          rootId: number
          position?: number
          state?: 'active' | 'disabled' | 'pending_removal'
          patch?: { position?: number; state?: 'active' | 'disabled' | 'pending_removal'; path?: string }
        }
        if (local.patch?.path) {
          throw structuredError('INVALID_INPUT', '远程不能重绑根目录路径')
        }
        return mutate(
          'libraries.updateRoot',
          {
            libraryId: local.libraryId,
            rootId: local.rootId,
            ...(local.position != null || local.patch?.position != null
              ? { position: local.position ?? local.patch?.position }
              : {}),
            ...(local.state != null || local.patch?.state != null
              ? { state: local.state ?? local.patch?.state }
              : {})
          },
          libraryMutation(ctx, local.expectedRevision, 'L', true)
        )
      },
      removeRoot: (input, ctx) => {
        const local = (input ?? {}) as {
          libraryId: number
          rootId: number
          expectedRevision?: number
          expectedImpactRevision?: string
          planId?: string
          planDigest?: string
        }
        return mutate(
          'libraries.removeRoot',
          wire('libraries.removeRoot', withPlan(
            {
              libraryId: local.libraryId,
              rootId: local.rootId,
              planId: local.planId,
              planDigest: local.planDigest ?? local.expectedImpactRevision
            },
            ctx
          )),
          {
            ...ctx,
            expectedVersions: {
              ...ctx.expectedVersions,
              ...(local.expectedRevision != null
                ? {
                    L: ctx.expectedVersions.L ?? { generation: 1, revision: local.expectedRevision }
                  }
                : {}),
              G: ctx.expectedVersions.G ?? { generation: 1, revision: 1 },
              R: ctx.expectedVersions.R ?? { generation: 1, revision: 1 }
            }
          }
        )
      },
      previewRootRemoval: q('libraries.removeRootPreview'),
      cancelRootRemoval: libraryRevisionCommand('libraries.cancelRootRemoval'),
      runScan: m('scans.run'),
      cancelScan: m('scans.cancel'),
      latestScan: q('scans.getLatest'),
      auditGet: q('scans.auditGet'),
      auditHeader: q('scans.auditHeader'),
      auditPage: q('scans.auditPage'),
      auditViewPage: (input, ctx) => {
        const local = input
        return query(
          'scans.auditViewPage',
          {
            libraryId: local.libraryId,
            tab: local.tab,
            ...(local.outcome != null ? { outcome: local.outcome } : {}),
            ...(local.changesFilter != null ? { changesFilter: local.changesFilter } : {}),
            ...(local.search != null ? { search: local.search } : {}),
            ...(local.locale != null ? { locale: local.locale } : {}),
            ...(local.limit != null ? { limit: local.limit } : {}),
            ...(local.offset != null ? { offset: local.offset } : {}),
            ...(local.anchor != null ? { anchor: local.anchor } : {})
          },
          ctx?.signal
        )
      },
      getPendingScan: (input, ctx) =>
        query('pendingScan.get', { groupId: (input as { groupId: number }).groupId }, ctx?.signal),
      listPendingScans: q('pendingScan.list'),
      pagePendingScanQueue: q('pendingScan.queuePage'),
      countPendingScanQueue: q('pendingScan.queueCount'),
      pendingAuditPresence: (input, ctx) => {
        const local = (input ?? {}) as {
          libraryId: number
          groupIds?: number[]
          scrapeIds?: number[]
        }
        return query(
          'pendingAudit.presence',
          {
            libraryId: local.libraryId,
            groupIds: local.groupIds ?? [],
            scrapeIds: local.scrapeIds ?? []
          },
          ctx?.signal
        )
      },
      previewRenameFile: q('files.renamePreview'),
      renameFile: mPlan('files.rename'),
      importManual: m('files.importManual'),
      resolvePendingScan: (input, ctx) => {
        const local = input as {
          groupId: number
          assignments: CatalogWireInput<'pendingScan.resolve'>['assignments']
          primaryResourceIds?: Record<string, number>
          expectedRevision?: number
        }
        return mutate(
          'pendingScan.resolve',
          {
            groupId: local.groupId,
            assignments: local.assignments,
            ...(local.primaryResourceIds ? { primaryResourceIds: local.primaryResourceIds } : {})
          },
          qPending(local.expectedRevision, ctx)
        )
      },
    },
    nfo: {
      getOptions: q('nfo.getOptions'),
      updatePreferences: m('nfo.updatePreferences'),
      plan: m('nfo.plan'),
      discardPlan: m('nfo.discardPlan'),
      start: m('nfo.start'),
      terminate: m('nfo.terminate'),
      state: q('nfo.state')
    },
    browser: {
      status: (input, ctx) => query('browser.status', input ?? {}, ctx?.signal),
      setEnabled: m('browser.setEnabled'),
      pairOpen: m('browser.pairOpen'),
      pairClose: m('browser.pairClose'),
      pairInspect: q('browser.pairInspect'),
      pairDecide: m('browser.pairDecide'),
      playerRemove: m('browser.playerRemove'),
      deviceRemove: m('browser.deviceRemove'),
      deviceRename: m('browser.deviceRename'),
      deviceReset: m('browser.deviceReset'),
      revokeSessions: m('browser.revokeSessions')
    },
    tasks: {
      get: q('tasks.get'),
      list: q('tasks.list'),
      cancel: m('tasks.cancel'),
      async getOperation(input, ctx) {
        return query('operations.get', input, ctx?.signal)
      },
      createTargetList: m('targetLists.create'),
      countTargets: q('targetLists.count'),
      pageTargetList: q('targetLists.page')
    },
    pendingVideoScrapes: {
      count: q('pendingVideoScrapes.count'),
      existingIds: q('pendingVideoScrapes.existingIds'),
      page: q('pendingVideoScrapes.page'),
      get: q('pendingVideoScrapes.get'),
      list: q('pendingVideoScrapes.list'),
      replace: m('pendingVideoScrapes.replace'),
      confirm: m('pendingVideoScrapes.confirm'),
      discard: m('pendingVideoScrapes.discard')
    },
    agentMetadata: {
      preview: q('agentMetadata.preview'),
      findReady: q('agentMetadata.findReady'),
      apply: m('agentMetadata.apply'),
      discard: m('agentMetadata.discard')
    },
    assets: {
      async createUpload(input, ctx) {
        const result = await mutate('uploads.create', wire('uploads.create', input), ctx)
        return result
      },
      async inspectUpload(input, ctx) {
        return query('uploads.inspect', input, ctx?.signal)
      },
      async putUpload(input, ctx) {
        return authenticated(async () => {
          const tracked = trackSignal(ctx?.signal)
          try {
            await ensureConnected(tracked.signal)
            if (!secret) throw structuredError('RECOVERY_REQUIRED', '缺少写入凭据')
            return await client.putUpload(input.uploadId, input.body, input.contentType, {
              bearer: secret,
              signal: tracked.signal
          }) as import('@shared/protocol/uploads').UploadInspectResult
        } finally {
          tracked.done()
        }
        })
      },
      inspectSubtitles: q('subtitles.inspect'),
      readSubtitle: q('subtitles.read'),
      publishSubtitle: m('subtitles.publish'),
      listSubtitleFiles: q('subtitles.listFiles'),
      readSubtitleFile: q('subtitles.readFile'),
      attachSubtitleFile: m('subtitles.attachFile'),
      deleteSubtitleFile: m('subtitles.deleteFile'),
      async grantPlayback(input, ctx) {
        input = { ...input }
        const issue = async (signal = ctx?.signal) => {
          const grant = await query('play.grant', input, signal)
          if (grant.resourceId !== input.resourceId) throw structuredError('IDENTITY_CONFLICT', '影片资源已变化')
          grant.playbackHandle = new URL(grant.playbackHandle, client.origin).href
          return grant
        }
        if (playback && !ctx?.sessionBound) {
          await ensureConnected(ctx?.signal)
          const key = JSON.stringify([connectionRevision, identity.serverId, identity.catalogId,
            input.libraryId, input.videoId, input.resourceId, input.locatorRevision])
          return playback.external(key, issue, ctx?.signal)
        }
        const grant = await issue()
        ctx?.signal?.throwIfAborted()
        if (playback || ctx?.onReadError) {
          const revision = connectionRevision, catalogId = identity.catalogId, serverId = identity.serverId
          grant.playbackHandle = await bridge.grant(grant.playbackHandle, grant.expiresAt, {
            onReadError: ctx?.onReadError,
            signal: ctx?.signal,
            renew: ctx?.sessionBound ? async signal => {
              const current = (): boolean => revision === connectionRevision && catalogId === identity.catalogId && serverId === identity.serverId
              if (!current()) throw structuredError('CONNECTION_UNAVAILABLE', '播放连接已变化')
              const renewed = await query('play.grant', input, signal)
              signal.throwIfAborted()
              if (!current() || renewed.resourceId !== input.resourceId) throw structuredError('IDENTITY_CONFLICT', '影片资源已变化')
              return { url: new URL(renewed.playbackHandle, client.origin).href, expiresAt: renewed.expiresAt }
            } : undefined
          })
        }
        return grant
      },
      async readImage(input, ctx) {
        return authenticated(async () => {
          const tracked = trackSignal(ctx?.signal)
          try {
            const hello = await ensureConnected(tracked.signal)
            if (!secret) throw structuredError('RECOVERY_REQUIRED', '缺少写入凭据')
            // Private frames must be re-authorized, even when a device has viewed them before.
            const cache = /(?:^|[\\/])note_screenshots[\\/]/i.test(input.relPath) ? null : cacheFor(hello.identity.catalogId)
            if (!tracked.signal.aborted) {
              const hit = cache?.get(input.relPath, input.size)
              if (hit) return hit
            }
            const image = await client.getAsset(input.relPath, {
              bearer: secret,
              signal: tracked.signal,
              size: input.size
          })
          if (!tracked.signal.aborted) cache?.set(input.relPath, image.mime, image.body, input.size)
          return image
        } finally {
          tracked.done()
        }
        })
      }
    },
    releasePlayback: handle => bridge.release(handle),
    finishExternalPlayback: (handle, opened) => playback?.finishExternal(handle, opened),
    async dispose(): Promise<void> {
      await bridge.close()
      await client.close()
      connectionRevision += 1
      authorizationAbort.abort()
      sessionListeners.clear()
      abortInFlight()
      handshake = null
      secret = null
      sessionState = 'disconnected'
      sessionMessage = '已断开远程资料库'
    }
  }
}
