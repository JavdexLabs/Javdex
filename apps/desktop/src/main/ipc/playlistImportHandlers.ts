import type { WebContents } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type { PlaylistImportModule } from '@shared/playlistImportTypes'
import { getDb } from '@library/db/database'
import { createPlaylistImportModule } from '../services/playlistImport/playlistImportModule'
import { appCommandAdapter, appEventAdapter } from './appContractAdapter'
import type { CatalogBackend } from '../application/catalogBackend'
import type { DesktopWorkStoreHandle } from '../desktop/workStore'
import type { IpcContext } from './shared'
import { registerMainWindowBinder } from '../desktop/mainWindowBindings'

const TERMINAL_PHASES = new Set(['completed', 'failed', 'cancelled'])

export async function cancelForegroundPlaylistImport(
  module: Pick<PlaylistImportModule, 'snapshot' | 'control'>
): Promise<void> {
  const snapshot = module.snapshot()
  if (!snapshot || TERMINAL_PHASES.has(snapshot.phase)) return
  await module.control(snapshot.runId, {
    kind: 'cancel',
    idempotencyKey: `renderer-disconnected:${snapshot.runId}:${snapshot.revision}`
  })
}

export function bindPlaylistImportRendererLifecycle(
  webContents: WebContents | undefined,
  boundOwners: WeakSet<WebContents>,
  rendererDisconnected: () => void
): void {
  if (!webContents || boundOwners.has(webContents)) return
  boundOwners.add(webContents)
  webContents.on('render-process-gone', rendererDisconnected)
  webContents.on('destroyed', rendererDisconnected)
  webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) rendererDisconnected()
  })
}

export function createPlaylistImportLifecycle(
  modulePromise: Promise<Pick<PlaylistImportModule, 'snapshot' | 'control'>>
) {
  let stopped = false
  let disconnectCancellation = Promise.resolve()
  const rendererDisconnected = (): void => {
    if (stopped) return
    disconnectCancellation = disconnectCancellation
      .then(() => modulePromise)
      .then(cancelForegroundPlaylistImport)
      .catch((error) => {
        console.error('Failed to cancel foreground playlist import:', error)
      })
  }
  return {
    rendererDisconnected,
    stop() {
      // Electron may destroy the window after the catalog and work store have closed.
      rendererDisconnected()
      stopped = true
      return disconnectCancellation
    }
  }
}

export function registerPlaylistImportHandlers(
  ctx: IpcContext,
  options: { backend: CatalogBackend; workStore: DesktopWorkStoreHandle }
): () => Promise<void> {
  const modulePromise = createPlaylistImportModule({
    catalog: options.backend,
    database:
      options.backend.mode === 'remote' ? () => options.workStore.database() : getDb
  })
  const boundOwners = new WeakSet<WebContents>()
  const { rendererDisconnected, stop } = createPlaylistImportLifecycle(modulePromise)
  const bindCurrentRenderer = (): void => bindPlaylistImportRendererLifecycle(
    ctx.getWindow()?.webContents,
    boundOwners,
    rendererDisconnected
  )
  bindCurrentRenderer()
  registerMainWindowBinder(() => bindCurrentRenderer())
  void modulePromise.then((module) => {
    module.subscribe((event) => {
      appEventAdapter.send(
        ctx.getWindow()?.webContents,
        IPC.PLAYLIST_IMPORT_SNAPSHOT_CHANGED,
        event
      )
    })
  }).catch((error) => {
    console.error('Failed to initialize PlaylistImportModule:', error)
  })

  appCommandAdapter.register(IPC.PLAYLIST_IMPORT_START, async (input) => {
    // macOS can recreate the main window without registering IPC handlers again.
    bindCurrentRenderer()
    return (await modulePromise).start(input)
  })
  appCommandAdapter.register(IPC.PLAYLIST_IMPORT_SNAPSHOT, async (runId) =>
    (await modulePromise).snapshot(runId)
  )
  appCommandAdapter.register(IPC.PLAYLIST_IMPORT_CONTROL, async (runId, command) =>
    (await modulePromise).control(runId, command)
  )
  return stop
}
