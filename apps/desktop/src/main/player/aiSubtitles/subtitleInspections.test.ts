import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSubtitleInspections } from './subtitleInspections'

test('dialog cancellation is scoped to a single inspection, teardown stops all remaining reads', async () => {
  const registry = createSubtitleInspections()
  const listen = (signal: AbortSignal) => new Promise<void>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  const first = registry.run('single', listen)
  const second = registry.run('batch', listen)
  await assert.rejects(registry.run('single', listen), /重复/)
  registry.cancel('single')
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(await registry.run('single', async () => 1), 1)
  registry.clear()
  await assert.rejects(second, { name: 'AbortError' })
})
