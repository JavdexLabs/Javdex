import { IPC } from '@shared/ipc-channels'
import type { VideoNote } from '@shared/videoNotes'
import type { PlayResult } from '@shared/libraryTypes'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { test, type TestContext } from 'node:test'
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import type { CatalogBackend } from '../application/catalogBackend'
import { createPlaybackSession } from './playbackSession'
import { playbackCatalogKey } from './playbackSource'
import type { NativePlaybackState } from './nativePlayback'
import type { PlaybackSource } from './playbackSource'
import type { createAiSubtitleController } from './aiSubtitles/aiSubtitleController'
import type { BrowserWindow, WebContents } from 'electron'

const requireDependency = createRequire(import.meta.url)
const code = transpileModule(readFileSync(new URL('./desktopPlayback.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, esModuleInterop: true }
}).outputText

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function fixture(t: TestContext, renderPolling = true, platform: NodeJS.Platform = process.platform,
  startup: { args?: readonly string[]; gpuAvailable?: boolean; window?: BrowserWindow;
    retireSurface?: (contents: WebContents, surface: string) => Promise<void> } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'javdex-playback-start-'))
  const entered = deferred(), release = deferred(), finished = deferred()
  const removals: Array<{ catalog: string; videoId: number }> = []
  const released: PlaybackSource[] = []
  const timers = new Map<number, () => void>()
  let resolutions = 0, validations = 0, subtitleStops = 0
  let subtitleDependencies!: Parameters<typeof createAiSubtitleController>[0]
  let generation = 1
  const sessionEvents = new EventEmitter()
  const identity = { mode: 'remote' as const, catalogId: 'catalog-A', serverId: 'server-1' }
  let note: VideoNote | null = null, recent = 0
  const invoke = new Map<string, (command: unknown) => Promise<PlayResult>>()
  const backend = {
    queries: {
      getVideo: async ({ videoId }: { videoId: number }) => ({
        id: videoId, resources: [{ video_id: videoId, library_id: 1, id: videoId + 20,
          kind: 'local', locator: '/fixture.mp4', is_primary: 1, is_missing: 0 }]
      }),
      videoSelectionCards: async ({ entries }: { entries: Array<{ videoId: number }> }) =>
        entries.map(({ videoId }) => ({ id: videoId, title: 'Film ' + videoId }))
    },
    notes: { get: async ({ id }: { id: string }) => note?.id === id ? note : null },
    identity, mode: 'remote', get generation() { return generation },
    session: () => ({ state: 'available', writerEpoch: 1 }),
    onSessionChanged: (listener: () => void) => {
      sessionEvents.on('changed', listener)
      return () => { sessionEvents.off('changed', listener) }
    },
    playlists: {
      removeVideo: async ({ videoId }: { videoId: number }) => { removals.push({ catalog: identity.catalogId, videoId }) }
    }
  } as unknown as CatalogBackend
  const source = { target: { libraryId: 1, videoId: 7, resourceId: 9 }, title: 'Synthetic', mode: 'remote',
    locator: 'https://fixture.invalid/video', identityKey: playbackCatalogKey(backend), revision: '1', resumeKey: 'a'.repeat(64) }
  let raw: NativePlaybackState = { alive: true, loadedFiles: 1, pause: false, seekable: true, duration: 300, 'time-pos': 1, presentedFrames: 1 }
  let gpuCreates = 0, cpuCreates = 0
  const native = { renderPolling, create() { gpuCreates++ }, destroy() {}, command() {}, load() {}, read: () => ({ ...raw }), render() {}, viewport() {}, addSubtitle() {} }
  const cpu = { ...native, create() { cpuCreates++ } }
  let session!: ReturnType<typeof createPlaybackSession>
  const mocks: Record<string, unknown> = {
    './playbackRuntimePreload': { schedulePlaybackRuntimePreload: () => ({ beginPlayback() {}, settingsChanged() {}, dispose() {} }) },
    './playbackHostFactory': { preloadBuiltinPlaybackRuntime() {} },
    './windowsPlaybackInterop': { disposeWindowsPlaybackInterop() {} },
    './linuxPlaybackDevice': { waitForLinuxPlaybackCompositing: async () => {} },
    './macCpuShutdown': { retireMacCpuSurface: startup.retireSurface ?? (async () => {}) },
    electron: { app: { getPath: () => root, isHardwareAccelerationEnabled: () => startup.gpuAvailable ?? true }, dialog: {}, shell: {}, powerSaveBlocker: { start: () => 1, stop() {} }, powerMonitor: { on() {}, off() {} } },
    './libmpvPlayback': { builtinPlaybackAvailability: () => ({ available: true }), createLibmpvPlayback: (_window: unknown, selected?: string) => selected === 'software' ? cpu : native },
    './playbackSource': { playbackCatalogKey, createPlaybackSourceResolver: () => ({
      resolve: async (target: PlaybackSource['target']) => { resolutions++; return { ...structuredClone(source), target } },
      validate: async () => { validations++ }, release: (value: PlaybackSource) => { released.push(value) }
    }) },
    '../ipc/appContractAdapter': { appCommandAdapter: { register: invoke.set.bind(invoke) }, appEventAdapter: { send() {} } },
    '../desktop/windowNavigation': { navigateWindowHistory() {} },
    './aiSubtitles/aiSubtitleController': { createAiSubtitleController: (dependencies: typeof subtitleDependencies) => {
      subtitleDependencies = dependencies
      return { tick() {}, stop: async () => { subtitleStops++ }, close: async () => {}, snapshot() {}, command() {} }
    } },
    '../services/localModels/desktopLocalModels': { getLocalModels: () => ({ subtitleRuntime: () => ({}), acquireSubtitleRuntime() {}, onChanged() {} }) },
    './playbackSession': { createPlaybackSession: (dependencies: Parameters<typeof createPlaybackSession>[0]) => {
      const started = dependencies.started
      session = createPlaybackSession({ ...dependencies, started: async value => {
        try { await started(value) } finally { finished.resolve() }
      } })
      return session
    } }
  }
  const exports = {} as typeof import('./desktopPlayback')
  runInNewContext(code, { exports, Buffer, process: { ...process, platform, argv: [process.execPath, ...(startup.args ?? [])] }, console, performance,
    setInterval: (callback: () => void, ms: number) => { timers.set(ms, callback); return { ms, unref() {} } },
    clearInterval: (timer: { ms: number }) => timers.delete(timer.ms),
    require: (name: string) => Object.hasOwn(mocks, name) ? mocks[name] : requireDependency(name)
  }, { filename: 'desktopPlayback.ts' })
  const { open, forgetQueue, beginOpen } = exports.registerBuiltinPlayback(backend, () => startup.window ?? null, { read: async () => ({ resumePlayback: false, playbackVolume: 50 }) } as never,
    async () => { recent++; entered.resolve(); await release.promise })
  t.after(async () => { release.resolve(); await exports.disposeBuiltinPlayback(); rmSync(root, { recursive: true, force: true }) })
  return { invoke, forgetQueue, beginOpen, backend, setNote: (value: VideoNote) => { note = value }, recentCount: () => recent,
    advance: (seconds: number) => {
      raw = { ...raw, 'time-pos': seconds, presentedFrames: (raw.presentedFrames ?? 0) + 1 }
      session.tick()
    },
    removals, entered, release, finished, open, source, released, native, timers, snapshot: () => session.snapshot(), subtitles: () => subtitleDependencies,
    setSurface: (surface: string) => { raw = { ...raw, sharedTextureSurface: surface, presentedFrames: 0 } },
    control: (command: Parameters<typeof session.control>[1]) => session.control(session.snapshot()!.sessionId, command),
    windowClose: exports.handlePlaybackWindowClose,
    dispose: () => exports.disposeBuiltinPlayback(),
    notifySessionChange: () => sessionEvents.emit('changed'),
    resolutions: () => resolutions, validations: () => validations, subtitleStops: () => subtitleStops,
    creates: () => ({ gpu: gpuCreates, cpu: cpuCreates }),
    restore: () => { identity.catalogId = 'catalog-B'; generation++; exports.stopBuiltinPlayback() },
    start: async () => {
      assert.equal((await open(source.target)).ok, true)
      session.tick()
      raw = { ...raw, 'time-pos': 1.2, presentedFrames: 2 }
      session.tick()
      await entered.promise
    } }
}

test('window close stops expanded and fullscreen playback, but leaves docked playback and idle windows alone', async t => {
  const f = fixture(t)
  const passThrough = { preventDefault: () => assert.fail('ordinary close must reach window policy') }
  assert.equal(f.windowClose(passThrough), false)
  for (const presentation of ['expanded', 'fullscreen'] as const) {
    assert.ok((await f.open(f.source.target)).ok)
    f.control({ kind: 'presentation', value: 'docked' })
    assert.equal(f.windowClose(passThrough), false)
    assert.equal(f.snapshot()?.presentation, 'docked')
    f.control({ kind: 'presentation', value: presentation })
    let prevented = false
    assert.equal(f.windowClose({ preventDefault() {
      assert.equal(f.snapshot()?.presentation, presentation)
      prevented = true
    } }), true)
    assert.equal(prevented, true)
    assert.equal(f.snapshot(), null)
    assert.equal(f.windowClose(passThrough), false)
  }
  assert.equal(f.released.length, 2)
})

test('catalog notifications restore playback focus only for an active player in the foreground window', async t => {
  let focused = false, fullscreen = false, focusRequests = 0
  const window = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { focus: () => { focusRequests++ }, getZoomFactor: () => 1 }),
    isDestroyed: () => false, isFocused: () => focused, isFullScreen: () => fullscreen,
    setFullScreen: (value: boolean) => { fullscreen = value }, getContentSize: () => [1280, 720]
  }) as unknown as BrowserWindow
  const f = fixture(t, false, 'darwin', { window })
  focused = true
  f.notifySessionChange()
  assert.equal(focusRequests, 0, 'an idle player has no focus to restore')
  await f.open(f.source.target)
  f.control({ kind: 'presentation', value: 'fullscreen' })
  focused = false
  f.notifySessionChange()
  window.emit('leave-full-screen')
  assert.equal(f.snapshot(), null)
  assert.equal(focusRequests, 0, 'both cleanup and the late fullscreen event respect the background window')
  focused = true
  await f.open(f.source.target)
  f.control({ kind: 'stop' })
  assert.equal(focusRequests, 1)
})

test('macOS CPU shutdown stops playback and waits for the current renderer surface to retire', async t => {
  const retire = deferred(), calls: Array<{ contents: WebContents; surface: string }> = []
  t.after(() => retire.resolve())
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, focus() {}, getZoomFactor: () => 1 }) as unknown as WebContents
  const window = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false,
    isFocused: () => true, isFullScreen: () => false, setFullScreen() {}, getContentSize: () => [1280, 720] }) as unknown as BrowserWindow
  const f = fixture(t, false, 'darwin', { args: ['--javdex-cpu'], window,
    retireSurface: (received, surface) => { calls.push({ contents: received, surface }); return retire.promise } })
  assert.equal((await f.open(f.source.target)).ok, true)
  const surface = 'cpu:11111111-1111-4111-8111-111111111111'
  f.setSurface(surface); f.timers.get(200)!()
  assert.equal(f.snapshot()?.sharedTextureSurface, surface)
  let settled = false
  const pending = f.dispose().then(() => { settled = true })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(f.snapshot(), null, 'the producer is stopped before awaiting the renderer')
  assert.deepEqual(calls, [{ contents, surface }])
  assert.equal(settled, false, 'shutdown must wait for renderer retirement')
  retire.resolve(); await pending
})

for (const [platform, args, surface] of [
  ['darwin', [], '11111111-1111-4111-8111-111111111111'],
  ['win32', ['--javdex-cpu'], 'cpu:11111111-1111-4111-8111-111111111111'],
  ['linux', ['--javdex-cpu'], 'cpu:11111111-1111-4111-8111-111111111111']
] as const) test(`${platform} ${surface.startsWith('cpu:') ? 'CPU' : 'GPU'} shutdown does not use the Mac CPU retirement handshake`, async t => {
  const calls: string[] = []
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, focus() {}, getZoomFactor: () => 1 }) as unknown as WebContents
  const window = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false,
    isFocused: () => true, isFullScreen: () => false, setFullScreen() {}, getContentSize: () => [1280, 720], focusOnWebView() {} }) as unknown as BrowserWindow
  const f = fixture(t, false, platform, { args, window, retireSurface: async (_contents, token) => { calls.push(token) } })
  assert.equal((await f.open(f.source.target)).ok, true)
  f.setSurface(surface); f.timers.get(200)!()
  assert.equal(f.snapshot()?.sharedTextureSurface, surface)
  if (platform === 'darwin') f.native.read = () => {
    throw Object.assign(new Error('graphics failure'), { playbackFailureKind: 'graphics' })
  }
  await f.dispose()
  assert.deepEqual(calls, [])
  if (platform === 'darwin') assert.equal(f.creates().cpu, 0, 'quit must not start CPU recovery')
})

for (const [name, startup, expected] of [
  ['default', {}, 'gpu'],
  ['forced', { args: ['--javdex-cpu'] }, 'cpu'],
  ['disabled acceleration', { gpuAvailable: false }, 'cpu'],
  ['argument after --', { args: ['--', '--javdex-cpu'] }, 'gpu']
] as const) test(`macOS ${name} selects the correct backend through the production registration`, async t => {
  const f = fixture(t, false, 'darwin', startup)
  assert.equal((await f.open(f.source.target)).ok, true)
  f.timers.get(200)!()
  assert.equal(f.snapshot()!.info.playbackMode, expected)
  assert.deepEqual(f.creates(), { gpu: expected === 'gpu' ? 1 : 0, cpu: expected === 'cpu' ? 1 : 0 })
})

for (const platform of ['darwin', 'win32', 'linux'] as const)
  for (const flag of ['--javdex-software', '--javdex-startup-recovery=1'])
    test(`${platform}: ${flag} forces CPU through production playback registration`, async t => {
      const f = fixture(t, false, platform, { args: [flag] })
      assert.equal((await f.open(f.source.target)).ok, true)
      f.timers.get(200)!()
      assert.deepEqual(f.creates(), { gpu: 0, cpu: 1 })
      assert.equal(f.snapshot()!.info.playbackMode, 'cpu')
    })

test('macOS graphics failure recovers in CPU without requesting another authorization', async t => {
  const f = fixture(t, false, 'darwin')
  assert.equal((await f.open(f.source.target)).ok, true)
  f.timers.get(200)!()
  f.native.read = () => { throw Object.assign(new Error('macOS 共享视频帧消费失败'), { playbackFailureKind: 'graphics' }) }
  f.timers.get(200)!()
  assert.equal(f.snapshot()!.info.playbackMode, 'cpu')
  assert.equal(f.snapshot()!.info.playbackFallback, true)
  assert.equal(f.resolutions(), 1)
  assert.deepEqual(f.creates(), { gpu: 1, cpu: 1 })
})

test('macOS shutdown retires the CPU surface after automatic GPU recovery', async t => {
  const calls: string[] = []
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, focus() {}, getZoomFactor: () => 1 }) as unknown as WebContents
  const window = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false,
    isFocused: () => true, isFullScreen: () => false, setFullScreen() {}, getContentSize: () => [1280, 720] }) as unknown as BrowserWindow
  const f = fixture(t, false, 'darwin', { window, retireSurface: async (_contents, surface) => { calls.push(surface) } })
  assert.equal((await f.open(f.source.target)).ok, true)
  f.timers.get(200)!()
  const surface = 'cpu:11111111-1111-4111-8111-111111111111'
  f.setSurface(surface)
  f.native.read = () => { throw Object.assign(new Error('graphics failure'), { playbackFailureKind: 'graphics' }) }
  f.timers.get(200)!()
  f.timers.get(200)!()
  assert.equal(f.snapshot()?.info.playbackMode, 'cpu')
  assert.equal(f.snapshot()?.info.playbackFallback, true)
  assert.equal(f.snapshot()?.sharedTextureSurface, surface)
  await f.dispose()
  assert.deepEqual(calls, [surface])
})

test('macOS shutdown finds a CPU surface when recovery outruns the state sample', async t => {
  const calls: string[] = []
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, focus() {}, getZoomFactor: () => 1 }) as unknown as WebContents
  const window = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false,
    isFocused: () => true, isFullScreen: () => false, setFullScreen() {}, getContentSize: () => [1280, 720] }) as unknown as BrowserWindow
  const f = fixture(t, false, 'darwin', { window, retireSurface: async (_contents, surface) => { calls.push(surface) } })
  assert.equal((await f.open(f.source.target)).ok, true)
  f.setSurface('11111111-1111-4111-8111-111111111111'); f.timers.get(200)!()
  const cpuSurface = 'cpu:22222222-2222-4222-8222-222222222222'
  f.setSurface(cpuSurface)
  f.native.command = () => { throw Object.assign(new Error('graphics failure'), { playbackFailureKind: 'graphics' }) }
  f.control({ kind: 'pause', paused: true })
  assert.notEqual(f.snapshot()?.sharedTextureSurface, cpuSurface)
  await f.dispose()
  assert.deepEqual(calls, [cpuSurface])
})

test('self-driven native hosts omit the render poll but still publish controlled failures through state observation', async t => {
  // The self-driven host is macOS; Linux deliberately wraps its native hosts
  // in a polling fallback controller, independently of the test runner's OS.
  const f = fixture(t, false, 'darwin')
  assert.equal((await f.open(f.source.target)).ok, true)
  assert.equal(f.timers.has(16), false)
  assert.ok(f.timers.has(200))
  f.native.read = () => { throw Object.assign(new Error('private native state'), { code: 'PLAYBACK_RESTART_REQUIRED' }) }
  f.timers.get(200)!()
  assert.match(f.snapshot()!.error!, /重启应用/)
})

for (const interval of [16, 200]) {
  for (const restart of [false, true]) {
    test(`${interval}ms playback observer preserves restart-required failures without exposing native details: ${restart}`, async t => {
      const f = fixture(t)
      assert.equal((await f.open(f.source.target)).ok, true)
      const error = Object.assign(new Error('/private/movie.mp4?token=secret'), restart ? { code: 'PLAYBACK_RESTART_REQUIRED' } : {})
      if (interval === 16) f.native.render = () => { throw error }
      else f.native.read = () => { throw error }
      f.timers.get(interval)!()
      const state = f.snapshot()!
      assert.equal(state.phase, 'error')
      assert.equal(state.error!.includes('重启应用'), restart)
      assert.ok(!state.error!.includes('/private'))
      assert.ok(!state.error!.includes('secret'))
    })
  }
}

test('a restore during the recent history update cannot edit another catalog', { timeout: 5000 }, async t => {
  const f = fixture(t)
  await f.start()
  f.restore()
  f.release.resolve()
  await f.finished.promise
  assert.deepEqual(f.removals, [])
})

test('confirmed playback records recent history without editing shared playlists', { timeout: 5000 }, async t => {
  const f = fixture(t)
  await f.start()
  f.release.resolve()
  await f.finished.promise
  assert.equal(f.recentCount(), 1)
  assert.deepEqual(f.removals, [])
})

test('more than 128 subtitle chunks share the decoder grant and switching ends old subtitle ownership', async t => {
  const f = fixture(t)
  assert.equal((await f.open(f.source.target)).ok, true)
  for (let index = 0; index < 260; index++) {
    const resolved = await f.subtitles().resolve(f.source as PlaybackSource)
    assert.equal(resolved.locator, f.source.locator)
  }
  assert.equal(f.resolutions(), 1)
  assert.equal(f.validations(), 260, 'reuse must still verify resource and catalog identity')
  assert.equal(f.released.length, 0, 'subtitle reads cannot release the decoder route')
  assert.equal((await f.open({ ...f.source.target, resourceId: 10 })).ok, true)
  assert.equal(f.subtitleStops(), 1)
  assert.equal(f.released.length, 1)
  assert.equal(f.released[0].target.resourceId, 9)
})

test('clip boundary observation is short-lived and never substitutes a timer for the playback position', async t => {
  const f = fixture(t)
  const ref = { id: 'f612f873-c23b-47d8-8611-bcd8476bb641', revision: 3, generation: 4 }
  f.setNote({ ...ref, libraryId: 2, videoId: 8, resourceId: 12, startMs: 1000, endMs: 2000,
    status: 'available' } as VideoNote)
  const play = f.invoke.get(IPC.PLAYBACK_NOTES)!
  assert.equal((await play({ mode: 'queue', notes: [ref], catalogId: 'catalog-A' })).ok, true)
  f.advance(1)
  assert.equal(f.timers.has(40), false)
  f.advance(1.9)
  f.timers.get(40)!()
  assert.equal(f.snapshot()?.clip?.ended, false)
  f.advance(2)
  assert.equal(f.timers.has(40), false)
  assert.equal(f.snapshot()?.clip?.ended, true)
})

test('playback note IPC reads the original target from this catalog and never records a temporary view or edits shared lists', async t => {
  const f = fixture(t)
  const ref = { id: 'f612f873-c23b-47d8-8611-bcd8476bb641', revision: 3, generation: 4 }
  f.setNote({ ...ref, libraryId: 2, videoId: 8, resourceId: 12, startMs: 1000, endMs: 10000,
    status: 'available' } as VideoNote)
  const play = f.invoke.get(IPC.PLAYBACK_NOTES)!
  assert.ok(play)
  const command = { mode: 'once', notes: [ref], catalogId: 'catalog-A' }
  assert.equal((await play(command)).ok, true)
  f.advance(1)
  f.advance(1.1)
  f.advance(1.2)
  assert.equal(f.snapshot()?.target.resourceId, 12)
  assert.equal(f.snapshot()?.clip?.mode, 'once')
  assert.equal(f.recentCount(), 0)
  assert.deepEqual(f.removals, [])
  f.control({ kind: 'clip', action: 'continue' })
  f.advance(1.3)
  f.advance(1.4)
  assert.equal(f.recentCount(), 1)
  f.release.resolve()
  await f.finished.promise
  assert.deepEqual(f.removals, [])
  f.restore()
  assert.equal((await play(command)).ok, false)
  assert.equal(f.snapshot(), null)
})

test('stopping the player while a note request loads preferences cannot start another session', async t => {
  const f = fixture(t)
  const ref = { id: 'f612f873-c23b-47d8-8611-bcd8476bb641', revision: 3, generation: 4 }
  f.setNote({ ...ref, libraryId: 2, videoId: 8, resourceId: 12, startMs: 1000, endMs: 10000,
    status: 'available' } as VideoNote)
  assert.equal((await f.open(f.source.target)).ok, true)
  const opening = f.invoke.get(IPC.PLAYBACK_NOTES)!({ mode: 'once', notes: [ref], catalogId: 'catalog-A' })
  f.control({ kind: 'stop' })
  assert.equal((await opening).ok, false)
  assert.equal(f.snapshot(), null)
})

test('the desktop reports only a compact local queue after confirmed start, without locators or a repeated array', async t => {
  const f = fixture(t)
  const read = f.invoke.get(IPC.FILM_QUEUE_STATE) as unknown as () => Promise<import('@shared/desktop/filmQueue').FilmQueueState>
  assert.equal((await read()).total, 0)
  await f.start()
  const state = await read()
  assert.equal(state.total, 1)
  assert.equal(state.current?.videoId, 7)
  assert.equal(state.catalogId, 'catalog-A')
  assert.doesNotMatch(JSON.stringify(state), /locator|token|private|entries|server\.invalid/)
  f.advance(2)
  assert.equal((await read()).revision, state.revision)
})

test('next from desktop schedules once on this device and rejects a different catalog', async t => {
  const f = fixture(t)
  const enqueue = f.invoke.get(IPC.FILM_QUEUE_COMMAND)!
  const read = f.invoke.get(IPC.FILM_QUEUE_STATE) as unknown as () => Promise<import('@shared/desktop/filmQueue').FilmQueueState>
  const source = { kind: 'snapshot', entries: [{ videoId: 9, libraryId: 1 }] }
  const command = { action: 'schedule', selection: { source }, catalogId: 'catalog-A' }
  assert.equal((await enqueue({ ...command, catalogId: 'catalog-B' })).ok, false)
  assert.equal((await read()).total, 0)
  assert.ok((await enqueue(command)).ok)
  assert.ok((await enqueue(command)).ok)
  assert.equal((await read()).total, 1)
  assert.equal(f.snapshot(), null)
  assert.equal(f.recentCount(), 0)
})

test('queue commands expose the same ordered page, selected version and modes without interrupting playback', async t => {
  const f = fixture(t)
  const invoke = f.invoke.get(IPC.FILM_QUEUE_COMMAND)!
  const read = f.invoke.get(IPC.FILM_QUEUE_STATE) as unknown as () => Promise<import('@shared/desktop/filmQueue').FilmQueueState>
  const catalogId = 'catalog-A'
  const run = (command: object) => invoke({ catalogId, ...command })
  const page = f.invoke.get(IPC.FILM_QUEUE_PAGE) as unknown as (q: object) => Promise<import('@shared/desktop/filmQueue').FilmQueuePage>
  await f.start()
  const entries = [8, 9, 10].map(videoId => ({ videoId, libraryId: 1 }))
  await run({ action: 'schedule', selection: { source: { kind: 'snapshot', entries } } })
  assert.ok((await run({ action: 'mode', repeat: 'all' })).ok)
  assert.equal((await read()).repeat, 'all')
  await run({ action: 'move', videoIds: [10], beforeId: 8 })
  await run({ action: 'version', entry: { ...entries[1], resourceId: 100 } })
  await run({ action: 'remove', videoIds: [8] })
  const rows = await page({ catalogId, offset: 1 })
  assert.deepEqual(rows.items.map(item => [item.videoId, item.position, item.resourceId]), [[10, 2, undefined], [9, 3, 100]])
  assert.equal(rows.total, 3)
  assert.equal(f.snapshot()?.target.videoId, 7)
  await run({ action: 'clear' })
  assert.equal(f.snapshot(), null)
  assert.equal((await read()).total, 0)
})

test('explicit group, next, previous and picking an item address the same built-in session', async t => {
  const f = fixture(t)
  const invoke = f.invoke.get(IPC.FILM_QUEUE_COMMAND)!
  const run = async (action: string, extra = {}) => {
    const result = await invoke({ catalogId: 'catalog-A', action, ...extra })
    assert.ok(result.ok, JSON.stringify(result))
    f.advance(1)
    f.advance(1.3)
    return f.snapshot()?.target.videoId
  }
  const entries = [9, 7, 10].map(videoId => ({ videoId, libraryId: 1 }))
  assert.equal(await run('start', { selection: { source: { kind: 'snapshot', entries } } }), 9)
  assert.equal(await run('next'), 7)
  assert.equal(await run('previous'), 9)
  assert.equal(await run('pick', { videoId: 10 }), 10)
  assert.equal(await run('restart'), 9)
})

test('forgetting this remote identity stops playback and blocks queue edits until the required reconnect', async t => {
  const f = fixture(t)
  await f.start()
  const read = f.invoke.get(IPC.FILM_QUEUE_STATE) as unknown as () => Promise<import('@shared/desktop/filmQueue').FilmQueueState>
  f.forgetQueue({ mode: 'remote', serverId: 'server-2', catalogId: 'catalog-A' })
  assert.equal((await read()).total, 1)
  const catalogId = 'catalog-A'
  f.forgetQueue({ mode: 'remote', serverId: 'server-1', catalogId })
  assert.equal(f.snapshot(), null)
  const command = { action: 'schedule', selection: { source: { kind: 'snapshot', entries: [f.source.target] } }, catalogId }
  assert.equal((await f.invoke.get(IPC.FILM_QUEUE_COMMAND)!(command)).ok, false)
  assert.equal((await f.open(f.source.target)).ok, false)
  assert.equal((await read()).total, 0)
})

test('multi-select editing inside the queue follows visible order and can move a group including the first item to the front', async t => {
  const f = fixture(t)
  const invoke = f.invoke.get(IPC.FILM_QUEUE_COMMAND)!
  const run = async (command: object) => {
    assert.equal((await invoke({ catalogId: 'catalog-A', ...command })).ok, true)
    const page = f.invoke.get(IPC.FILM_QUEUE_PAGE) as unknown as (q: object) => Promise<import('@shared/desktop/filmQueue').FilmQueuePage>
    return (await page({ catalogId: 'catalog-A' })).items.map(item => item.videoId)
  }
  await f.start()
  const entries = [8, 9, 10].map(videoId => ({ videoId, libraryId: 1 }))
  await run({ action: 'schedule', selection: { source: { kind: 'snapshot', entries } } })
  await run({ action: 'move', videoIds: [8], beforeId: null })
  assert.deepEqual(await run({ action: 'playNext', videoIds: [8, 10] }), [7, 10, 8, 9])
  assert.deepEqual(await run({ action: 'move', videoIds: [9, 7], beforeId: 'start' }), [7, 9, 10, 8])
  assert.equal(f.snapshot()?.target.videoId, 7)
})

test('explicit queue playback supersedes a slow earlier card request before the card reaches the decoder', async t => {
  const f = fixture(t)
  const { createPlayerService } = await import('../services/playerService')
  const started = deferred(), pending = deferred()
  const service = createPlayerService({
    catalog: { ...f.backend, queries: { ...f.backend.queries, getResource: async () =>
      ({ id: 22, video_id: 2, library_id: 1, kind: 'local', locator: 'a.mp4' }) } } as unknown as CatalogBackend,
    beginOpen: f.beginOpen, openBuiltin: f.open,
    readPlayerPreference: async () => { started.resolve(); await pending.promise; return 'builtin' }
  })
  const slow = service.openResource(1, 22, 2)
  await started.promise
  const entries = [{ libraryId: 1, videoId: 9 }]
  const actual = await f.invoke.get(IPC.FILM_QUEUE_COMMAND)!({ catalogId: 'catalog-A', action: 'start',
    selection: { source: { kind: 'snapshot', entries } } })
  assert.equal(actual.ok, true)
  pending.resolve()
  assert.equal((await slow).ok, false)
  assert.equal(f.snapshot()?.target.videoId, 9)
})

test('Play Selected reports success only after real playback and cancellation leaves the selection available', async t => {
  const f = fixture(t)
  const invoke = f.invoke.get(IPC.FILM_QUEUE_COMMAND)!
  const entries = [9, 7, 10].map(videoId => ({ videoId, libraryId: 1 }))
  for (const outcome of ['cancel', 'start']) {
    let replied = false
    const pending = invoke({ action: 'start', catalogId: 'catalog-A',
      selection: { source: { kind: 'snapshot', entries }, selection: [10, 7] } })
      .then(result => { replied = true; return result })
    await new Promise<void>(done => setImmediate(done))
    assert.equal(f.snapshot()?.target.videoId, 7)
    assert.equal(replied, false, 'a successful native load is not proof of playback')
    if (outcome === 'cancel') f.control({ kind: 'stop' })
    else { f.advance(1); f.advance(1.25) }
    assert.equal((await pending).ok, outcome === 'start')
  }
})

test('waiting volume and mute apply to the next decoder without opening a player to adjust them', async t => {
  const f = fixture(t)
  const invoke = f.invoke.get(IPC.FILM_QUEUE_COMMAND)!
  const run = (command: object) => invoke({ catalogId: 'catalog-A', ...command })
  await run({ action: 'schedule', selection: { source: { kind: 'snapshot', entries: [{ videoId: 9, libraryId: 1 }] } } })
  await run({ action: 'audio', volume: 37, muted: true })
  assert.equal(f.snapshot(), null)
  await run({ action: 'pick', videoId: 9 })
  assert.equal(f.snapshot()?.volume, 37)
  assert.equal(f.snapshot()?.muted, true)
  assert.equal(f.snapshot()?.presentation, 'docked')
})
