import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, it } from 'node:test'
import { closeDatabase, getDb, initDatabaseAtPath } from '@library/db/database'
import { createMediaLibrary, getMediaLibraryDetail } from '@library/db/mediaLibraryRepo'
import { ensureCatalogIdentity } from './catalogIdentity'
import { enqueueLibraryScan, requestLibraryScanCancel, resetCatalogScanRuntime, startLibraryScan } from './catalogScanRuntime'
import { hasOpenCatalogMaintenance, listCatalogTasks, readCatalogTask } from './catalogTasks'

let directory: string
let libraryId: number

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-scan-tasks-'))
  initDatabaseAtPath(':memory:')
  ensureCatalogIdentity()
  resetCatalogScanRuntime()
  libraryId = createMediaLibrary({ name: 'Scan tasks', roots: [{ path: directory }] }).id
  getDb().prepare('UPDATE media_library_configs SET auto_import_local_nfo=0 WHERE library_id=?').run(libraryId)
})

afterEach(() => {
  closeDatabase()
  fs.rmSync(directory, { recursive: true, force: true })
})

it('gives automatic scans the same task identity and terminal snapshot as their scan run', async () => {
  const { taskId } = enqueueLibraryScan({ libraryId, trigger: 'interval' })
  assert.deepEqual(listCatalogTasks({ kind: 'scan', activeOnly: true }).map(task => task.taskId), [taskId])
  assert.equal(getMediaLibraryDetail(libraryId)?.completedScanRevision, 0)
  await startLibraryScan(taskId)
  const task = readCatalogTask(taskId)
  assert.equal(task?.scanTrigger, 'interval')
  assert.equal(task?.state, 'succeeded')
  assert.equal(task?.scanResult?.runId, taskId)
  assert.equal(task?.scanResult?.removed, 0)
  assert.deepEqual(getDb().prepare('SELECT status, trigger FROM library_scan_runs WHERE id=?').get(taskId),
    { status: 'completed', trigger: 'automatic' })
  assert.deepEqual(listCatalogTasks({ kind: 'scan', activeOnly: true }), [])
  assert.ok((getMediaLibraryDetail(libraryId)?.completedScanRevision ?? 0) > 0)
})

it('rolls terminal publication back if the task write fails and releases maintenance admission', async () => {
  const db = getDb()
  db.exec(`CREATE TEMP TRIGGER fail_terminal_scan BEFORE UPDATE OF state ON catalog_tasks
    WHEN NEW.state='succeeded' BEGIN SELECT RAISE(ABORT,'synthetic task write failure'); END`)
  const { taskId } = enqueueLibraryScan({ libraryId, operationId: randomUUID() })
  await startLibraryScan(taskId)
  assert.equal(readCatalogTask(taskId)?.state, 'failed')
  assert.deepEqual(db.prepare('SELECT status, summary_json FROM library_scan_runs WHERE id=?').get(taskId),
    { status: 'failed', summary_json: null })
  assert.equal(hasOpenCatalogMaintenance(), false)
  db.exec('DROP TRIGGER fail_terminal_scan')
  const retry = enqueueLibraryScan({ libraryId })
  await startLibraryScan(retry.taskId)
  assert.equal(readCatalogTask(retry.taskId)?.state, 'succeeded')
})

it('settles preflight failures and queued cancellation by task ID without a scan notification', async () => {
  const library = createMediaLibrary({ name: 'No roots' })
  const { taskId } = enqueueLibraryScan({ libraryId: library.id })
  await startLibraryScan(taskId)
  assert.equal(readCatalogTask(taskId)?.state, 'failed')
  assert.match(readCatalogTask(taskId)?.label ?? '', /尚未配置/)
  const next = enqueueLibraryScan({ libraryId })
  assert.equal(requestLibraryScanCancel({ libraryId, taskId: next.taskId }).state, 'cancelled')
  await startLibraryScan(next.taskId)
  assert.equal(getDb().prepare('SELECT 1 FROM library_scan_runs WHERE id=?').get(next.taskId), undefined)
})
