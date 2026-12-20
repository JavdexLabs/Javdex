import { randomUUID } from 'node:crypto'
import type { CatalogTaskSnapshot } from '@shared/protocol/tasks'
import { structuredError } from '@shared/protocol/errors'
import { readCatalogIdentity } from '@library/catalog/catalogIdentity'
import {
  catalogTaskRunId,
  completeCatalogScanTask,
  hasOpenCatalogMaintenance,
  listCatalogTasks,
  putCatalogTask,
  readCatalogTask
} from '@library/catalog/catalogTasks'
import { maintenanceTaskGate } from '@library/scan/maintenanceTaskGate'
import { scanCoordinator } from '@library/scan/scanCoordinator'
import type { LibraryScanTrigger } from '@shared/libraryTypes'
import { sanitizeLibraryScanError } from '@shared/libraryScanSummary'

function identityCatalogId(): string {
  const identity = readCatalogIdentity()
  if (!identity) throw structuredError('AUTH_REQUIRED', '资料库身份尚未初始化')
  return identity.catalogId
}

export function resetCatalogScanRuntime(): void {
  scanCoordinator.resetAfterStop()
}

export function enqueueLibraryScan(input: {
  libraryId: number
  operationId?: string
  trigger?: LibraryScanTrigger
}): { taskId: string } {
  if (maintenanceTaskGate.active || hasOpenCatalogMaintenance()) {
    throw structuredError('MAINTENANCE_BUSY', '已有扫描或资源维护任务正在运行')
  }
  const taskId = randomUUID()
  putCatalogTask({
    owner: 'catalog',
    taskId,
    operationId: input.operationId,
    catalogId: identityCatalogId(),
    libraryId: input.libraryId,
    kind: 'scan',
    scanTrigger: input.trigger ?? 'manual',
    state: 'queued',
    taskRevision: 1,
    progressSeq: 0,
    label: '扫描排队'
  })
  return { taskId }
}

export async function startLibraryScan(taskId: string, rootIds?: number[]): Promise<void> {
  try {
    const task = readCatalogTask(taskId)
    if (task?.kind !== 'scan' || task.libraryId == null || task.state !== 'queued') return
    await scanCoordinator.run({ libraryId: task.libraryId, rootIds, trigger: task.scanTrigger ?? 'manual', taskId })
  } catch (error) {
    try {
      completeCatalogScanTask(taskId, { state: 'failed', error: sanitizeLibraryScanError(error) })
    } catch (failure) {
      console.error('Failed to settle scan task:', sanitizeLibraryScanError(failure))
    }
  }
}

export function requestLibraryScanCancel(input: { libraryId: number; taskId?: string }): CatalogTaskSnapshot {
  const task = input.taskId
    ? readCatalogTask(input.taskId)
    : listCatalogTasks({ libraryId: input.libraryId, kind: 'scan', activeOnly: true, limit: 1 })[0]
  if (!task || task.kind !== 'scan') {
    throw structuredError('INVALID_INPUT', '扫描任务不存在')
  }
  if (task.libraryId !== input.libraryId) {
    throw structuredError('INVALID_INPUT', '扫描任务不属于该媒体库')
  }
  if (task.state === 'succeeded' || task.state === 'failed' || task.state === 'cancelled') {
    return task
  }
  if (task.state === 'cancelRequested') return task
  const runId = catalogTaskRunId(task.taskId)
  const next = putCatalogTask({ ...task, taskRevision: task.taskRevision + 1,
    state: runId ? 'cancelRequested' : 'cancelled', label: runId ? '已请求取消扫描' : '扫描已取消' })
  if (runId) scanCoordinator.cancel(runId)
  return next
}
