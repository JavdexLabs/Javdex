import type { LibraryScanEvent, ScanCompletionResult } from '@shared/libraryTypes'
import type { CatalogTaskSnapshot } from '@shared/protocol/tasks'
import type { CatalogBackend } from '../application/catalogBackend'
import {
  isTerminalCatalogTaskState,
  waitForCatalogTask
} from '../application/catalogTaskProgress'
import { ipcMutation } from '../application/mutationContext'

const remoteScanWaits = new Map<string, AbortController>()
type ScanSettlement = Extract<LibraryScanEvent, { phase: 'completed' | 'failed' }>

export function abortRemoteCatalogScanWait(taskId: string): boolean {
  const abort = remoteScanWaits.get(taskId)
  if (!abort) return false
  abort.abort()
  return true
}

export async function requestCatalogScanCancel(
  backend: CatalogBackend,
  taskId: string
): Promise<boolean> {
  const task = await backend.tasks.cancel({ taskId }, ipcMutation())
  return task.state === 'cancelRequested' || task.state === 'cancelled'
}

function completionFromTask(libraryId: number, task: CatalogTaskSnapshot): ScanCompletionResult {
  if (task.scanResult) return task.scanResult
  return {
    libraryId,
    runId: task.taskId,
    scannedFiles: task.counts?.scanned ?? 0,
    imported: task.counts?.imported ?? 0,
    skipped: 0,
    skippedShort: 0,
    failed: task.counts?.failed ?? 0,
    pendingGroups: task.counts?.pending ?? 0,
    pendingResources: 0,
    relocated: 0,
    refreshed: 0,
    removed: 0,
    promoted: 0,
    deletedVideos: 0,
    offlineFolders: [],
    strmFailures: [],
    omittedStrmFailures: 0,
    unrecognizedCount: 0,
    ...(task.state === 'cancelled' ? { cancelled: true } : {})
  }
}

export async function scanRunMutation(backend: CatalogBackend, libraryId: number) {
  const library = (await backend.libraries.get({ libraryId })) as {
    revision: number
    config: { revision: number }
  }
  return ipcMutation(undefined, {
    L: { generation: backend.generation, revision: library.revision },
    C: { generation: backend.generation, revision: library.config.revision },
    G: { generation: backend.generation, revision: 1 }
  })
}

async function waitForScan(
  backend: CatalogBackend,
  libraryId: number,
  taskId: string,
  onProgress?: (task: CatalogTaskSnapshot) => void,
  onSettled?: (event: ScanSettlement) => void,
  signal?: AbortSignal
): Promise<ScanCompletionResult> {
  const task = await waitForCatalogTask({
    backend,
    taskId,
    timeoutMs: null,
    ...(backend.mode === 'local' ? { intervalMs: 250 } : {}),
    signal,
    onApplied: (snapshot) => {
      if (!isTerminalCatalogTaskState(snapshot.state)) onProgress?.(snapshot)
    }
  })
  const identity: Pick<ScanSettlement, 'libraryId' | 'runId' | 'trigger'> = {
    libraryId, runId: taskId, trigger: task.scanTrigger ?? 'manual'
  }
  if (task.state === 'failed' || task.state === 'needsInspection') {
    const error = task.label || '扫描失败'
    onSettled?.({ ...identity, phase: 'failed', error })
    throw new Error(error)
  }
  const result = completionFromTask(libraryId, task)
  onSettled?.({ ...identity, phase: 'completed', result })
  return result
}

export async function runCatalogScanThroughBackend(
  backend: CatalogBackend,
  libraryId: number,
  onProgress?: (task: CatalogTaskSnapshot) => void,
  onSettled?: (event: ScanSettlement) => void
): Promise<ScanCompletionResult> {
  const accepted = (await backend.libraries.runScan(
    { libraryId },
    await scanRunMutation(backend, libraryId)
  )) as { taskId: string }
  const abort = new AbortController()
  remoteScanWaits.set(accepted.taskId, abort)
  try {
    return await waitForScan(backend, libraryId, accepted.taskId, onProgress, onSettled, abort.signal)
  } finally {
    remoteScanWaits.delete(accepted.taskId)
  }
}
