import { releaseMountObservers } from '@library/scan/networkMount'
import { releaseNetworkPreviews } from '@library/scan/networkRootService'
import { recoverNetworkRoots } from './networkRootRecovery'
import { transferBackup, setBackupRestoredHandler } from './manageBackup'
import { recoverBackupOperations } from '@library/catalog/catalogBackup'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { watchRemoteCoverImports } from '@library/catalog/remotePersonalCovers'
import { closeDatabase, initDatabaseAtPath } from '@library/db/database'
import { recoverInterruptedLibraryScanRuns } from '@library/db/libraryScanRepo'
import { recoverCatalogImages } from '@library/catalog/catalogImageRecovery'
import { recoverCatalogMaintenance } from '@library/catalog/catalogMaintenanceRecover'
import { inspectServerPlayStream, pruneExpiredPlayGrants, setPlayGrantListener } from '@library/catalog/catalogPlay'
import { closePlayStreams } from '@http/play'
import { scanCoordinator } from '@library/scan/scanCoordinator'
import { automaticScanScheduler } from '@library/scan/automaticScanScheduler'
import { isWriterBound, readCatalogIdentity } from '@library/catalog/catalogIdentity'
import { ensureMediaAssetDirsAt } from '@library/assetStoragePaths'
import { createWorkerWebCatalog } from '@http/catalogWorkerAdapter'
import { WebServer } from '@http/server'
import { WebSessions } from '@http/auth'
import { JELLYFIN_DEVICES_FILE, loadJellyfinSessions, reconcileJellyfinCredentials } from '@http/jellyfin/credentials'
import { httpBrowserOrigin } from '@http/gatewayPeer'
import { constrainMediaToMounts, gateCatalogUntilBound } from './catalogGate'
import type { ServerConfig } from './config'
import { acquireDataDirLock, ensureLocalDataDir, ensureMediaMounts } from './filesystem'
import { configureServerLibraryHost, ensureServerCatalog } from './identity'
import { assertSharpDecode } from './imageCodec'
import { dispatchManageOperation, putManageUpload, getManageAsset } from './manageDispatch'
import { SERVER_APP_VERSION } from './appVersion'
import { readUpdateGuard } from './updateGuard'
import { WebCatalogWorkerClient } from './webCatalogWorkerClient'
import {
  setManageBrowserSurface,
  type ManageBrowserStatus,
  type ManageBrowserSurface
} from './manageBrowser'

export interface JavdexServerHandle {
  port: number
  dataDir: string
  stop(signal?: NodeJS.Signals): Promise<void>
}

export function defaultWebCatalogWorkerEntry(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'webCatalogWorker.js')
}

const BROWSER_SURFACE_FILE = 'browser-surface.json'

function loadBrowserEnabled(dataDir: string): boolean {
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(dataDir, BROWSER_SURFACE_FILE), 'utf8')
    ) as { enabled?: unknown }
    return raw.enabled !== false
  } catch {
    return true
  }
}

function persistBrowserEnabled(dataDir: string, enabled: boolean): void {
  fs.writeFileSync(path.join(dataDir, BROWSER_SURFACE_FILE), JSON.stringify({ enabled }), {
    mode: 0o600
  })
}

function createBrowserSurface(
  http: WebServer,
  config: ServerConfig,
  port: number
): ManageBrowserSurface {
  const status = (): ManageBrowserStatus => ({
    enabled: http.browserEnabled,
    running: http.browserEnabled,
    port,
    username: config.web.username,
    hasPassword: true,
    urls: process.env.JAVDEX_GATEWAY_TOKEN && process.env.JAVDEX_PUBLIC_URL ? [httpBrowserOrigin(process.env.JAVDEX_PUBLIC_URL), new URL(process.env.JAVDEX_PUBLIC_URL).origin] : (config.accessHosts.length > 0 ? config.accessHosts : ['127.0.0.1']).map(
      (host) => `http://${host}:${port}`
    ),
    devices: http.devices,
    players: http.playerDevices,
    pairingUntil: http.pairing.enabledUntil,
    pairingActivity: http.pairing.activity(),
    sessions: http.sessionCount,
    error: null
  })
  return {
    status,
    setEnabled(enabled) {
      http.setBrowserEnabled(enabled)
      persistBrowserEnabled(config.dataDir, enabled)
      return status()
    },
    pairOpen() {
      http.pairing.open()
      return status()
    },
    pairClose() {
      http.pairing.clear()
      return status()
    },
    pairInspect(code) {
      return http.pairing.inspect(code)
    },
    pairDecide(code, approve) {
      http.pairing.decide(code, approve)
      return status()
    },
    deviceRemove(id) {
      http.removeDevice(id)
      return status()
    },
    playerRemove(id) {
      http.removePlayer(id)
      return status()
    },
    deviceRename(id, name) {
      http.renameDevice(id, name)
      return status()
    },
    deviceReset(id) {
      http.removeDevice(id)
      return status()
    },
    revokeSessions() {
      http.revokeSessions()
      return status()
    }
  }
}

export async function startJavdexServer(
  config: ServerConfig,
  options: { workerEntry?: string; bootstrapToken?: string; updateJobId?: string } = {}
): Promise<JavdexServerHandle> {
  if (process.versions.electron) {
    throw new Error('服务器宿主不能在 Electron 中启动')
  }
  await assertSharpDecode()
  ensureLocalDataDir(config.dataDir)
  let updatePending = readUpdateGuard(config.dataDir, options.updateJobId) === 'verifying'
  const mountRoots = ensureMediaMounts(config.dataDir, config.imagesDir, config.mediaMounts)
  const lock = acquireDataDirLock(config.dataDir)
  let worker: WebCatalogWorkerClient | undefined
  let http: WebServer | undefined
  let ready = false
  let stopping = false
  let activationTimer: ReturnType<typeof setInterval> | undefined
  let stopCoverImports: (() => void) | undefined
  let networkTimer: ReturnType<typeof setInterval> | undefined
  let playbackCleanupTimer: ReturnType<typeof setInterval> | undefined
  const fail = async (error: unknown): Promise<never> => {
    clearInterval(networkTimer)
    releaseNetworkPreviews()
    releaseMountObservers()
    clearInterval(playbackCleanupTimer)
    clearInterval(activationTimer)
    setPlayGrantListener(null)
    setManageBrowserSurface(null)
    setBackupRestoredHandler(undefined)
    try {
      await http?.stop()
    } catch {
      // Keep the original startup error.
    }
    try {
      await worker?.dispose()
    } catch {
      // Keep the original startup error.
    }
    stopCoverImports?.()
    closeDatabase()
    lock.release()
    throw error
  }
  try {
    configureServerLibraryHost(config)
    ensureMediaAssetDirsAt(config.imagesDir)
    const database = initDatabaseAtPath(path.join(config.dataDir, 'library.db'))
    stopCoverImports = watchRemoteCoverImports(database)
    const sessions = new WebSessions(Date.now, path.join(config.dataDir, 'web-devices.json'))
    let players: WebSessions | undefined
    try {
      const loaded = loadJellyfinSessions(config.dataDir)
      await reconcileJellyfinCredentials(config.dataDir, loaded, config.web.username, config.web.passwordHash, config.web.verifyPreviousPassword)
      players = loaded
    } catch {
      console.warn('[Jellyfin] 无法确认播放器授权记录，播放器入口暂不可用。')
    }
    const revokeRestoredAccess = (): void => {
      try {
        if (http && players) http.revokePlayersForRestore()
        else if (players) players.clear()
        else WebSessions.reset(path.join(config.dataDir, JELLYFIN_DEVICES_FILE))
      } finally {
        if (http) http.revokeSessions()
        else sessions.clear()
      }
    }
    const recover = (): void => {
      recoverBackupOperations({ mode: 'remote', appVersion: SERVER_APP_VERSION, onRestored: revokeRestoredAccess }, database)
      recoverInterruptedLibraryScanRuns(database)
      recoverCatalogImages(database)
      recoverCatalogMaintenance(database)
    }
    if (!updatePending) recover()
    ensureServerCatalog(config, { bootstrapToken: isWriterBound(database) ? undefined : options.bootstrapToken })
    const workerEntry = options.workerEntry ?? defaultWebCatalogWorkerEntry()
    if (!fs.existsSync(workerEntry)) {
      throw new Error(`缺少 catalog 查询 worker: ${workerEntry}`)
    }
    worker = new WebCatalogWorkerClient(workerEntry, database.name)
    // Exercise the real reader before declaring a pending update ready.
    if (updatePending) await worker.readWebCollections()
    const catalog = gateCatalogUntilBound(
      constrainMediaToMounts(createWorkerWebCatalog(database, worker), mountRoots),
      () => isWriterBound(database)
    )
    http = new WebServer({
      username: config.web.username,
      passwordHash: config.web.passwordHash,
      staticRoot: config.staticRoot,
      catalog,
      sessions,
      jellyfin: players ? {
        database: () => database,
        namespace: () => readCatalogIdentity(database)!.catalogId,
        canRead: () => {
          const identity = readCatalogIdentity(database)
          return Boolean(identity && identity.writerEpoch > 0 && !identity.frozen)
        },
        read: (query, signal) => worker!.readJellyfin(query, signal),
        sessions: players
      } : undefined,
      listenHost: config.listenHost,
      accessHosts: config.accessHosts,
      gateway: process.env.JAVDEX_GATEWAY_TOKEN && process.env.JAVDEX_PUBLIC_URL ? { token: process.env.JAVDEX_GATEWAY_TOKEN, origin: new URL(process.env.JAVDEX_PUBLIC_URL).origin } : undefined,
      surface: 'browser',
      maintenance: () => updatePending,
      probes: {
        live: () => ({ status: 'live' }),
        ready: () =>
          ready && !stopping ? { ready: true } : { ready: false, reason: stopping ? 'stopping' : 'starting' }
      },
      manage: {
        appVersion: SERVER_APP_VERSION,
        dispatch: (context) => dispatchManageOperation(context, database),
        putUpload: (context) => putManageUpload(context, database),
        transferBackup: (context) => transferBackup(context, database),
        getAsset: (context) => getManageAsset(context, database)
      },
      play: {
        inspect: (input) => inspectServerPlayStream(input, database)
      }
    })
    setBackupRestoredHandler(revokeRestoredAccess)
    http.setBrowserEnabled(loadBrowserEnabled(config.dataDir))
    setPlayGrantListener({
      onRevoke(grantIds) {
        closePlayStreams(grantIds)
      }
    })
    const cleanupPlayback = (): void => {
      if (!stopping && !updatePending) pruneExpiredPlayGrants(new Date(), database)
    }
    cleanupPlayback()
    playbackCleanupTimer = setInterval(() => {
      try { cleanupPlayback() }
      catch { console.warn('[playback] expired grant cleanup failed') }
    }, 60_000)
    playbackCleanupTimer.unref()
    networkTimer = setInterval(() => {
      if (ready && !stopping && !updatePending) {
        void recoverNetworkRoots(() => stopping || !ready || updatePending).catch(() => console.warn('[media] network root recovery deferred'))
      }
    }, 30_000)
    networkTimer.unref()
    const port = await http.start(config.port, config.listenHost)
    setManageBrowserSurface(createBrowserSurface(http, config, port))
    if (!updatePending) automaticScanScheduler.start()
    else {
      activationTimer = setInterval(() => {
        if (stopping) return
        try {
          if (readUpdateGuard(config.dataDir, options.updateJobId) !== 'active') return
          recover()
          automaticScanScheduler.start()
          updatePending = false
          clearInterval(activationTimer)
        } catch {
          // Stay unavailable. The updater has committed and must not discard later writes.
          ready = false
          clearInterval(activationTimer)
        }
      }, 500)
      activationTimer.unref()
    }
    ready = true
    return {
      port,
      dataDir: config.dataDir,
      async stop(_signal?: NodeJS.Signals): Promise<void> {
        stopping = true
        clearInterval(activationTimer)
        clearInterval(networkTimer)
        releaseNetworkPreviews()
        releaseMountObservers()
        clearInterval(playbackCleanupTimer)
        ready = false
        automaticScanScheduler.stop()
        try {
          await scanCoordinator.stopAndDrain()
        } catch {
          // Drain before closing the catalog; keep stopping even if cancel races.
        }
        try {
          await http?.stop()
        } finally {
          setPlayGrantListener(null)
          setManageBrowserSurface(null)
          setBackupRestoredHandler(undefined)
          await worker?.dispose()
          stopCoverImports?.()
          closeDatabase()
          lock.release()
        }
      }
    }
  } catch (error) {
    return await fail(error)
  }
}
