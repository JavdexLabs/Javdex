import { createLiveCoverFrames } from './liveCoverFrame'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { channel } from 'node:diagnostics_channel'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { test } from 'node:test'
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { graphicsPlaybackFailure } from './playbackGraphicsFailure'
import { selectWindowsPlaybackAdapter } from './windowsPlaybackAdapter'
import type { HostRequest, HostResponse } from './playbackHostProtocol'

const code = transpileModule(readFileSync(new URL('./isolatedPlaybackHost.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, esModuleInterop: true }
}).outputText
function fixture(mode: 'gpu' | 'cpu' = 'gpu', gpuInfo?: () => Promise<unknown>, platform: 'win32' | 'darwin' = 'win32', preloaded?: { ready: boolean }, loadInterop?: () => Promise<void>) {
  const messages: HostRequest[] = [], acquired: Buffer[] = [], released: Buffer[] = []
  const intervals: Array<() => void> = [], timeouts: Array<() => void> = []
  let uuids = 0
  const transfers: unknown[][] = [], deliveries: Array<{ channel: string; value: unknown; ports?: unknown[] }> = []
  const contents = { isDestroyed: () => false, postMessage: (channel: string, value: unknown, ports?: unknown[]) => deliveries.push({ channel, value, ports }), send: (channel: string, value: unknown) => deliveries.push({ channel, value }) }
  let time = 0, killed = false, postFailure = false, releaseFailure = false, forks = 0
  const child = Object.assign(new EventEmitter(), { pid: 77, stderr: null,
    postMessage(value: HostRequest, ports: unknown[] = []) { if (postFailure) throw new Error('closed channel'); messages.push(value); transfers.push(ports) }, kill() { killed = true; child.emit('exit', 1) } })
  const interop = { acquire() { const resource = Buffer.alloc(8, acquired.length + 1); acquired.push(resource); return resource },
    createChannel() {}, closeChannel() {},
    release(resource: Buffer) { if (releaseFailure) throw new Error('interop cleanup failed'); released.push(resource) } }
  const exports = {} as typeof import('./isolatedPlaybackHost')
  runInNewContext(code, { exports, Buffer, performance: { now: () => time }, process: { platform, env: {} },
    setInterval: (callback: () => void) => { intervals.push(callback); return { unref() {} } }, clearInterval() {},
    setTimeout: (callback: () => void) => { timeouts.push(callback); return { unref() {} } }, console,
    clearTimeout() {}, require(name: string) {
      if (name === './liveCoverFrame') return { createLiveCoverFrames }
      if (name === 'electron') return { app: { getAppPath: () => '/fixture', getGPUInfo: gpuInfo }, utilityProcess: { fork: () => { forks++; return child } }, MessageChannelMain: class { port1 = { close() {} }; port2 = { close() {} } } }
      if (name === 'node:path') return path
      if (name === 'node:crypto') return { randomUUID: () => `11111111-1111-4111-8111-${String(++uuids).padStart(12, '0')}` }
      if (name === 'node:diagnostics_channel') return { channel }
      if (name === './playbackGraphicsFailure') return { graphicsPlaybackFailure }
      if (name === './windowsPlaybackAdapter') return { selectWindowsPlaybackAdapter }
      if (name === './playbackHostPreload') return { PLAYBACK_HOST_INITIALIZATION_TIMEOUT_MS: 60000, takePreloadedPlaybackHost: () => preloaded ? { child, ready: preloaded.ready } : undefined }
      if (name === './windowsPlaybackInterop') return { getWindowsPlaybackInterop: () => loadInterop ? undefined : interop,
        loadWindowsPlaybackInterop: () => loadInterop!().then(() => interop) }
      if (name === 'node:module') return { createRequire: () => () => interop }
      throw Error(name)
    } })
  const host = exports.createIsolatedPlaybackHost('/fixture/playback.node', mode)
  host.create({ width: 640, height: 360, scale: 1 })
  const emit = (message: HostResponse): void => { child.emit('message', message) }
  const frame = (sequence: number, resourceId = sequence, slot = (sequence - 1) % 3): void => emit({ type: 'frame', frame: { sequence, resourceId, slot, width: 640, height: 360, ntHandle: Buffer.alloc(8) } })
  return { host, emit, frame, messages, transfers, deliveries, contents: contents as unknown as import('electron').WebContents, acquired, released, intervals, timeouts, failPost: () => { postFailure = true }, failRelease: () => { releaseFailure = true },
    advance: (ms: number) => { time += ms; for (const callback of intervals) callback() }, elapseWithoutTimers: (ms: number) => { time += ms }, killed: () => killed, forks: () => forks }
}

test('Windows GPU joins the asynchronous interop load before sending create or media commands', async t => {
  let ready!: () => void
  const f = fixture('gpu', undefined, 'win32', { ready: true }, () => new Promise(resolve => { ready = resolve })); t.after(f.host.destroy)
  f.host.command(['loadfile', '/authorized media.mkv', 'replace'])
  f.advance(35000)
  assert.equal(f.host.inspect().initializing, true)
  assert.equal(f.messages.length, 0)
  ready(); await new Promise(setImmediate)
  assert.deepEqual(f.messages.map(x => x.type), ['create', 'command'])
  f.emit({ type: 'initialized' }); assert.equal(f.host.inspect().initializing, false)
})

test('an asynchronous interop failure is a recoverable GPU initialization fault', async t => {
  const f = fixture('gpu', undefined, 'win32', { ready: true }, async () => { throw new Error('load failed') }); t.after(f.host.destroy)
  await new Promise(setImmediate)
  assert.throws(f.host.inspect, { playbackFailureCode: 'GPU_INITIALIZATION_FAILED' })
  assert.equal(f.messages.some(x => x.type === 'create'), false)
})

for (const stop of [false, true]) test(`late interop readiness cannot create a stopped or expired host (stopped: ${stop})`, async t => {
  let ready!: () => void
  const f = fixture('gpu', undefined, 'win32', { ready: true }, () => new Promise(resolve => { ready = resolve })); t.after(f.host.destroy)
  if (stop) f.host.destroy(); else f.elapseWithoutTimers(60001)
  ready(); await new Promise(setImmediate)
  if (!stop) assert.throws(f.host.inspect, { playbackFailureCode: 'HELPER_INITIALIZATION_TIMEOUT' })
  assert.equal(f.messages.some(x => x.type === 'create'), false)
})

for (const mode of ['gpu', 'cpu'] as const) for (const ready of [false, true]) test(`${mode}: adopts a ${ready ? 'ready' : 'loading'} module-only child before creating the native instance`, t => {
  const f = fixture(mode, undefined, 'win32', { ready }); t.after(f.host.destroy)
  assert.equal(f.forks(), 0)
  f.host.command(['loadfile', '/authorized media.mkv', 'replace'])
  if (!ready) { assert.equal(f.messages.length, 0); f.emit({ type: 'ready' }) }
  assert.deepEqual(f.messages.map(x => x.type), ['create', 'command'])
  assert.equal(f.host.inspect().initializing, true, 'module readiness does not imply context readiness')
  f.emit({ type: 'initialized' }); assert.equal(f.host.inspect().initializing, false)
})

test('Windows GPU initialization preserves create/command order while choosing the consumer adapter', async t => {
  let resolve!: (value: unknown) => void
  const f = fixture('gpu', () => new Promise(done => { resolve = done })); t.after(f.host.destroy)
  f.emit({ type: 'ready' }); f.host.command(['loadfile', '/authorized media.mkv', 'replace'])
  await new Promise(setImmediate)
  assert.equal(f.messages.length, 0)
  resolve({ gpuDevice: [{ active: true, vendorId: 0x8086, deviceId: 0x4680 }] })
  await new Promise(setImmediate)
  assert.deepEqual(f.messages.map(message => message.type), ['create', 'command'])
  const create = f.messages[0]; assert.equal(create.type, 'create')
  assert.equal(create.windowsAdapter?.vendorId, 0x8086); assert.equal(create.windowsAdapter?.deviceId, 0x4680)
})
test('Windows GPU identity timeout is bounded, and late results cannot change the initialized device', async t => {
  let resolve!: (value: unknown) => void
  const f = fixture('gpu', () => new Promise(done => { resolve = done })); t.after(f.host.destroy)
  f.emit({ type: 'ready' }); await new Promise(setImmediate)
  f.timeouts[0](); await new Promise(setImmediate)
  assert.equal(f.messages.length, 1)
  const create = f.messages[0]; assert.equal(create.type, 'create'); assert.equal(create.windowsAdapter, undefined)
  resolve({ gpuDevice: [{ active: true, vendorId: 0x8086, deviceId: 0x4680 }] }); await new Promise(setImmediate)
  assert.equal(f.messages.length, 1); assert.equal(create.windowsAdapter, undefined)
})
test('stopping during Windows adapter discovery cannot initialize the old child', async () => {
  let resolve!: (value: unknown) => void
  const f = fixture('gpu', () => new Promise(done => { resolve = done }))
  f.emit({ type: 'ready' }); await new Promise(setImmediate); f.host.destroy()
  const before = f.messages.length
  resolve({ gpuDevice: [{ active: true, vendorId: 0x8086, deviceId: 0x4680 }] }); await new Promise(setImmediate)
  assert.equal(f.messages.length, before)
  assert.equal(f.messages.some(message => message.type === 'create'), false)
})
test('CPU initialization never queries or waits for Windows graphics identity', t => {
  const f = fixture('cpu', () => { throw Error('CPU must not query graphics') }, 'win32', undefined,
    () => { throw Error('CPU must not load GPU interop') }); t.after(f.host.destroy)
  f.emit({ type: 'ready' }); assert.equal(f.messages[0].type, 'create')
})

test('host exit notification still terminates its child when resource disposal throws', t => {
  const f = fixture(); t.after(f.host.destroy)
  f.emit({ type: 'ready' }); f.frame(1)
  f.failRelease()
  assert.doesNotThrow(() => f.emit({ type: 'failed' }))
  assert.throws(() => f.host.inspect(), { playbackFailureKind: 'graphics' })
  for (const timeout of f.timeouts) timeout()
  assert.equal(f.killed(), true)
})
test('isolated host preserves command order until ready and keeps imported resources until explicit final release', t => {
  const f = fixture(); t.after(() => f.host.destroy())
  f.host.command(['loadfile', '/authorized media.mkv', 'replace'])
  assert.equal(f.messages.length, 0)
  f.emit({ type: 'ready' })
  assert.deepEqual(f.messages.map(m => m.type), ['create', 'command'])
  f.frame(1); assert.equal(f.host.nextFrame()?.ntHandle, f.acquired[0])
  f.host.destroy()
  assert.equal(f.released.length, 0, 'producer shutdown cannot invalidate a consumer-held texture')
  f.host.releaseFrame(1); f.host.releaseFrame(1)
  assert.equal(f.released.length, 1)
})
test('isolated host releases queued frames on timeline changes without releasing consumer-held frames', t => {
  const f = fixture(); t.after(() => { f.host.destroy(); f.host.releaseFrame(1) })
  f.emit({ type: 'ready' }); f.frame(1); f.host.nextFrame(); f.frame(2)
  f.host.resetTiming(2)
  assert.equal(f.released.length, 0, 'the allocation remains cached until its producer retires it')
  assert.ok(f.messages.some(m => m.type === 'release' && m.sequence === 2))
  assert.equal(f.host.nextFrame(), undefined)
})
test('duplicate host frame IDs fail without overwriting or leaking an imported resource', t => {
  const f = fixture(); t.after(() => { f.host.destroy(); f.host.releaseFrame(1) })
  f.emit({ type: 'ready' }); f.frame(1); f.host.nextFrame(); f.frame(1)
  assert.equal(f.acquired.length, 1)
  assert.throws(() => f.host.state(), (error: unknown) => (error as { playbackFailureCode: string }).playbackFailureCode === 'FRAME_CHANNEL_FAILED')
  assert.equal(f.released.length, 0)
})
test('resource imports remain stable across frames and retire only when a slot receives a new allocation', t => {
  const f = fixture(); t.after(() => { f.host.destroy(); f.host.releaseFrame(3) })
  f.emit({ type: 'ready' }); f.frame(1, 41, 0)
  const first = f.host.nextFrame()!.ntHandle; f.host.releaseFrame(1)
  f.frame(2, 41, 0)
  assert.equal(f.host.nextFrame()!.ntHandle, first)
  assert.equal(f.acquired.length, 1); assert.equal(f.released.length, 0)
  f.host.releaseFrame(2); f.frame(3, 42, 0); f.host.nextFrame()
  assert.equal(f.acquired.length, 2); assert.deepEqual(f.released, [first])
})
test('a producer cannot reuse an allocation that is still held by its consumer', t => {
  const f = fixture(); t.after(() => { f.host.destroy(); f.host.releaseFrame(1) })
  f.emit({ type: 'ready' }); f.frame(1, 41, 0); f.host.nextFrame(); f.frame(2, 41, 0)
  assert.throws(() => f.host.inspect(), (error: unknown) => (error as { playbackFailureCode: string }).playbackFailureCode === 'FRAME_CHANNEL_FAILED')
  assert.equal(f.released.length, 0)
})
test('host heartbeat failure is bounded and leaves the main process responsive', t => {
  const f = fixture(); t.after(() => f.host.destroy())
  f.emit({ type: 'ready' }); f.emit({ type: 'initialized' }); f.advance(5001)
  assert.throws(() => f.host.inspect(), (error: unknown) => (error as { playbackFailureCode: string }).playbackFailureCode === 'HELPER_HEARTBEAT_TIMEOUT')
  for (const callback of f.timeouts) callback()
  assert.equal(f.killed(), true)
})

for (const platform of ['win32', 'darwin'] as const) {
  for (const mode of ['gpu', 'cpu'] as const) {
    test(`${platform} ${mode}: cold library/context loading has its own deadline before the running heartbeat`, t => {
      const f = fixture(mode, undefined, platform); t.after(f.host.destroy)
      f.advance(35000)
      assert.equal(f.host.inspect().initializing, true)
      f.emit({ type: 'ready' }); f.advance(20000)
      assert.equal(f.host.inspect().initializing, true, 'module ready is not render-context ready')
      f.emit({ type: 'initialized' })
      assert.equal(f.host.inspect().initializing, false)
      f.advance(4999); assert.doesNotThrow(f.host.inspect)
      f.advance(2)
      assert.throws(f.host.inspect, mode === 'gpu' ? { playbackFailureCode: 'HELPER_HEARTBEAT_TIMEOUT' } : /CPU/)
    })
    test(`${platform} ${mode}: incomplete initialization is bounded even if a module-ready message arrives`, t => {
      const f = fixture(mode, undefined, platform); t.after(f.host.destroy)
      f.advance(35000); f.emit({ type: 'ready' }); f.advance(24999)
      assert.equal(f.host.inspect().initializing, true)
      f.advance(1)
      assert.throws(f.host.inspect, mode === 'gpu' ? { playbackFailureCode: 'HELPER_INITIALIZATION_TIMEOUT' } : /CPU/)
    })
  }
}

test('late initialization after stop cannot revive the old host', () => {
  const f = fixture()
  f.emit({ type: 'ready' }); f.host.destroy(); f.emit({ type: 'initialized' })
  assert.equal(f.host.inspect().alive, false)
  assert.equal(f.host.inspect().initializing, false)
})

for (const moduleReady of [false, true]) test(`late initialization cannot bypass its deadline while timers were delayed (module ready: ${moduleReady})`, t => {
  const f = fixture(); t.after(f.host.destroy)
  if (moduleReady) f.emit({ type: 'ready' })
  f.elapseWithoutTimers(60001)
  f.emit(moduleReady ? { type: 'initialized' } : { type: 'ready' })
  assert.throws(f.host.inspect, { playbackFailureCode: 'HELPER_INITIALIZATION_TIMEOUT' })
})
test('CPU host returns copy credits only on consumer acknowledgement', t => {
  const f = fixture('cpu'); t.after(() => f.host.destroy())
  f.emit({ type: 'ready' })
  f.host.connectCpuFramePort(f.contents, cpuBinding)
  const { cpuChannelId } = f.deliveries[0].value as { cpuChannelId: string }
  f.emit({ type: 'frame', frame: { sequence: 1, width: 1, height: 1, stride: 64, size: 64, cpuChannelId } })
  assert.equal(f.host.nextFrame()?.sequence, 1)
  assert.equal(f.messages.some(m => m.type === 'release'), false)
  f.host.releaseFrame(1)
  assert.equal(f.messages.filter(m => m.type === 'release').length, 1)
  assert.equal(f.acquired.length, 0)
})
for (const ready of [false, true]) test(`host request queue is bounded and classified (ready: ${ready})`, t => {
  const f = fixture(); t.after(() => f.host.destroy())
  if (ready) f.emit({ type: 'ready' })
  for (let n = 0; n < 63; n++) f.host.setVisible(true)
  assert.throws(() => f.host.setVisible(true), { playbackFailureKind: 'graphics', playbackFailureCode: 'HELPER_HEARTBEAT_TIMEOUT' })
  assert.throws(() => f.host.inspect(), { playbackFailureKind: 'graphics' })
  assert.equal(f.messages.filter(m => m.type !== 'destroy').length, ready ? 64 : 0)
})

for (const mode of ['gpu', 'cpu'] as const) test(`${mode}: sending to a closed utility channel records the appropriate terminal failure`, t => {
  const f = fixture(mode); t.after(f.host.destroy)
  f.emit({ type: 'ready' }); f.failPost()
  assert.throws(() => f.host.command(['set', 'pause', 'yes']), mode === 'gpu'
    ? { playbackFailureKind: 'graphics', playbackFailureCode: 'FRAME_CHANNEL_FAILED' } : /CPU/)
  assert.throws(() => f.host.inspect(), mode === 'gpu' ? { playbackFailureKind: 'graphics' } : /CPU/)
})


const cpuBinding = { surfaceToken: 'cpu:22222222-2222-4222-8222-222222222222', bindingToken: '33333333-3333-4333-8333-333333333333' }
for (const platform of ['darwin', 'win32'] as const) {
  test(`${platform}: CPU establishes one authenticated private channel and main receives only metadata`, t => {
    const f = fixture('cpu', undefined, platform); t.after(f.host.destroy)
    assert.equal(f.host.directCpuFrames, true)
    f.host.connectCpuFramePort(f.contents, cpuBinding); assert.equal(f.deliveries.length, 0)
    f.emit({ type: 'ready' }); assert.equal(f.deliveries.length, 1)
    f.host.connectCpuFramePort(f.contents, cpuBinding); assert.equal(f.deliveries.length, 1)
    const auth = f.deliveries[0].value as typeof cpuBinding & { cpuChannelId: string }
    assert.equal(auth.bindingToken, cpuBinding.bindingToken); assert.equal(f.transfers[0].length, 1)
    f.emit({ type: 'frame', frame: { sequence: 1, width: 1, height: 1, stride: 64, size: 64, cpuChannelId: auth.cpuChannelId } })
    assert.equal(f.host.nextFrame()?.pixels, undefined)
    f.host.releaseFrame(1)
    assert.ok(f.messages.some(m => m.type === 'release' && m.sequence === 1))
    assert.equal(f.deliveries.length, 1, 'retirement is ordered by the utility on the private port')
  })
  test(`${platform}: CPU rejects late channel metadata after replacement while returning its copy credit`, t => {
    const f = fixture('cpu', undefined, platform); t.after(f.host.destroy); f.emit({ type: 'ready' })
    f.host.connectCpuFramePort(f.contents, cpuBinding)
    const old = f.deliveries[0].value as { cpuChannelId: string }
    f.host.connectCpuFramePort(f.contents, { ...cpuBinding, bindingToken: '44444444-4444-4444-8444-444444444444' })
    const next = f.deliveries[1].value as { cpuChannelId: string }; assert.notEqual(next.cpuChannelId, old.cpuChannelId)
    f.emit({ type: 'frame', frame: { sequence: 1, width: 1, height: 1, cpuChannelId: old.cpuChannelId } })
    assert.equal(f.host.nextFrame(), undefined)
    assert.ok(f.messages.some(m => m.type === 'release' && m.sequence === 1))
    f.emit({ type: 'frame', frame: { sequence: 2, width: 1, height: 1, cpuChannelId: next.cpuChannelId } })
    assert.equal(f.host.nextFrame()?.sequence, 2)
  })
  test(`${platform}: CPU active port loss is bounded without confusing normal detach with failure`, () => {
    for (const detach of [false, true]) {
      const f = fixture('cpu', undefined, platform); f.emit({ type: 'ready' }); f.host.connectCpuFramePort(f.contents, cpuBinding)
      const auth = f.deliveries[0].value as { cpuChannelId: string }
      f.emit({ type: 'cpu-frame-port-closed', cpuChannelId: auth.cpuChannelId })
      if (detach) f.host.disconnectCpuFramePort()
      f.advance(4000); f.emit({ type: 'state', state: { alive: true } }); f.advance(1002)
      if (detach) assert.doesNotThrow(f.host.inspect); else assert.throws(f.host.inspect, /CPU/)
      f.host.destroy()
    }
  })
  test(`${platform}: CPU rejects pixels leaking through the metadata channel`, t => {
    const f = fixture('cpu', undefined, platform); t.after(f.host.destroy); f.emit({ type: 'ready' })
    f.host.connectCpuFramePort(f.contents, cpuBinding)
    const { cpuChannelId } = f.deliveries[0].value as { cpuChannelId: string }
    f.emit({ type: 'frame', frame: { sequence: 1, width: 1, height: 1, stride: 64, size: 64, cpuChannelId, pixels: new Uint8Array(64) } })
    assert.throws(f.host.inspect, /CPU/)
  })
}

test('cover pixels go only to the pending request and never to host diagnostics', async t => {
  const f = fixture()
  t.after(f.host.destroy)
  f.emit({ type: 'ready' })
  const capture = f.host.captureCover()
  const state = { alive: true, coverId: 1, coverPixels: Uint8Array.of(1, 2, 3) }
  f.emit({ type: 'state', state })
  assert.deepEqual(await capture, Buffer.from([1, 2, 3]))
  assert.equal('coverPixels' in f.host.inspect(), false)
  assert.equal('coverId' in f.host.state(), false)
  const cancelled = f.host.captureCover()
  f.host.destroy()
  await assert.rejects(cancelled)
})
