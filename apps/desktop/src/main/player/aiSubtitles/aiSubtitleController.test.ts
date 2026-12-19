import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import { structuredError } from '@shared/protocol/errors'
import type { NativePlayback } from '../nativePlayback'
import type { PlaybackSource } from '../playbackSource'
import { createAiSubtitleController } from './aiSubtitleController'
import { createAiRuntimeInstaller, type AiRuntimePaths } from '../../services/localModels/runtimeInstaller'
import { createOfflineSubtitleInference } from './offlineInference'
import type { SubtitleTasks } from './subtitleTasks'

async function until(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) { if (predicate()) return; await delay(5) }
  assert.fail('controller did not reach expected state')
}
async function fixture(options: Pick<Parameters<typeof createAiSubtitleController>[0], 'background' | 'savedFiles'> & {
  mode?: PlaybackSource['mode']; installed?: boolean
} = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-ai-controller-'))
  let playback = { sessionId: 'one', phase: 'playing', source: options.mode ?? 'remote', seekable: true, duration: 15, position: 0,
    tracks: [{ type: 'sub', id: 8, title: null, language: null, codec: null, channelCountHint: null, selected: true }] } as PlaybackSnapshot
  let audio: number | null = 1, closeCount = 0, recognizeCount = 0, translateCount = 0, selected = false, subtitleErrors = 0
  let failUpdate = false
  let asrVersion = 'asr-original', translationVersion = 'qwen-original'
  let leases = 0, finishClose = async (): Promise<void> => {}
  let finishUpdate = async (): Promise<void> => {}
  let finishRemoval = async (): Promise<void> => {}
  let prepareStream = async (index: number, _signal: AbortSignal) => ({ index, identity: `audio-${index}` })
  let finishRecognition = async (signal: AbortSignal): Promise<void> => { await delay(5, undefined, { signal }) }
  let acquire = async (): Promise<void> => {}
  let installed = async () => options.installed ?? true, runtimeChanged = (): void => {}
  const updates: Array<{ filename: string; select: boolean }> = [], removals: Array<number | null> = []
  const logs: string[] = []
  const source: PlaybackSource = { target: { libraryId: 1, videoId: 1, resourceId: 1 }, mode: options.mode ?? 'remote',
    locator: 'https://fixture.invalid/grant?secret=original', identityKey: 'fixture', revision: 'one', resumeKey: 'one', title: 'fixture' }
  const native: NativePlayback = { create: () => {}, load: () => {}, command: () => {}, read: () => ({ alive: true }),
    viewport: () => {}, render: () => {}, addSubtitle: () => {}, destroy: () => {},
    selectedAudioStream: () => audio, generatedSubtitleSelected: () => selected,
    subtitleCommandErrors: () => subtitleErrors,
    updateGeneratedSubtitle: async (filename: string, select: boolean) => {
      updates.push({ filename, select })
      if (select) {
        selected = true
        playback = { ...playback, tracks: [{ type: 'sub', id: 9, title: 'AI', language: null, codec: null, channelCountHint: null, selected: true }] }
      }
      await finishUpdate()
      if (failUpdate) { failUpdate = false; subtitleErrors++; throw new Error('fixture generated subtitle failure') }
    },
    removeGeneratedSubtitle: async (_: string, restore: number | null) => {
      await finishRemoval()
      removals.push(restore); selected = false
      playback = { ...playback, tracks: [{ type: 'sub', id: 8, title: null, language: null, codec: null, channelCountHint: null, selected: restore === 8 }] }
    }
  }
  const base = createAiRuntimeInstaller(path.join(root, 'models'))
  const runtime = { ...base, installed: () => installed(), paths: () => ({ ...base.paths(), asrVersion, translationVersion }) }
  let resolve = async (value: PlaybackSource) => ({ ...value, locator: 'https://fixture.invalid/grant?secret=renewed' })
  const controller = createAiSubtitleController({ root, runtime, native, playback: () => playback,
    background: options.background, savedFiles: options.savedFiles,
    source: id => ({ ...source, resumeKey: id }), resolve: value => resolve(value), changed: () => {}, exportFile: async () => {},
    openLog: async content => { logs.push(content) },
    acquireRuntime: async () => { await acquire(); leases++; return () => { leases-- } },
    onRuntimeChanged: listener => { runtimeChanged = listener; return () => { runtimeChanged = () => {} } },
    inference: ((paths: AiRuntimePaths) => ({
      probe: async (_: string, index: number, signal: AbortSignal) => prepareStream(index, signal),
      recognize: async (locator: string, index: number, start: number, end: number, signal: AbortSignal) => {
        assert.ok(locator.includes('renewed')); recognizeCount++
        await finishRecognition(signal)
        return [{ start, end, japanese: `音轨${index}` }]
      },
      translate: async cues => { translateCount++; return cues.map(cue => ({ ...cue, chinese: `译文-${paths.translationVersion}` })) },
      translateText: async () => '译文',
      close: async () => { closeCount++; await finishClose() }
    })) as typeof createOfflineSubtitleInference
  })
  return { controller, root, updates, removals, logs, setAudio: (value: number | null) => { audio = value },
    setSession: (sessionId = 'two') => { playback = { ...playback, sessionId } },
    setResolve: (value: typeof resolve) => { resolve = value }, tick: () => controller.tick(playback),
    recognizes: () => recognizeCount, translations: () => translateCount, closes: () => closeCount,
    failSubtitleCommand: () => { failUpdate = true }, failManualSubtitleCommand: () => { subtitleErrors++ }, playback: () => playback,
    setInstalled: (read: typeof installed) => { installed = read }, runtimeChanged: () => runtimeChanged(),
    setVersions: (asr: string, translation: string) => { asrVersion = asr; translationVersion = translation },
    leases: () => leases, setClose: (value: typeof finishClose) => { finishClose = value },
    setUpdate: (value: typeof finishUpdate) => { finishUpdate = value },
    setRemoval: (value: typeof finishRemoval) => { finishRemoval = value },
    setProbe: (value: typeof prepareStream) => { prepareStream = value },
    setRecognition: (value: typeof finishRecognition) => { finishRecognition = value },
    setAcquire: (value: typeof acquire) => { acquire = value },
    setDuration: (duration: number) => { playback = { ...playback, duration } },
    cleanup: async () => { await controller.close(); await fs.rm(root, { recursive: true, force: true }) }
  }
}

function backgroundFixture(startForPlayback: SubtitleTasks['startForPlayback']): SubtitleTasks {
  return {
    startForPlayback, pauseRevision: 0, subscribe: () => () => {}, observe: () => {}
  } as unknown as SubtitleTasks
}

test('a disc change keeps AI enabled but waits for the new audio, resume choice and seek before attaching once', async t => {
  const calls: unknown[] = []
  const background = { ...backgroundFixture(async (source, audio, duration, _current, _signal, resumeThrough) => {
    calls.push([source.resumeKey, audio, duration, resumeThrough !== null])
    return source.resumeKey
  }), state: (id: string) => ({ job: { id, status: 'queued', recognizedSeconds: 4, duration: 15 }, cues: [] }) } as unknown as SubtitleTasks
  const f = await fixture({ background })
  t.after(f.cleanup)
  await f.controller.command('one', { action: 'start' })
  assert.equal(f.controller.snapshot().taskId, 'one')
  // The outgoing decoder may lose its audio track before the next source resolves.
  f.playback().phase = 'ended'
  f.playback().switchingDisc = true
  f.setAudio(null)
  f.tick()
  assert.equal(f.controller.snapshot().enabled, true)
  const cleanup = f.controller.stop('two')
  f.setSession()
  f.playback().switchingDisc = false
  f.playback().phase = 'opening'
  f.tick()
  await cleanup
  const waiting = f.controller.snapshot()
  assert.equal(waiting.sessionId, 'two')
  assert.equal(waiting.enabled, true)
  assert.equal(waiting.phase, 'preparing')
  assert.equal(waiting.taskId, undefined)
  assert.equal(waiting.recognizedSeconds, 0)
  f.playback().phase = 'paused'
  f.playback().resumePosition = 10
  f.tick()
  f.playback().resumePosition = null
  f.playback().seeking = true
  f.tick()
  await delay(0)
  assert.deepEqual(calls, [['one', 1, 15, true]])
  f.setAudio(3); f.setDuration(40)
  f.playback().seeking = false
  f.tick(); f.tick()
  await until(() => f.controller.snapshot().taskId === 'two')
  f.tick()
  assert.deepEqual(calls, [['one', 1, 15, true], ['two', 3, 40, false]])
  await f.controller.stop()
  f.setSession('unrelated'); f.tick()
  assert.equal(f.controller.snapshot().enabled, false)
})

test('a paused task on the next disc turns AI off until the user explicitly switches it on', async t => {
  let paused = true
  const calls: string[] = []
  const background = { ...backgroundFixture(async (source, _audio, _duration, _current, _signal, resumeThrough) => {
    calls.push(source.resumeKey)
    if (source.resumeKey === 'two' && resumeThrough !== null) paused = false
    return source.resumeKey
  }), state: (id: string) => ({ job: { id, status: id === 'two' && paused ? 'paused' : 'queued' }, cues: [] }) } as unknown as SubtitleTasks
  const f = await fixture({ background })
  t.after(f.cleanup)
  await f.controller.command('one', { action: 'start' })
  await f.controller.stop('two')
  f.setSession(); f.tick()
  await until(() => calls.length === 2)
  f.tick(); await delay(0)
  assert.equal(f.controller.snapshot().enabled, false)
  assert.deepEqual(calls, ['one', 'two'])
  assert.equal((await f.controller.command('two', { action: 'start' })).taskId, 'two')
  assert.equal(paused, false)
})

test('rapid disc switches discard stale subtitle lookups and an explicit stop cancels continuation', async t => {
  let release!: (value: string | null) => void
  const pending = new Promise<string | null>(resolve => { release = resolve })
  const calls: string[] = []
  const background = backgroundFixture(async source => { calls.push(source.resumeKey); return pending })
  const f = await fixture({ background })
  t.after(f.cleanup)
  const start = f.controller.command('one', { action: 'start' })
  await until(() => calls.length === 1)
  await f.controller.stop('two')
  f.setSession(); f.tick()
  await until(() => calls.length === 2)
  await f.controller.stop('three')
  f.setSession('three')
  assert.equal(f.controller.snapshot().enabled, true)
  await f.controller.command('three', { action: 'stop' })
  release('old-job'); await start
  f.tick()
  await f.controller.stop('four')
  f.setSession('four'); f.tick()
  await delay(0)
  assert.equal(f.controller.snapshot().enabled, false)
  assert.deepEqual(calls, ['one', 'two'])
})

test('an unavailable new disc keeps the switch on and retries only when requested', async t => {
  let calls = 0
  const background = { ...backgroundFixture(async source => {
    if (++calls === 2) throw new Error('queue unavailable')
    return source.resumeKey
  }), state: (id: string) => ({ job: { id, status: 'queued' }, cues: [] }) } as unknown as SubtitleTasks
  const f = await fixture({ background })
  t.after(f.cleanup)
  await f.controller.command('one', { action: 'start' })
  await f.controller.stop('two')
  f.setSession(); f.tick()
  await until(() => f.controller.snapshot().phase === 'error')
  assert.equal(f.controller.snapshot().enabled, true)
  assert.equal(f.controller.snapshot().error, 'queue unavailable')
  f.tick(); await delay(0)
  assert.equal(calls, 2)
  await f.controller.command('two', { action: 'retry' })
  f.tick()
  await until(() => f.controller.snapshot().taskId === 'two')
  assert.equal(calls, 3)
})

test('STRM selects the saved sidecar first even without installed models and restores the prior track', async t => {
  const file = { file: 'video.zh-ja.ai.ass', output: 'bilingual' as const }
  const selection = { ...file, track: 20, previous: 8 }
  const selected: unknown[] = [], restored: unknown[] = []
  const f = await fixture({ mode: 'strm', installed: false,
    background: backgroundFixture(async () => assert.fail('saved file must take precedence over the queue')),
    savedFiles: {
      refresh: async () => {}, savedAiSubtitle: () => file,
      selectSavedAiSubtitle: async (id, saved) => { selected.push([id, saved]); return selection },
      restoreSavedAiSubtitle: (id, saved) => { restored.push([id, saved]) }
    }
  })
  t.after(f.cleanup)
  f.tick()
  assert.deepEqual(f.controller.snapshot().savedSubtitle, { output: 'bilingual', active: false })
  const active = await f.controller.command('one', { action: 'start' })
  assert.equal(active.enabled, true)
  assert.equal(active.installed, false)
  assert.deepEqual(active.savedSubtitle, { output: 'bilingual', active: true })
  assert.deepEqual(selected, [['one', file]])
  assert.equal((await f.controller.command('one', { action: 'stop' })).enabled, false)
  assert.deepEqual(restored, [['one', selection]])
  assert.equal(f.recognizes(), 0)
})

test('STRM resumes a paused task and switching off its display leaves it queued', async t => {
  let status = 'paused'
  const background = { ...backgroundFixture(async (source, audio, _duration, _current, _signal, resumeThrough) => {
    if (resumeThrough !== null) status = 'queued'
    assert.equal(source.mode, 'strm'); assert.equal(audio, 1); return 'existing'
  }), state: () => ({ job: { id: 'existing', status, duration: 15, output: 'japanese' },
    cues: [{ start: 0, end: 3, japanese: '既存の字幕' }] }) } as unknown as SubtitleTasks
  const f = await fixture({ mode: 'strm', background })
  t.after(f.cleanup)
  const active = await f.controller.command('one', { action: 'start' })
  assert.equal(active.taskId, 'existing')
  assert.equal(active.taskStatus, 'queued')
  await until(() => f.updates.some(update => update.select))
  assert.equal((await f.controller.command('one', { action: 'stop' })).enabled, false)
  assert.deepEqual(f.removals, [8])
  assert.equal(background.state('existing')?.job.status, 'queued')
  assert.equal(f.recognizes(), 0)
})

for (const mode of ['local', 'strm', 'remote'] as const) {
  test(`${mode} playback subscribes to the device queue for new subtitles`, async t => {
    let calls = 0
    const background = { ...backgroundFixture(async (source, audio, duration, current) => {
      assert.equal(source.mode, mode); assert.equal(audio, 1); assert.equal(duration, 15); assert.equal(current(), true)
      calls++; return 'queued'
    }), state: () => ({ job: { id: 'queued', status: 'queued', duration: 15, output: 'bilingual' }, cues: [] }) } as unknown as SubtitleTasks
    const f = await fixture({ mode, background })
    t.after(f.cleanup)
    assert.equal((await f.controller.command('one', { action: 'start' })).taskId, 'queued')
    assert.equal((await f.controller.command('one', { action: 'start' })).taskId, 'queued')
    assert.equal(calls, 1)
    assert.equal(f.recognizes(), 0)
  })
}

test('direct streams use live inference without a directory-backed subtitle job', async t => {
  let lookups = 0
  const f = await fixture({ mode: 'direct', background: backgroundFixture(async () => { lookups++; return null }) })
  t.after(f.cleanup)
  assert.equal((await f.controller.command('one', { action: 'start' })).enabled, true)
  await until(() => f.recognizes() > 0)
  assert.equal(lookups, 0)
  assert.equal(f.controller.snapshot().taskId, undefined)
})

test('old business packages without subtitle storage can still use live inference', async t => {
  const background = backgroundFixture(async () => { throw structuredError('UNSUPPORTED_CAPABILITY', '旧业务包尚不支持字幕存储') })
  const f = await fixture({ mode: 'remote', background })
  t.after(f.cleanup)
  assert.equal((await f.controller.command('one', { action: 'start' })).enabled, true)
  await until(() => f.recognizes() > 0)
})

test('a device queue failure is reported without starting a parallel inference task', async t => {
  const f = await fixture({ mode: 'strm', background: backgroundFixture(async () => { throw new Error('queue unavailable') }) })
  t.after(f.cleanup)
  await assert.rejects(f.controller.command('one', { action: 'start' }), /queue unavailable/)
  assert.equal(f.recognizes(), 0)
})

test('stopping STRM while a task lookup is pending prevents attachment and fallback', async t => {
  let release!: (value: string | null) => void
  let entered = false
  const lookup = new Promise<string | null>(resolve => { release = resolve })
  const f = await fixture({ mode: 'strm', background: backgroundFixture(async () => { entered = true; return lookup }) })
  t.after(f.cleanup)
  const starting = f.controller.command('one', { action: 'start' })
  try {
    await until(() => entered)
    await f.controller.command('one', { action: 'stop' })
  } finally { release(null); await starting }
  assert.equal(f.controller.snapshot().enabled, false)
  assert.equal(f.recognizes(), 0)
})

test('stopping STRM before initialization completes cancels the saved-subtitle lookup', async t => {
  let release!: (value: boolean) => void
  let initializing = false, lookups = 0
  const installed = new Promise<boolean>(resolve => { release = resolve })
  const f = await fixture({ mode: 'strm', background: backgroundFixture(async () => { lookups++; return null }) })
  f.setInstalled(async () => { initializing = true; return installed })
  t.after(f.cleanup)
  const starting = f.controller.command('one', { action: 'start' })
  try {
    await until(() => initializing)
    assert.equal((await f.controller.command('one', { action: 'stop' })).enabled, false)
  } finally { release(true); await starting }
  assert.equal(lookups, 0)
  assert.equal(f.recognizes(), 0)
})

test('changing audio during preparation cancels the old probe and starts the latest stream', async () => {
  const f = await fixture()
  let oldSignal: AbortSignal | null = null
  let release!: () => void
  f.setProbe(async (index, signal) => {
    if (index === 1) {
      oldSignal = signal
      await new Promise<void>(resolve => { release = resolve; signal.addEventListener('abort', resolve.bind(null, undefined), { once: true }) })
      signal.throwIfAborted()
    }
    return { index, identity: `audio-${index}` }
  })
  let starting: Promise<unknown> | undefined
  try {
    starting = f.controller.command('one', { action: 'start' })
    await until(() => oldSignal !== null)
    f.setAudio(2); f.tick()
    await delay(20)
    assert.equal(oldSignal!.aborted, true, 'preparing must not suppress an audio-track restart')
    await until(() => f.recognizes() === 1 && f.controller.snapshot().translatedSeconds === 15)
    // Scheduler completion precedes the async ASS write/player publication.
    await until(() => f.updates.length > 0)
    assert.match(await fs.readFile(f.updates.at(-1)!.filename, 'utf8'), /音轨2/)
  } finally { release?.(); await starting; await f.cleanup() }
})

test('stopping preserves the ASS file until native removal completes', async () => {
  const f = await fixture()
  let release!: () => void, removing = false
  f.setRemoval(() => new Promise<void>(resolve => { removing = true; release = resolve }))
  let stopped: Promise<unknown> | undefined
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.updates.length > 0)
    const filename = f.updates[0].filename
    stopped = f.controller.command('one', { action: 'stop' })
    await until(() => removing)
    assert.equal(await fs.access(filename).then(() => true, () => false), true)
    assert.equal(f.leases(), 1)
    release(); await stopped
    assert.equal(await fs.access(filename).then(() => true, () => false), false)
    assert.equal(f.leases(), 0)
  } finally { release?.(); await stopped; await f.cleanup() }
})

test('translator cleanup failure still removes display files and releases the model lease', async () => {
  const f = await fixture()
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.updates.length > 0)
    const filename = f.updates[0].filename
    f.setClose(async () => { throw new Error('fixture translator cleanup failure') })
    await f.controller.command('one', { action: 'stop' })
    assert.equal(f.leases(), 0)
    assert.deepEqual(f.removals, [8])
    assert.equal(await fs.access(filename).then(() => true, () => false), false)
  } finally { await f.cleanup() }
})

test('starting during cache deletion waits until deletion has settled', async t => {
  const f = await fixture()
  const remove = fs.rm
  let release!: () => void, deleting = false
  const gate = new Promise<void>(resolve => { release = resolve })
  t.mock.method(fs, 'rm', async (filename: Parameters<typeof fs.rm>[0], options: Parameters<typeof fs.rm>[1]) => {
    if (options?.recursive && typeof filename === 'string' && filename.startsWith(path.join(f.root, 'cache') + path.sep)) { deleting = true; await gate }
    await remove(filename, options)
  })
  let cleared: Promise<unknown> | undefined, started: Promise<unknown> | undefined
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15)
    cleared = f.controller.command('one', { action: 'clear-cache' })
    await until(() => deleting)
    started = f.controller.command('one', { action: 'start' })
    await delay(20)
    assert.equal(f.leases(), 0)
    assert.equal(f.controller.snapshot().enabled, false)
    release(); await Promise.all([cleared, started])
    await until(() => f.recognizes() === 2 && f.controller.snapshot().translatedSeconds === 15)
  } finally { release(); await Promise.all([cleared, started]); await f.cleanup() }
})

test('stop aborts active recognition before waiting for translator shutdown', async () => {
  const f = await fixture()
  let signal: AbortSignal | null = null
  let releaseClose!: () => void
  f.setRecognition(async value => {
    signal = value
    await new Promise<void>(resolve => { value.addEventListener('abort', resolve.bind(null, undefined), { once: true }) })
    value.throwIfAborted()
  })
  f.setClose(() => new Promise<void>(resolve => { releaseClose = resolve }))
  let stopping: Promise<unknown> | undefined
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => signal !== null)
    stopping = f.controller.command('one', { action: 'stop' })
    await until(() => f.closes() === 1)
    assert.equal(signal!.aborted, true, 'recognition must be cancelled before any asynchronous cleanup wait')
  } finally { releaseClose?.(); await stopping; f.setClose(async () => {}); await f.cleanup() }
})

test('a playback replacement during runtime acquisition cannot start an old subtitle session', async () => {
  const f = await fixture()
  let release!: () => void, acquiring = false
  f.setAcquire(() => new Promise<void>(resolve => { acquiring = true; release = resolve }))
  try {
    const starting = f.controller.command('one', { action: 'start' }).catch(() => {})
    await until(() => acquiring)
    f.setSession(); release(); await starting
    assert.equal(f.controller.snapshot().enabled, false)
    assert.equal(f.leases(), 0)
    assert.equal(f.recognizes(), 0)
  } finally { release?.(); await f.cleanup() }
})

test('starting subtitles for a replacement playback does not wait for the next polling tick', async () => {
  const f = await fixture()
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15)
    f.setSession()
    await assert.rejects(f.controller.command('two', { action: 'clear-cache' }), /当前播放会话没有/)
    await f.controller.command('two', { action: 'start' })
    await until(() => f.controller.snapshot().sessionId === 'two' && f.controller.snapshot().translatedSeconds === 15)
    assert.equal(f.controller.snapshot().enabled, true)
    assert.equal(f.leases(), 1)
  } finally { await f.cleanup() }
})

test('retry during a pending display update is retained even when the document has not changed', async () => {
  const f = await fixture()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  f.setUpdate(() => pending)
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.updates.length === 1 && f.controller.snapshot().translatedSeconds === 15)
    await f.controller.command('one', { action: 'retry' })
    release()
    await until(() => f.updates.length > 1)
    assert.equal(f.updates.at(-1)!.select, true)
    assert.equal(f.recognizes(), 1)
  } finally { release?.(); await f.cleanup() }
})

test('pending native refresh coalesces later cues and display changes into the latest document', async () => {
  const f = await fixture()
  let release!: () => void
  const loading = new Promise<void>(resolve => { release = resolve })
  f.setDuration(90)
  f.setUpdate(() => loading)
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.updates.length === 1 && f.controller.snapshot().translatedSeconds === 90)
    await f.controller.command('one', { action: 'display', value: 'chinese' })
    await f.controller.command('one', { action: 'font-size', value: 54 })
    assert.equal(f.updates.length, 1, 'no new update while the native reader is still loading')
    release()
    await until(() => f.updates.length === 2)
    const document = await fs.readFile(f.updates[1].filename, 'utf8')
    assert.match(document, /0:01:30\.00/)
    assert.match(document, /译文-qwen-original/)
    assert.doesNotMatch(document, /音轨1/)
    assert.match(document, /,54,/)
    await delay(20)
    assert.equal(f.updates.length, 2, 'intermediate requests are coalesced rather than replayed')
    assert.equal(f.controller.snapshot().error, null)
  } finally { release(); await f.cleanup() }
})

test('stop waits for an in-flight native load before removing the generated subtitle', async () => {
  const f = await fixture()
  let release!: () => void
  f.setUpdate(() => new Promise<void>(resolve => { release = resolve }))
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.updates.length === 1)
    const stopped = f.controller.command('one', { action: 'stop' })
    await delay(20)
    assert.deepEqual(f.removals, [])
    release()
    await stopped
    assert.deepEqual(f.removals, [8])
    assert.equal(f.controller.snapshot().enabled, false)
  } finally { release?.(); await f.cleanup() }
})

test('logs remain readable after stopping but do not leak into another playback session', async () => {
  const f = await fixture()
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15)
    await f.controller.command('one', { action: 'stop' })
    await f.controller.command('one', { action: 'view-log' })
    assert.match(f.logs.at(-1)!, /开始 AI 字幕/)
    assert.doesNotMatch(f.logs.at(-1)!, /secret=|fixture.invalid/)
    f.setSession()
    await f.controller.command('two', { action: 'view-log' })
    assert.match(f.logs.at(-1)!, /暂无推理记录/)
    assert.doesNotMatch(f.logs.at(-1)!, /开始 AI 字幕/)
  } finally { await f.cleanup() }
})

test('incremental display preserves selection, restores original subtitles and reuses cache', async () => {
  const f = await fixture()
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15 && f.updates.length > 0)
    await f.controller.command('one', { action: 'display', value: 'japanese' })
    await until(() => f.updates.length >= 2)
    assert.equal(f.updates[0].select, true); assert.equal(f.updates.at(-1)?.select, false)
    const filename = f.updates[0].filename
    await f.controller.command('one', { action: 'stop' })
    assert.equal(f.removals[0], 8)
    assert.equal(await fs.access(filename).then(() => true, () => false), false)
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15)
    assert.equal(f.recognizes(), 1)
  } finally { await f.cleanup() }
})

test('an asynchronous subtitle command failure is reported and retried without stopping playback or recognition', async () => {
  const f = await fixture()
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15 && f.updates.length > 0)
    f.failSubtitleCommand()
    await f.controller.command('one', { action: 'font-size', value: 50 })
    await until(() => f.controller.snapshot().error !== null)
    assert.match(f.controller.snapshot().error!, /播放不受影响/)
    assert.equal(f.playback().phase, 'playing')
    assert.equal(f.controller.snapshot().enabled, true)
    const updates = f.updates.length
    await f.controller.command('one', { action: 'retry' })
    await until(() => f.updates.length > updates)
    assert.equal(f.recognizes(), 1)
    assert.equal(f.updates.at(-1)?.select, true)
  } finally { await f.cleanup() }
})

test('unrelated subtitle failures do not suspend AI display updates or resurrect warnings after stop', async () => {
  const f = await fixture()
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15)
    f.failManualSubtitleCommand(); f.tick()
    assert.equal(f.controller.snapshot().error, null)
    await f.controller.command('one', { action: 'stop' })
    assert.equal(f.controller.snapshot().error, null)
  } finally { await f.cleanup() }
})

test('a late runtime-read result cannot override a newer model selection or deletion event', async () => {
  const f = await fixture()
  try {
    await until(() => f.controller.snapshot().installed)
    let finish!: (value: boolean) => void
    f.setInstalled(() => new Promise(resolve => { finish = resolve })); f.runtimeChanged()
    f.setInstalled(async () => false); f.runtimeChanged()
    await until(() => !f.controller.snapshot().installed)
    finish(true); await delay(10)
    assert.equal(f.controller.snapshot().installed, false)
    f.setInstalled(async () => true); f.runtimeChanged()
    await until(() => f.controller.snapshot().installed)
  } finally { await f.cleanup() }
})

test('restarting after a precision switch retranslates without recognizing again unless the ASR weight changes', async () => {
  const f = await fixture()
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15)
    await f.controller.command('one', { action: 'stop' })
    f.setVersions('asr-original', 'qwen-new')
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15)
    assert.equal(f.recognizes(), 1)
    assert.equal(f.translations(), 2)
    await f.controller.command('one', { action: 'stop' })
    f.setVersions('asr-new', 'qwen-new')
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15)
    assert.equal(f.recognizes(), 2)
    assert.equal(f.translations(), 3)
  } finally { await f.cleanup() }
})

test('a session replaced during an ASS write does not drain stale documents before the next tick', async t => {
  const f = await fixture()
  const rename = fs.rename
  let writes = 0
  t.mock.method(fs, 'rename', async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
    await rename(from, to)
    if (typeof to === 'string' && to.startsWith(f.root) && to.endsWith('.ass')) {
      writes++
      if (writes === 1) f.setSession()
    }
  })
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => writes > 0)
    await delay(50)
    assert.equal(writes, 1, 'the old session must not keep rewriting ASS while waiting for a playback tick')
    assert.equal(f.updates.length, 0, 'a stale write must never update the new playback session')
    f.tick()
    await until(() => f.controller.snapshot().sessionId === null)
  } finally { await f.cleanup() }
})

test('audio changes invalidate current work and session replacement stops subtitles', async () => {
  const f = await fixture()
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15)
    f.setAudio(2); f.tick()
    await until(() => f.recognizes() === 2 && f.controller.snapshot().translatedSeconds === 15)
    f.setSession(); f.tick()
    await until(() => f.controller.snapshot().sessionId === null)
    assert.equal(f.controller.snapshot().enabled, false); assert.ok(f.closes() >= 2)
  } finally { await f.cleanup() }
})

test('stop during source preparation prevents late inference and subtitle publication', async () => {
  const f = await fixture()
  let release!: () => void
  f.setResolve(async value => { await new Promise<void>(resolve => { release = resolve }); return value })
  try {
    const start = f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().phase === 'preparing')
    await f.controller.command('one', { action: 'stop' }); release(); await start
    assert.equal(f.controller.snapshot().enabled, false); assert.equal(f.recognizes(), 0); assert.equal(f.updates.length, 0)
  } finally { await f.cleanup() }
})

test('rapid restart waits for the old shutdown and retains the new model lease and subtitle state', async () => {
  const f = await fixture()
  let releaseClose!: () => void
  try {
    await f.controller.command('one', { action: 'start' })
    await until(() => f.controller.snapshot().translatedSeconds === 15 && f.updates.length > 0)
    f.setClose(() => new Promise<void>(resolve => { releaseClose = resolve }))
    const oldFile = f.updates[0].filename
    const stop = f.controller.command('one', { action: 'stop' })
    await until(() => f.closes() === 1)
    const first = f.controller.command('one', { action: 'start' })
    const second = f.controller.command('one', { action: 'start' })
    await delay(20)
    assert.equal(f.leases(), 1)
    assert.equal(f.controller.snapshot().enabled, false)
    releaseClose()
    await Promise.all([stop, first, second])
    await until(() => f.controller.snapshot().translatedSeconds === 15 && f.updates.some(update => update.filename !== oldFile && update.select))
    assert.equal(f.controller.snapshot().sessionId, 'one')
    assert.equal(f.controller.snapshot().enabled, true)
    assert.equal(f.leases(), 1)
    assert.equal(f.removals.length, 1)
    assert.equal(f.recognizes(), 1)
    f.setClose(async () => {})
    await f.controller.command('one', { action: 'stop' })
    assert.deepEqual(f.removals, [8, 8], 'a restart during shutdown still restores the original subtitle track')
  } finally { releaseClose?.(); f.setClose(async () => {}); await f.cleanup() }
})
