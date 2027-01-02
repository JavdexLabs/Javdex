import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { PlaybackRenderMode } from '@shared/desktop/playback'
import type { NativePlayback, NativePlaybackState } from './nativePlayback'
import { createPlaybackEngine } from './playbackEngine'
import { graphicsPlaybackFailure } from './playbackGraphicsFailure'

function producer() {
  const calls: string[] = []
  let failure: Error | undefined
  const state: NativePlaybackState = { alive: true, loadedFiles: 1, seekable: true, pause: false, 'time-pos': 0 }
  const native: NativePlayback = {
    create() { calls.push('create'); if (failure) throw failure; state.alive = true },
    load() { calls.push('load'); if (failure) throw failure },
    command(value) { if (value.kind === 'seek') state['time-pos'] = value.seconds; if (value.kind === 'pause') state.pause = value.paused },
    read() { if (failure) throw failure; return { ...state } },
    viewport() {}, render() {}, addSubtitle(file) { calls.push(`add:${file}`) }, async removeSubtitleFile(file) { calls.push(`remove:${file}`) }, destroy() { calls.push('destroy'); state.alive = false }
  }
  return { native, calls, state, fail: (value?: Error) => { failure = value } }
}

describe('shared playback modes', () => {
  test('the hidden producer stays paused and takes over only after teardown, retaining CPU recovery', () => {
    const gpu = producer(), cpu = producer(), next = producer()
    const loads: unknown[] = []
    next.native.load = (locator, options) => { loads.push([locator, options]); next.state.pause = options?.paused }
    const engine = createPlaybackEngine(gpu.native, cpu.native, {
      mode: () => 'auto', gpuAvailable: () => true, standby: () => next.native
    }, 'darwin')
    engine.create()
    engine.load('first')
    const prepared = engine.preloadClip!('second', 7140)!
    assert.deepEqual(loads, [['second', { paused: true, startMs: 7140 }]])
    assert.equal(engine.read().pause, false)
    engine.destroy()
    assert.equal(prepared.activate()?.pause, true)
    assert.equal(engine.read().playbackMode, 'gpu')
    assert.deepEqual(next.calls, ['create'])
    next.fail(graphicsPlaybackFailure('FRAME_RENDER_FAILED'))
    assert.equal(engine.read().playbackMode, 'cpu')
    assert.deepEqual(cpu.calls, ['create', 'load'])
    engine.destroy()
  })

  test('a failed preparation or changed renderer never affects the active producer or its fallback status', () => {
    const gpu = producer(), cpu = producer(), next = producer()
    let mode: PlaybackRenderMode = 'auto'
    const engine = createPlaybackEngine(gpu.native, cpu.native, {
      mode: () => mode, gpuAvailable: () => true, standby: () => next.native
    }, 'linux')
    engine.create()
    next.fail(graphicsPlaybackFailure('FRAME_RENDER_FAILED'))
    assert.equal(engine.preloadClip!('next', 1000), undefined)
    assert.equal(engine.read().playbackMode, 'gpu')
    next.fail()
    const prepared = engine.preloadClip!('next', 1000)!
    next.state.pause = true
    engine.destroy()
    mode = 'cpu'
    assert.equal(prepared.activate(), undefined)
    prepared.dispose()
    engine.create()
    assert.equal(engine.read().playbackMode, 'cpu')
    assert.equal(engine.read().playbackFallback, false)
    assert.deepEqual(next.calls, ['create', 'destroy', 'create', 'load', 'destroy'])
    engine.destroy()
  })
  function fixture(initial: PlaybackRenderMode = 'auto', available = true) {
    const gpu = producer(), cpu = producer()
    let mode = initial
    // Both producers are injected. The platform argument only labels recovery logs.
    const engine = createPlaybackEngine(gpu.native, cpu.native, { mode: () => mode, gpuAvailable: () => available }, 'linux')
    return { gpu, cpu, engine, mode: (value: PlaybackRenderMode) => { mode = value } }
  }
  test('CPU mode bypasses GPU and is reported as a manual choice', () => {
    const { engine, gpu } = fixture('cpu', false)
    engine.create(); assert.equal(engine.read().playbackMode, 'cpu'); assert.equal(engine.read().playbackFallback, false)
    assert.equal(gpu.calls.length, 0); engine.destroy()
  })
  test('choosing CPU after automatic recovery clears only the displayed fallback state', () => {
    const f = fixture(); f.gpu.fail(graphicsPlaybackFailure('TEXTURE_IMPORT_FAILED'))
    f.engine.create(); assert.equal(f.engine.read().playbackFallback, true); f.engine.destroy()
    f.gpu.fail(); f.mode('cpu'); f.engine.create()
    assert.equal(f.engine.read().playbackMode, 'cpu')
    assert.equal(f.engine.read().playbackFallback, false)
    assert.equal(f.engine.read().playbackFallbackReason, undefined)
    f.engine.destroy(); f.mode('auto'); f.engine.create()
    assert.equal(f.engine.read().playbackFallback, true, 'automatic mode retains the earlier graphics failure until explicit GPU retry')
    f.engine.destroy()
  })
  test('explicit GPU mode fails without silently loading CPU', () => {
    const { engine, gpu, cpu } = fixture('gpu')
    const failure = graphicsPlaybackFailure('FRAME_RENDER_FAILED')
    gpu.fail(failure)
    assert.throws(() => engine.create(), error => error === failure); assert.equal(cpu.calls.length, 0); engine.destroy()
    const disabled = fixture('gpu', false)
    assert.throws(() => disabled.engine.create()); assert.equal(disabled.cpu.calls.length, 0); disabled.engine.destroy()
  })
  test('GPU load failure loads its authorized CPU replacement exactly once', () => {
    const { engine, gpu, cpu } = fixture(); engine.create(); gpu.fail(graphicsPlaybackFailure('FRAME_RENDER_FAILED'))
    engine.load('/synthetic.mkv', { paused: false })
    assert.equal(cpu.calls.filter(value => value === 'load').length, 1); engine.destroy()
  })
  test('deleted sidecars are unloaded and omitted from graphics recovery', async () => {
    const { engine, gpu, cpu } = fixture()
    engine.create()
    engine.load('/synthetic.mkv')
    engine.addSubtitle('/keep.srt', false)
    engine.addSubtitle('/delete.srt')
    await engine.removeSubtitleFile!('/delete.srt')
    assert.ok(gpu.calls.includes('remove:/delete.srt'))
    gpu.fail(graphicsPlaybackFailure('FRAME_RENDER_FAILED'))
    assert.equal(engine.read().playbackMode, 'cpu')
    assert.ok(cpu.calls.includes('add:/keep.srt'))
    assert.ok(!cpu.calls.includes('add:/delete.srt'))
    engine.destroy()
  })
  test('structured page and media failures do not trigger graphics recovery', () => {
    const { engine, gpu, cpu } = fixture(); engine.create()
    gpu.fail(Object.assign(new Error('closed'), { playbackFailureKind: 'page', playbackFailureCode: 'RENDERER_REPLACED' }))
    assert.throws(() => engine.read()); assert.equal(cpu.calls.length, 0); engine.destroy()
  })
  test('automatic recovery stays stable until an explicit GPU retry', () => {
    const f = fixture(); f.gpu.fail(graphicsPlaybackFailure('TEXTURE_IMPORT_FAILED'))
    f.engine.create(); f.engine.destroy(); f.gpu.fail()
    f.engine.create(); assert.equal(f.engine.read().playbackMode, 'cpu'); f.engine.destroy()
    f.mode('gpu'); f.engine.create(); assert.equal(f.engine.read().playbackMode, 'gpu'); f.engine.destroy()
  })
})
