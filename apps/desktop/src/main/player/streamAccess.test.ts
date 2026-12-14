import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStreamAccess } from './streamAccess'

const signal = new AbortController().signal
const host = 'https://gateway.invalid'

test('one transfer per gateway, realtime first, independent origins and cancellable waiters', async () => {
  const access = createStreamAccess()
  const order: string[] = []
  let release!: () => void
  const hold = new Promise<void>(done => { release = done })
  const first = access.run(host + '/a', 'background', signal, () => hold)
  const next = access.run(host + '/b?signed', 'background', signal, async () => order.push('background'))
  const interactive = access.run(host + '/c', 'interactive', signal, async () => order.push('interactive'))
  const realtime = access.run(host + '/d', 'realtime', signal, async () => order.push('realtime'))
  const controller = new AbortController()
  const abort = access.run(host, 'realtime', controller.signal, async () => order.push('cancelled'))
  controller.abort()
  await assert.rejects(abort, { name: 'AbortError' })
  await access.run('https://two.invalid/a', 'interactive', signal, async () => order.push('other'))
  assert.deepEqual(order, ['other'])
  release()
  await Promise.all([first, next, interactive, realtime])
  assert.deepEqual(order, ['other', 'realtime', 'interactive', 'background'])
})

test('playback interrupts active background work and cancelled dialogs never restart', async () => {
  const access = createStreamAccess()
  let calls = 0
  const first = access.onIdle(signal, async active => {
    if (++calls === 1) await new Promise<void>((_, reject) => active.addEventListener('abort', () => reject(active.reason)))
    return 'resumed'
  })
  access.playback(true)
  const cancelled = new AbortController()
  const pending = access.onIdle(cancelled.signal, async () => calls++)
  cancelled.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(calls, 1)
  access.playback(false)
  assert.equal(await first, 'resumed')
  assert.equal(calls, 2)
})

test('gateway cooldown respects delay seconds and HTTP dates and grows on consecutive denials', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const access = createStreamAccess()
  access.backoff(host, '10')
  t.mock.timers.tick(9999)
  assert.throws(() => access.check(host), /暂停/)
  t.mock.timers.tick(1)
  access.check(host)
  access.backoff(host)
  t.mock.timers.tick(3999)
  assert.throws(() => access.check(host), /暂停/)
  t.mock.timers.tick(1)
  access.check(host)
  access.backoff(host, new Date(Date.now() + 60000).toUTCString())
  t.mock.timers.tick(59999)
  await assert.rejects(access.run(host + '/b', 'interactive', signal, async () => assert.fail()), /暂停/)
  t.mock.timers.tick(1)
  access.check(host)
})

test('request pacing is per origin and a cancelled wait uses no slot', async () => {
  const access = createStreamAccess()
  for (let i = 0; i < 24; i++) await access.beforeRequest(host, signal)
  const controller = new AbortController()
  const pending = access.beforeRequest(host, controller.signal)
  await access.beforeRequest('https://other.invalid', signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})
