import { desktopAgentDraftRepo } from './services/agentMetadata/desktopDraftStore'
import { destroyAppTray, hasAppTray, initializeAppTray, setCloseToTrayEnabled } from './appTray'
import { webAccess } from './web/webAccess'
import { app, BrowserWindow, powerMonitor, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { APP_DISPLAY_NAME } from '@shared/appIdentity'
import { IPC } from '@shared/ipc-channels'
import { applyAppIcons, resolveWindowIcon } from './appIcon'
import { startupGraphics } from './bootstrap/startupGraphics'
import { bindMainWindowPresentation } from './bootstrap/mainWindowPresentation'
import { getDb } from '@library/db/database'
import { configureDesktopLibraryRuntime } from './libraryRuntime'
import { catalogReadService } from './services/catalogReadService'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { registerIpcHandlers } from './ipc'
import { appEventAdapter } from './ipc/appContractAdapter'
import { createMetadataTranslationTasks } from './services/metadataTranslationTasks'
import { scrapeBrowser } from './scrapers/scrapeBrowser'
import { migrateUserPluginsAwayFromBuiltInNames } from './scrapers/scraperPluginService'
import { serveMediaAssetRequest, createRemoteAssetReader } from './services/mediaProtocol'
import { checkForLatestRelease, shouldRunAutomaticCheck } from './services/appReleaseService'
import { cleanupOrphanedActressScrapeStaging } from './services/actressIdentityConflictWorkflow'
import { cleanupOrphanedVideoScrapeStaging } from './services/videoPendingScrapeService'
import { automaticScanScheduler } from './services/automaticScanScheduler'
import { scanCoordinator } from './scanner/scanCoordinator'
import { recoverPendingLocalFileDeletions } from './services/pendingLocalFileDeletionService'
import { isSameRendererLocation } from './ipc/ipcSecurity'
import { pluginDeveloper } from './services/pluginDevAgent/pluginDeveloper'
import { initializeAgentPlatform } from './agent-platform/composition'
import { agentExecution } from './agent-platform/agentExecution'
import { modelManagement } from './agent-platform/modelManagement'
import { libraryCurator } from './services/libraryCuratorAgent/libraryCurator'
import { agentMetadataCollection } from './services/agentMetadata/agentMetadataCollection'
import { resolveMainWindowAssetPaths } from './mainWindowPaths'
import { bootstrapLegacyMediaLibrary } from './services/legacyMediaLibraryBootstrap'
import { getSettings, updateSettings } from './settings/settingsStore'
import { nfoExportTaskController } from './nfo/export/nfoExportTaskController'
import { bindNfoExportWindowGuard } from './nfo/export/nfoExportWindowGuard'
import { createDesktopRuntime, type DesktopRuntime } from './bootstrap/createDesktopRuntime'
import { bindMainWindow } from './desktop/mainWindowBindings'
import { bindWindowNavigation } from './desktop/windowNavigation'
import { actressQueryService } from './services/actressQueryService'
import { mediaLibraryService } from './services/mediaLibraryService'
import { videoMaintenanceService } from './services/videoMaintenanceService'
import { videoLifecycleService } from './services/videoLifecycleService'
import { videoQueryService } from './services/videoQueryService'
import { disposeBuiltinPlayback, stopBuiltinPlayback } from './player/desktopPlayback'
import { prepareLinuxPlaybackDevice } from './player/linuxPlaybackDevice'
import { captureInitialLocalModelMode, closeLocalModels } from './services/localModels/desktopLocalModels'

let mainWindow: BrowserWindow | null = null
let shutdownInProgress = false
let shutdownReady = false
let desktopRuntime: DesktopRuntime | null = null
let stopMetadataTranslation: (() => void) | undefined
let startupTask: Promise<void> | undefined
let bootstrapStarted = false

// Register the custom asset scheme as privileged BEFORE app is ready so the
// renderer can load downloaded covers/avatars via media://covers/xxx.jpg
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  }
])

function focusMainWindow(): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
startupGraphics.claimPrimary(gotSingleInstanceLock)
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    focusMainWindow()
  })
}

function resolveRendererEntryUrl(): string {
  const { renderer } = resolveMainWindowAssetPaths(app.getAppPath())
  return (
    process.env['ELECTRON_RENDERER_URL'] ??
    pathToFileURL(renderer).toString()
  )
}

function createWindow(rendererEntryUrl = resolveRendererEntryUrl()): void {
  const icon = resolveWindowIcon()
  const assets = resolveMainWindowAssetPaths(app.getAppPath())
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#101014',
    show: false,
    autoHideMenuBar: true,
    title: APP_DISPLAY_NAME,
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: assets.preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  bindMainWindowPresentation(mainWindow, startupGraphics, !app.isHardwareAccelerationEnabled())
  mainWindow.webContents.once('render-process-gone', () => {
    // A renderer failure alone is not evidence of a GPU startup failure.
    if (startupGraphics.isStarting()) startupGraphics.startupFailed(new Error('Main renderer exited before first display'))
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isSameRendererLocation(url, rendererEntryUrl)) event.preventDefault()
  })
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  bindNfoExportWindowGuard(mainWindow, nfoExportTaskController, () => shutdownInProgress)
  bindMainWindow(mainWindow)
  bindWindowNavigation(mainWindow, process.platform, () => !nfoExportTaskController.isForegroundBlocking)
  const window = mainWindow
  window.on('close', (event) => {
    if (event.defaultPrevented || shutdownInProgress || !getSettings().closeToTray || !hasAppTray()) return
    event.preventDefault()
    window.hide()
  })

  // electron-vite injects this env var in dev for HMR.
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void mainWindow.loadURL(devUrl).catch(error => startupGraphics.startupFailed(error))
  } else {
    void mainWindow.loadFile(assets.renderer).catch(error => startupGraphics.startupFailed(error))
  }

  mainWindow.on('closed', () => {
    // macOS keeps the application resident, but the scraper helper must not outlive its main window.
    void scrapeBrowser.closeSession().catch((error) => {
      console.error(`[scraper-helper] 主窗口关闭时清理失败：${(error as Error).message}`)
    })
    mainWindow = null
  })
}

/** Serve catalog images through the media:// scheme. Remote mode proxies with manage credentials. */
function registerAssetProtocol(): void {
  protocol.handle('media', (request) => {
    const runtime = desktopRuntime
    if (!runtime || runtime.mode !== 'remote') {
      return serveMediaAssetRequest(request, mediaAssetStore)
    }
    return serveMediaAssetRequest(request, createRemoteAssetReader(runtime.backend))
  })
}

if (gotSingleInstanceLock && startupGraphics.canContinue()) {
  startupTask = app.whenReady().then(async () => {
    if (!startupGraphics.canContinue()) return
    bootstrapStarted = true
    await prepareLinuxPlaybackDevice()
    if (!startupGraphics.canContinue()) return
    captureInitialLocalModelMode()
    applyAppIcons()
    configureDesktopLibraryRuntime()
    const runtime = await createDesktopRuntime(app.getPath('userData'), app.getVersion(), {
      local: {
        onRestored: () => { stopBuiltinPlayback(); webAccess.revokeForRestore() },
        queries: videoQueryService,
        videos: videoMaintenanceService,
        lifecycle: videoLifecycleService,
        actresses: actressQueryService,
        libraries: mediaLibraryService,
        reads: {
          homeLoad: (input) => catalogReadService.readHome(input),
          homeSearch: (input) => catalogReadService.searchHome(input),
          tagFilterOptions: (query) => catalogReadService.read(query),
          imagePage: (entity, query) => catalogReadService.readImageCandidates(entity, query ?? {})
        }
      }
    })
    desktopRuntime = runtime
    if (!startupGraphics.canContinue()) return
    if (runtime.mode === 'local') {
      const libraryBootstrap = bootstrapLegacyMediaLibrary({
        database: getDb(),
        readSettings: getSettings,
        updateSettings
      })
      if (libraryBootstrap.settingsCleanup.status === 'failed') {
        console.error(
          `[media-library-bootstrap] 旧设置清理失败，将在下次启动重试：${libraryBootstrap.settingsCleanup.error}`
        )
      }
      if ((runtime.scanRecovery?.recoveredRunCount ?? 0) > 0) {
        console.warn(
          `[media-library-scan-recovery] 已收敛 ${runtime.scanRecovery?.recoveredRunCount} 个异常中断的扫描任务。`
        )
      }
    }
    try {
      modelManagement.read()
    } catch (error) {
      // Model configuration fails closed without preventing non-AI library features from starting.
      console.error(`[model-management] ${(error as Error).message}`)
    }
    initializeAgentPlatform()
    agentMetadataCollection.bindCatalog(runtime.backend)
    libraryCurator.bindCatalog(runtime.backend)
    const recoveryFailures = [
      ...await pluginDeveloper.restoreRecoverableRuns(),
      ...await libraryCurator.restoreRecoverableRuns(),
      ...await agentMetadataCollection.restoreRecoverableRuns()
    ]
    if (!startupGraphics.canContinue()) return
    for (const failure of recoveryFailures) {
      console.error(`[agent-recovery:${failure.runId}] ${failure.error}`)
    }
    if (runtime.mode === 'local') {
      recoverPendingLocalFileDeletions()
      mediaAssetStore.ensureReady()
      cleanupOrphanedActressScrapeStaging(undefined, desktopAgentDraftRepo)
      cleanupOrphanedVideoScrapeStaging(undefined, desktopAgentDraftRepo)
    }
    migrateUserPluginsAwayFromBuiltInNames()
    registerAssetProtocol()
    const rendererEntryUrl = resolveRendererEntryUrl()
    createWindow(rendererEntryUrl)
    initializeAppTray(() => {
      if (!mainWindow || mainWindow.isDestroyed()) createWindow(rendererEntryUrl)
      else focusMainWindow()
    })
    try {
      setCloseToTrayEnabled(getSettings().closeToTray)
    } catch (error) {
      // Leave normal close behavior available when the platform cannot create a tray.
      console.error(`[tray] ${(error as Error).message}`)
    }
    const translation = createMetadataTranslationTasks(runtime.workStore.database(), runtime.backend, () => {
      appEventAdapter.send(mainWindow?.webContents, IPC.METADATA_TRANSLATION_APPLIED, null)
    })
    stopMetadataTranslation = translation.close
    registerIpcHandlers(
      () => mainWindow,
      (url) => isSameRendererLocation(url, rendererEntryUrl),
      {
        backend: runtime.backend,
        settings: runtime.settings,
        workStore: runtime.workStore,
        translation,
        videoDesktop:
          runtime.mode === 'local'
            ? { checkLinkResource: (url) => videoMaintenanceService.checkLinkResource(url) }
            : undefined,
        actressDesktop:
          runtime.mode === 'local'
            ? {
                listAvatarCropTargets: () => actressQueryService.listAvatarCropTargets(),
                countAvatarCropTargets: () => actressQueryService.countAvatarCropTargets(),
                listFaceScanManifest: () => actressQueryService.listFaceScanManifest(),
                getTestTarget: (id) => actressQueryService.getTestTarget(id)
              }
            : undefined,
        mediaLibraryDesktop:
          runtime.mode === 'local'
            ? {
                previewRootMigration: (input) => mediaLibraryService.previewRootMigration(input),
                migrateRoot: (input) => mediaLibraryService.migrateRoot(input)
              }
            : undefined
      }
    )
    if (runtime.mode === 'local') {
      await webAccess.initialize()
      if (!startupGraphics.canContinue()) return
      automaticScanScheduler.start()
      powerMonitor.on('resume', handleSystemResume)
    }
    setTimeout(() => {
      if (shouldRunAutomaticCheck()) void checkForLatestRelease()
    }, 15_000)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
      else focusMainWindow()
    })
  }).catch(error => startupGraphics.startupFailed(error))

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('before-quit', (event) => {
    if (shutdownReady) return
    event.preventDefault()
    if (shutdownInProgress) return
    shutdownInProgress = true
    // A graphics restart can arrive while the database/runtime is opening.
    // Let that operation settle before disposing its resources or relaunching.
    void Promise.resolve(bootstrapStarted ? startupTask : undefined).then(() => {
      stopMetadataTranslation?.()
      const playbackDisposal = disposeBuiltinPlayback()
      if (desktopRuntime?.mode === 'local') {
        automaticScanScheduler.stop()
        powerMonitor.off('resume', handleSystemResume)
      }
      let readerTerminationFailed = false
      return Promise.allSettled([
        playbackDisposal,
        closeLocalModels(),
        scanCoordinator.stopAndDrain(),
        catalogReadService.dispose().catch((error: unknown) => {
          readerTerminationFailed = true
          console.error('[catalog-reader] Failed to confirm termination', error)
        }),
        webAccess.stop(),
        pluginDeveloper.dispose(),
        libraryCurator.dispose(),
        agentMetadataCollection.dispose(),
        nfoExportTaskController.dispose()
      ])
        .then(() => Promise.allSettled([
          agentExecution.dispose(),
          scrapeBrowser.dispose(),
          desktopRuntime?.dispose() ?? Promise.resolve()
        ]))
        .finally(() => {
          destroyAppTray()
          if (readerTerminationFailed) {
            // Do not report a clean database shutdown while a native reader may
            // still be alive. Other product cleanup has settled before process exit.
            app.exit(1)
            return
          }
          shutdownReady = true
          app.quit()
        })
    }).catch(() => app.exit(1))
  })
}

function handleSystemResume(): void {
  automaticScanScheduler.handleResume()
}
