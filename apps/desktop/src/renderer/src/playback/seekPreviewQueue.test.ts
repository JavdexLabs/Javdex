import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSeekPreviewQueue } from './seekPreviewQueue'

test('network motion is time-only until settled, reads once per bucket and cancels obsolete work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: number[] = [], shown: Array<string | null> = []
  let cancelled = 0
  let finish!: (value: string) => void
  const queue = createSeekPreviewQueue((time, exact) => {
    assert.ok(exact)
    requests.push(time)
    return new Promise(resolve => { finish = resolve })
  }, image => shown.push(image), () => { cancelled++ })
  for (const time of [1, 4, 8]) { queue.move(time, time); t.mock.timers.tick(599) }
  assert.deepEqual(requests, [])
  t.mock.timers.tick(1)
  assert.deepEqual(requests, [8])
  queue.move(9, 9)
  finish('network')
  await Promise.resolve()
  assert.equal(shown.at(-1), 'network')
  queue.hide()
  queue.move(8.5, 8)
  t.mock.timers.tick(2000)
  assert.deepEqual(requests, [8])
  queue.move(20, 20)
  assert.equal(shown.at(-1), null)
  t.mock.timers.tick(600)
  queue.move(31, 31)
  queue.move(32, 32)
  assert.equal(cancelled, 1)
  finish('obsolete')
  await Promise.resolve()
  t.mock.timers.tick(600)
  assert.deepEqual(requests, [8, 20, 32])
  queue.hide()
  assert.equal(cancelled, 2)
  finish('late')
  await Promise.resolve()
  assert.equal(shown.at(-1), null)
})

test('preview throttles motion, refines the settled time and reuses exact frames', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: string[] = [], shown: Array<string | null> = []
  const queue = createSeekPreviewQueue(async (time, exact) => {
    const result = time + (exact ? '-exact' : '-fast')
    requests.push(result)
    return result
  }, image => shown.push(image))
  queue.move(1, 1)
  t.mock.timers.tick(60)
  queue.move(3, 3)
  assert.deepEqual(requests, [])
  t.mock.timers.tick(20)
  await Promise.resolve()
  assert.deepEqual(shown, ['3-fast'])
  queue.move(3.5, 4)
  t.mock.timers.tick(199)
  assert.deepEqual(requests, ['3-fast'])
  t.mock.timers.tick(1)
  await Promise.resolve()
  assert.equal(shown.at(-1), '3.5-exact')
  queue.hide()
  queue.move(3.5, 4)
  t.mock.timers.tick(500)
  assert.equal(shown.at(-1), '3.5-exact')
  assert.deepEqual(requests, ['3-fast', '3.5-exact'])
})

test('only the latest target waits behind a slow read, leaving cancels pending work and ignores late images', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: number[] = [], shown: Array<string | null> = []
  let finish!: (result: string) => void
  const queue = createSeekPreviewQueue(time => {
    requests.push(time)
    return new Promise(resolve => { finish = resolve })
  }, image => shown.push(image))
  for (const time of [1, 21, 55, 91]) { queue.move(time, time); t.mock.timers.tick(80) }
  assert.deepEqual(requests, [1])
  finish('old')
  await Promise.resolve()
  assert.deepEqual(requests, [1, 91])
  queue.hide()
  queue.move(91, 91)
  finish('late')
  await Promise.resolve()
  queue.hide()
  t.mock.timers.tick(1000)
  assert.deepEqual(requests, [1, 91])
  assert.deepEqual(shown, [])
})

test('thumbnail cache evicts least recently used entries by count and memory', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [size, capacity] of [[32, 120], [1024 * 1024, 2]]) {
    const calls: number[] = []
    const queue = createSeekPreviewQueue(async time => { calls.push(time); return 'x'.repeat(size) }, () => {})
    const visit = async (index: number) => {
      queue.move(index * 2, index)
      t.mock.timers.tick(80)
      await Promise.resolve()
      queue.hide()
    }
    for (let i = 0; i < capacity; i++) await visit(i)
    await visit(0)
    await visit(capacity)
    await visit(0)
    await visit(1)
    assert.deepEqual(calls.slice(capacity), [capacity * 2, 2])
  }
})

test('nearby motion stays smooth but never leaves an unrelated image when the next read stalls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const shown: Array<string | null> = []
  const queue = createSeekPreviewQueue(async time => time === 2 ? 'frame' : null, image => shown.push(image))
  queue.move(2, 12)
  t.mock.timers.tick(80)
  queue.move(12, 22)
  await Promise.resolve()
  assert.deepEqual(shown, ['frame'])
  t.mock.timers.tick(200)
  await Promise.resolve()
  assert.deepEqual(shown, ['frame', null])
  queue.hide()
})
