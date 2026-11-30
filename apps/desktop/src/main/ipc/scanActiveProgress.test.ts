import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CatalogBackend } from '../application/catalogBackend'
import { readActiveScanProgress } from './scanHandlers'

for (const mode of ['local', 'remote'] as const) test(`${mode} active scans query only active scan tasks`, async () => {
  const queries: unknown[] = []
  const backend = { mode, tasks: { list: async (query: unknown) => {
    queries.push(query)
    return [
      { kind: 'scan', state: 'queued', libraryId: 1, taskId: 'queued' },
      { kind: 'scan', state: 'running', libraryId: 2, taskId: 'remote', counts: { scanned: 12 }, label: 'example.mp4' }
    ]
  } } } as unknown as CatalogBackend
  assert.deepEqual(await readActiveScanProgress(backend), [
    { libraryId: 1, runId: 'queued', progress: { scanned: 0, imported: 0, currentFile: '' } },
    { libraryId: 2, runId: 'remote', progress: { scanned: 12, imported: 0, currentFile: 'example.mp4' } }
  ])
  assert.deepEqual(queries, [{ kind: 'scan', activeOnly: true }])
  backend.tasks.list = async () => { throw new Error('Disconnected') }
  await assert.rejects(readActiveScanProgress(backend), /Disconnected/)
})
