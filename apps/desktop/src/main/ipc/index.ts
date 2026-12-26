import { registerBackupHandlers } from './backupHandlers'
import { BrowserWindow } from 'electron'
import { registerAssetHandlers } from './assetHandlers'
import { registerActressHandlers, type ActressHandlerDesktopQueries } from './actressHandlers'
import { registerFacetHandlers } from './facetHandlers'
import { registerPlayerHandlers } from './playerHandlers'
import { registerBuiltinPlayback } from '../player/desktopPlayback'
import { registerPluginDevHandlers } from './pluginDevHandlers'
import { registerPlaylistHandlers } from './playlistHandlers'
import { registerRecentPlaybackHandlers } from './recentPlaybackHandlers'
import { registerScanHandlers } from './scanHandlers'
import { registerScrapeHandlers } from './scrapeHandlers'
import { registerSettingsHandlers } from './settingsHandlers'
import { registerDesktopSessionHandlers } from './desktopSessionHandlers'
import { registerVideoHandlers, type VideoHandlerDesktopPorts } from './videoHandlers'
import { registerUpdateHandlers } from './updateHandlers'
import { createServerUpdateService } from '../desktop/serverUpdateService'
import { appCommandAdapter, appEventAdapter } from './appContractAdapter'
import { IPC } from '@shared/ipc-channels'
import type { IpcContext } from './shared'
import { configureIpcSecurity } from './ipcSecurity'
import { registerLibraryCuratorHandlers } from './libraryCuratorHandlers'
import { registerAgentMetadataHandlers } from './agentMetadataHandlers'
import {
  registerMediaLibraryHandlers,
  type MediaLibraryHandlerDesktopPorts
} from './mediaLibraryHandlers'
import { registerPlaylistImportHandlers } from './playlistImportHandlers'
import { registerNfoExportHandlers } from './nfoExportHandlers'
import type { CatalogBackend } from '../application/catalogBackend'
import type { DesktopSettingsStore } from '../application/desktopPorts'
import type { DesktopWorkStoreHandle } from '../desktop/workStore'
import { bindMainWindow } from '../desktop/mainWindowBindings'
import type { createMetadataTranslationTasks } from '../services/metadataTranslationTasks'

export interface RegisterIpcHandlersOptions {
  backend: CatalogBackend
  isDesktopLocked: () => boolean
  settings: DesktopSettingsStore
  workStore: DesktopWorkStoreHandle
  translation: ReturnType<typeof createMetadataTranslationTasks>
  videoDesktop?: VideoHandlerDesktopPorts
  actressDesktop?: ActressHandlerDesktopQueries
  mediaLibraryDesktop?: MediaLibraryHandlerDesktopPorts
}

export function registerIpcHandlers(
  getWindow: () => BrowserWindow | null,
  isTrustedUrl: (url: string) => boolean,
  options: RegisterIpcHandlersOptions
): { stopPlaylistImport: () => Promise<void> } {
  const ctx: IpcContext = { getWindow }
  configureIpcSecurity({ getWindow: () => options.isDesktopLocked() ? null : getWindow(), isTrustedUrl })

  registerDesktopSessionHandlers(ctx, { backend: options.backend, settings: options.settings })
  registerBackupHandlers(ctx, options.backend)
  registerSettingsHandlers(ctx, options.backend, options.settings)
  const { translation } = options
  appCommandAdapter.register(IPC.METADATA_TRANSLATION_MODEL, translation.modelView)
  appCommandAdapter.register(IPC.METADATA_TRANSLATION_START, translation.start)
  appCommandAdapter.register(IPC.METADATA_TRANSLATION_LIST, translation.list)
  appCommandAdapter.register(IPC.METADATA_TRANSLATION_PAGE, translation.page)
  appCommandAdapter.register(IPC.METADATA_TRANSLATION_BULK_TARGETS, translation.bulkTargets)
  appCommandAdapter.register(IPC.METADATA_TRANSLATION_SELECTION, translation.selection)
  appCommandAdapter.register(IPC.METADATA_TRANSLATION_COMMAND, translation.command)
  registerNfoExportHandlers(ctx, options.backend)
  registerMediaLibraryHandlers(options.backend, options.mediaLibraryDesktop)
  registerUpdateHandlers(ctx)
  appCommandAdapter.register(IPC.SERVER_UPDATE_CONTROL, createServerUpdateService(options.backend, ctx, options.settings))
  registerAssetHandlers()
  registerScanHandlers(ctx, options.backend)
  registerVideoHandlers(options.backend, options.videoDesktop)
  registerPlaylistHandlers(options.backend)
  registerActressHandlers(options.backend, options.actressDesktop)
  registerFacetHandlers(options.backend)
  registerScrapeHandlers(ctx, options.backend, translation.scrape)
  registerPluginDevHandlers(ctx)
  registerLibraryCuratorHandlers(options.backend)
  registerAgentMetadataHandlers(ctx, options.backend)
  const stopPlaylistImport = registerPlaylistImportHandlers(ctx, {
    backend: options.backend,
    workStore: options.workStore
  })
  const recentStarted = registerRecentPlaybackHandlers(ctx, options.backend)
  const watchLaterRemoved = (playlistId: number, videoId: number): void => {
    appEventAdapter.send(getWindow()?.webContents, IPC.WATCH_LATER_REMOVED, { playlistId, videoId })
  }
  const openBuiltin = registerBuiltinPlayback(options.backend, getWindow, options.settings, recentStarted, watchLaterRemoved)
  registerPlayerHandlers(options.backend, options.settings, openBuiltin, recentStarted, watchLaterRemoved)
  bindMainWindow(getWindow())
  return { stopPlaylistImport }
}
