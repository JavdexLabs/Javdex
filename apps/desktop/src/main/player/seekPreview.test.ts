import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import path from 'node:path'
import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { createPlaybackBridge } from '@http/playbackBridge'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import type { PlaybackSource } from './playbackSource'
import { createSeekPreview } from './seekPreview'
import { createNetworkSeekPreview } from './networkSeekPreview'
import { streamAccess } from './streamAccess'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function fixture() {
  const state = { sessionId: 'disc1', source: 'local', phase: 'playing', presentation: 'expanded',
    seekable: true, duration: 120, resumePosition: null } as PlaybackSnapshot
  const source: PlaybackSource = { mode: 'local', locator: path.resolve('video.mkv'), target: { libraryId: 1, videoId: 2, resourceId: 3 },
    title: 'Synthetic', identityKey: 'identity', revision: 'rev', resumeKey: 'resume' }
  const events: string[] = []
  let validate = async (): Promise<void> => {}
  let decode = async (): Promise<{ bytes: Buffer }> => ({ bytes: Buffer.from('jpg') })
  const preview = createSeekPreview({ snapshot: () => state, currentSource: () => source },
    async () => { events.push('check'); await validate() },
    file => {
      assert.equal(file, source.locator)
      events.push('open')
      return {
        read: (command, thumbnail) => { assert.ok(thumbnail); events.push(command); return decode() },
        close: () => events.push('close')
      }
    })
  return { state, source, events, ...preview,
    validate: (fn: typeof validate) => { validate = fn }, decode: (fn: typeof decode) => { decode = fn } }
}

test('manual VR closes the local preview reader until flat mode resumes', async () => {
  const f = fixture()
  assert.ok(await f.read('disc1', 12, true))
  f.state.vrView = { mode: 'vr180', layout: 'tb', yaw: 0, pitch: 0 }
  f.update(f.state)
  assert.equal(await f.read('disc1', 13, true), null)
  assert.deepEqual(f.events, ['check', 'open', 'precise 12', 'close'])
  f.state.vrView.mode = 'flat'
  assert.ok(await f.read('disc1', 14, true))
  f.dispose()
})

test('rejects ineligible playback and network snapshots without the preview flag', async () => {
  for (const patch of [{ source: 'strm' }, { source: 'direct' }, { source: 'remote' }, { presentation: 'docked' },
    { seekable: false }, { duration: null }, { switchingDisc: true }, { resumePosition: 12 }, { phase: 'buffering' }, { phase: 'error' }]) {
    const f = fixture()
    Object.assign(f.state, patch)
    assert.equal(await f.read('disc1', 12, true), null)
    assert.deepEqual(f.events, [])
  }
  const f = fixture()
  for (const t of [-1, 121, Infinity, NaN]) assert.equal(await f.read('disc1', t, false), null)
  assert.equal(await f.read('disc0', 3, false), null)
  for (const projection of ['vr', 'vr180', 'vr360'] as const) {
    f.source.projection = projection
    assert.equal(await f.read('disc1', 3, false), null)
  }
  assert.deepEqual(f.events, [])
})

async function network(t: TestContext, handler: RequestListener) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const f = fixture()
  f.state.source = f.source.mode = 'strm'
  f.state.networkSeekPreview = true
  f.source.locator = 'http://127.0.0.1:' + address.port + '/no-extension?token=test'
  t.after(() => { f.dispose(); server.closeAllConnections(); server.close() })
  return f
}

test('network reads are exact only and stop during buffering, seeking, cancellation, or live opt-out', { timeout: 10000 }, async t => {
  for (const reason of ['buffering', 'seek', 'leave', 'disabled']) {
    const started = deferred<void>(), closed = deferred<void>()
    const f = await network(t, (req, res) => {
      assert.ok(req.headers.range)
      res.once('close', () => closed.resolve())
      started.resolve()
    })
    assert.equal(await f.read('disc1', 12, false), null)
    assert.deepEqual(f.events, [])
    const reading = f.read('disc1', 12, true)
    await started.promise
    if (reason === 'buffering') f.state.phase = 'buffering'
    if (reason === 'seek') f.state.seeking = true
    if (reason === 'disabled') f.state.networkSeekPreview = false
    if (reason === 'leave') await f.read('disc1', null, false)
    f.update(f.state)
    assert.equal(await reading, null)
    await closed.promise
    if (reason !== 'leave') assert.equal(await f.read('disc1', 13, true), null)
    assert.deepEqual(f.events, ['check'])
  }
})

test('a stalled HTTP response times out and closes without opening a decoder', { timeout: 10000 }, async t => {
  const closed = deferred<void>()
  const f = await network(t, (_req, res) => { res.once('close', () => closed.resolve()) })
  const started = performance.now()
  assert.equal(await f.read('disc1', 42, true), null)
  await closed.promise
  assert.ok(performance.now() - started >= 3800)
  assert.equal(await f.read('disc1', 43, true), null)
  assert.deepEqual(f.events, ['check'])
})

test('preview honors gateway Retry-After and never retries through an unbounded URL', async t => {
  let requests = 0
  const f = await network(t, (_req, res) => {
    requests++
    res.writeHead(429, { 'retry-after': '30' }).end()
  })
  assert.equal(await f.read('disc1', 1, true), null)
  assert.throws(() => streamAccess.check(new URL(f.source.locator).origin), /暂停/)
  f.dispose()
  assert.equal(await f.read('disc1', 12, true), null)
  assert.equal(requests, 1)
})

test('preview stops a decoder requesting more than the per-frame range budget', async t => {
  let requests = 0, total = 0, closed = 0
  const f = await network(t, (req, res) => {
    const [start, end] = req.headers.range!.slice(6).split('-').map(Number)
    requests++
    total += end - start + 1
    res.writeHead(206, { etag: '"data"', 'content-range': 'bytes ' + start + '-' + end + '/33554432' })
      .end(Buffer.alloc(end - start + 1))
  })
  const preview = createNetworkSeekPreview(f.source.locator, url => ({
    async read() {
      for (let i = 0; i < 20; i++) {
        const res = await fetch(url, { headers: { range: 'bytes=' + i * 524288 + '-' } })
        if (!res.ok) break
        await res.arrayBuffer()
      }
      return { bytes: Buffer.from('incomplete') }
    },
    close() { closed++ }
  }))
  t.after(preview.close)
  await assert.rejects(preview.read('precise 2', true))
  assert.equal(requests, 16)
  assert.ok(total <= 8 * 1024 * 1024)
  assert.equal(closed, 1)
})

test('a server that ignores Range cannot force a full GET or repeated reads after three failures', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 5000 })
  let requests = 0
  const f = await network(t, (_req, res) => { requests++; res.writeHead(200).end('invalid') })
  for (const wait of [15000, 30000, 60000]) {
    assert.equal(await f.read('disc1', 12, true), null)
    assert.equal(await f.read('disc1', 15, true), null)
    t.mock.timers.tick(wait)
  }
  assert.equal(await f.read('disc1', 19, true), null)
  assert.equal(requests, 3)
  assert.deepEqual(f.events, ['check', 'check', 'check'])
})

test('remote preview reuses the scoped playback grant, bounds ranges and leaves the main stream usable', async t => {
  const origin = 'https://library.invalid'
  const bytes = Buffer.alloc(1024 * 1024, 5)
  let count = 0, opened = 0
  const bridge = createPlaybackBridge(origin, async (_url, init) => {
    count++
    const range = new Headers(init?.headers).get('range')!
    const [start, end] = range.slice(6).split('-').map(Number)
    return new Response(bytes.subarray(start, end + 1), { status: 206, headers: {
      'content-range': 'bytes ' + start + '-' + end + '/' + bytes.length, etag: '"v1"' } })
  })
  t.after(() => bridge.close())
  const f = fixture()
  const grant = await bridge.grant(origin + '/play/media/movie.mp4?token=private', new Date(Date.now() + 3600000).toISOString())
  f.source.mode = f.state.source = 'remote'
  f.state.networkSeekPreview = true
  f.source.locator = grant
  const reader = createSeekPreview({ snapshot: () => f.state, currentSource: () => f.source }, async () => {}, (url, mode) => {
    opened++
    assert.equal(mode, 'streamPicker')
    assert.notEqual(url, grant)
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\da-f-]+\/media$/)
    return {
      async read() {
        const result = await fetch(url, { headers: { range: 'bytes=0-' } })
        assert.equal(result.status, 206)
        assert.equal((await result.arrayBuffer()).byteLength, 512 * 1024)
        return { bytes: Buffer.from('jpg') }
      },
      close() {}
    }
  })
  t.after(reader.dispose)
  assert.equal(await reader.read('disc1', 4, true), 'data:image/jpeg;base64,anBn')
  const cooldown = reader.read('disc1', 20, true)
  reader.cancel('disc1')
  assert.equal(await cooldown, null)
  assert.equal(opened, 1)
  reader.dispose()
  assert.equal(count, 2)
  const response = await fetch(grant, { headers: { range: 'bytes=1-4' } })
  assert.equal((await response.arrayBuffer()).byteLength, 4)
})

test('preview reuses the worker, releases on idle and validates again before reopening', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  assert.equal(await f.read('disc1', 0, false), 'data:image/jpeg;base64,anBn')
  t.mock.timers.tick(14000)
  f.state.presentation = 'fullscreen'
  await f.read('disc1', 120, true)
  t.mock.timers.tick(14000)
  assert.deepEqual(f.events, ['check', 'open', 'preview 0', 'precise 120'])
  t.mock.timers.tick(1000)
  assert.equal(f.events.at(-1), 'close')
  f.validate(async () => { throw Error('replaced file') })
  assert.equal(await f.read('disc1', 34, false), null)
  assert.deepEqual(f.events.slice(4), ['close', 'check'])
})

test('switching discs or docking cancels opening, rejects concurrent reads and drops late frames', async () => {
  const f = fixture()
  const check = deferred<void>()
  f.validate(() => check.promise)
  const opening = f.read('disc1', 1, false)
  assert.equal(await f.read('disc1', 2, true), null)
  f.dispose()
  f.state.sessionId = 'disc2'
  check.resolve()
  assert.equal(await opening, null)
  assert.deepEqual(f.events, ['check'])
  const frame = deferred<{ bytes: Buffer }>()
  const started = deferred<void>()
  f.decode(() => { started.resolve(); return frame.promise })
  const reading = f.read('disc2', 12, true)
  await started.promise
  f.state.presentation = 'docked'
  f.dispose()
  frame.resolve({ bytes: Buffer.from('stale') })
  assert.equal(await reading, null)
  assert.deepEqual(f.events.slice(1), ['check', 'open', 'precise 12', 'close'])
})

test('slow or unsupported video falls back to time only without repeated decoder starts', async () => {
  const f = fixture()
  f.decode(async () => { throw Error('timeout') })
  assert.equal(await f.read('disc1', 3, false), null)
  assert.equal(await f.read('disc1', 6, true), null)
  assert.deepEqual(f.events, ['check', 'open', 'preview 3', 'close'])
})
