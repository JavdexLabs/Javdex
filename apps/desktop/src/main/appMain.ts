import { desktopAgentDraftRepo } from './services/agentMetadata/desktopDraftStore'
import { destroyAppTray, hasAppTray, initializeAppTray, setCloseToTrayEnabled } from './appTray'
import { webAccess } from './web/webAccess'
import { app, BrowserWindow, powerMonitor, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { APP_DISPLAY_NAME } from '@shared/appIdentity'
import { IPC } from '@shared/ipc-channels'
import { applyDevelopmentDockIcon, resolveWindowIcon } from './appIcon'
import { startupGraphics } from './bootstrap/startupGraphics'
import { bindMainWindowPresentation } from './bootstrap/mainWindowPresentation'
import { StartupPassword } from './bootstrap/startupPassword'
import { createStartupUnlockWindow } from './bootstrap/startupUnlockWindow'
import { getDb } from '@library/db/database'
import { configureDesktopLibraryRuntime } from './libraryRuntime'
import { catalogReadService } from './services/catalogReadService'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { registerIpcHandlers } from './ipc'
import { appCommandAdapter, appEventAdapter } from './ipc/appContractAdapter'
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
import { windowChrome } from './desktop/windowChrome'
import { getSettings, readDesktopPalette, updateSettings } from './settings/settingsStore'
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
import { createRemotePersonalCoverQueue } from './application/remotePersonalCovers'
import { createPersonalCoverQueue } from '@library/catalog/personalCovers'
import { capturePersonalCover } from './player/personalCoverCapture'
import { builtinPlaybackBusy, disposeBuiltinPlayback, handlePlaybackWindowClose, stopBuiltinPlayback } from './player/desktopPlayback'
import { prepareLinuxPlaybackDevice } from './player/linuxPlaybackDevice'
import { captureInitialLocalModelMode, closeLocalModels } from './services/localModels/desktopLocalModels'

let mainWindow: BrowserWindow | null = null
const imagePreviewLayers = new WeakMap<BrowserWindow, string>()
let shutdownInProgress = false
let shutdownReady = false
let desktopRuntime: DesktopRuntime | null = null
let personalCovers: ReturnType<typeof createPersonalCoverQueue | typeof createRemotePersonalCoverQueue> | undefined
let stopMetadataTranslation: (() => void) | undefined
let ipcHandlers: ReturnType<typeof registerIpcHandlers> | undefined
let startupTask: Promise<void> | undefined
let bootstrapStarted = false
let desktopReady = false
let startupPassword: StartupPassword | undefined
let startupUnlock: ReturnType<typeof createStartupUnlockWindow> | undefined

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

function showAppWindow(): void {
  if (!startupPassword || shutdownInProgress || !startupGraphics.canContinue()) return
  if (startupPassword.isLocked || !desktopReady) {
    startupUnlock?.show()
    return
  }
  const win = mainWindow
  if (!win || win.isDestroyed()) {
    createWindow()
  } else {
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.show()
    win.focus()
  }
  startupUnlock?.dismiss()
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
startupGraphics.claimPrimary(gotSingleInstanceLock)
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', showAppWindow)
  app.on('activate', showAppWindow)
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
    ...windowChrome(readDesktopPalette()),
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
  const window = mainWindow
  let closing = false

  bindMainWindowPresentation(window, {
    canContinue: () => !closing && !shutdownInProgress && !startupPassword?.isLocked && startupGraphics.canContinue(),
    windowReady: startupGraphics.windowReady
  }, !app.isHardwareAccelerationEnabled())
  window.webContents.once('render-process-gone', (_event, details) => {
    // A renderer failure alone is not evidence of a GPU startup failure.
    if (details.reason !== 'clean-exit' && !closing && mainWindow === window && !window.isDestroyed() && startupGraphics.isStarting()) {
      startupGraphics.startupFailed(new Error('Main renderer exited before first display'))
    }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isSameRendererLocation(url, rendererEntryUrl)) event.preventDefault()
  })
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  bindNfoExportWindowGuard(mainWindow, nfoExportTaskController, () => shutdownInProgress)
  bindMainWindow(mainWindow)
  bindWindowNavigation(mainWindow, process.platform, () => !nfoExportTaskController.isForegroundBlocking)
  // Full document replacements and crashes bypass the preview's React cleanup.
  window.webContents.on('did-navigate', () => imagePreviewLayers.delete(window))
  window.webContents.on('render-process-gone', () => imagePreviewLayers.delete(window))
  window.on('show', () => {
    if (startupPassword?.isLocked) window.hide()
  })
  window.on('close', (event) => {
    if (event.defaultPrevented || shutdownInProgress) return
    const preview = imagePreviewLayers.get(window)
    if (preview) {
      event.preventDefault()
      appEventAdapter.send(window.webContents, IPC.DESKTOP_IMAGE_PREVIEW_CLOSE, preview)
      return
    }
    if (handlePlaybackWindowClose(event)) return
    if (!getSettings().closeToTray || !hasAppTray()) {
      closing = true
      return
    }
    event.preventDefault()
    startupPassword?.lock()
    if (startupPassword?.isLocked) {
      stopBuiltinPlayback()
      scrapeBrowser.setWindowPresentationAllowed(false)
    }
    window.hide()
  })
  window.webContents.on('will-prevent-unload', event => {
    if (!event.defaultPrevented) closing = false
  })

  // electron-vite injects this env var in dev for HMR.
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const loading = devUrl ? window.loadURL(devUrl) : window.loadFile(assets.renderer)
  void loading.catch(error => {
    // Closing a window during navigation aborts its load.
    if (!closing && mainWindow === window && !window.isDestroyed() && !shutdownInProgress) startupGraphics.startupFailed(error)
  })

  window.on('closed', () => {
    if (!shutdownInProgress) {
      startupPassword?.lock()
      if (startupPassword?.isLocked) scrapeBrowser.setWindowPresentationAllowed(false)
    }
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
    if (startupPassword?.isLocked) return new Response(null, { status: 403 })
    const runtime = desktopRuntime
    const reader = runtime?.mode === 'remote' ? createRemoteAssetReader(runtime.backend) : mediaAssetStore
    return serveMediaAssetRequest(request, reader, () =>
      !!startupPassword?.isLocked || getSettings().privacyModeEnabled || runtime !== desktopRuntime ||
      !!runtime && runtime.backend.session().state !== 'available')
  })
}

if (gotSingleInstanceLock && startupGraphics.canContinue()) {
  startupTask = app.whenReady().then(async () => {
    if (!startupGraphics.canContinue()) return
    applyDevelopmentDockIcon()
    const password = new StartupPassword(app.getPath('userData'))
    startupPassword = password
    let continueStartup: (() => void) | undefined
    startupUnlock = createStartupUnlockWindow(password, {
      canShow: () => !shutdownInProgress && startupGraphics.canContinue(),
      unlocked: () => {
        if (continueStartup) {
          const resume = continueStartup
          continueStartup = undefined
          resume()
        } else {
          showAppWindow()
          scrapeBrowser.setWindowPresentationAllowed(true)
        }
      },
      loadFailed: error => startupGraphics.startupFailed(error)
    })
    if (password.isLocked) {
      await new Promise<void>(resolve => {
        continueStartup = resolve
        showAppWindow()
      })
    }
    if (shutdownInProgress || !startupGraphics.canContinue()) return
    bootstrapStarted = true
    await prepareLinuxPlaybackDevice()
    if (!startupGraphics.canContinue()) return
    captureInitialLocalModelMode()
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
          videoNotes: (input) => catalogReadService.readVideoNotes(input),
          noteTags: (input) => catalogReadService.readNoteTags(input),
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
    initializeAppTray(showAppWindow)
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
    const coverHost = {
      busy: builtinPlaybackBusy,
      capture: capturePersonalCover,
      changed: (id: number) => appEventAdapter.send(mainWindow?.webContents, IPC.PERSONAL_COVERS_CHANGED, id)
    }
    personalCovers = runtime.mode === 'local'
      ? createPersonalCoverQueue(coverHost)
      : createRemotePersonalCoverQueue(runtime.backend, coverHost)
    ipcHandlers = registerIpcHandlers(
      () => mainWindow,
      (url) => isSameRendererLocation(url, rendererEntryUrl),
      {
        backend: runtime.backend,
        isDesktopLocked: () => password.isLocked,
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
                personalCovers: personalCovers?.command,
                previewRootRemount: mediaLibraryService.previewRootRemount,
                confirmRootRemount: mediaLibraryService.confirmRootRemount,
                previewRootMigration: (input) => mediaLibraryService.previewRootMigration(input),
                migrateRoot: (input) => mediaLibraryService.migrateRoot(input)
              }
            : { personalCovers: personalCovers.command }
      }
    )
    appCommandAdapter.register(IPC.SETTINGS_STARTUP_PASSWORD, command => password.settings(command))
    appCommandAdapter.register(IPC.DESKTOP_IMAGE_PREVIEW_ACTIVE, (layerId, active) => {
      if (!mainWindow) return
      if (active) imagePreviewLayers.set(mainWindow, layerId)
      else if (imagePreviewLayers.get(mainWindow) === layerId) imagePreviewLayers.delete(mainWindow)
    })
    desktopReady = true
    showAppWindow()
    if (runtime.mode === 'local') {
      await webAccess.initialize()
      if (!startupGraphics.canContinue()) return
      automaticScanScheduler.start()
      powerMonitor.on('resume', handleSystemResume)
    }
    setTimeout(() => {
      if (shouldRunAutomaticCheck()) void checkForLatestRelease()
    }, 15_000)
  }).catch(error => startupGraphics.startupFailed(error))

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('before-quit', (event) => {
    if (shutdownReady || !bootstrapStarted) {
      shutdownInProgress = true
      return
    }
    event.preventDefault()
    if (shutdownInProgress) return
    shutdownInProgress = true
    startupPassword?.lock()
    if (startupPassword?.isLocked) {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide()
      scrapeBrowser.setWindowPresentationAllowed(false)
    }
    // A graphics restart can arrive while the database/runtime is opening.
    // Let that operation settle before disposing its resources or relaunching.
    void Promise.resolve(startupTask).then(() => {
      stopMetadataTranslation?.()
      const playbackDisposal = disposeBuiltinPlayback()
      if (desktopRuntime?.mode === 'local') {
        automaticScanScheduler.stop()
        powerMonitor.off('resume', handleSystemResume)
      }
      let readerTerminationFailed = false
      return Promise.allSettled([
        playbackDisposal,
        ipcHandlers?.stopPlaylistImport(),
        closeLocalModels(),
        personalCovers?.stop(),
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
