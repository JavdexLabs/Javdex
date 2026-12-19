import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createSubtitleScheduler, type SubtitleSchedulerState } from './subtitleScheduler'
import { SubtitleStreamError } from './strmSubtitleSource'
import { SubtitleAudioError } from './subtitleAudioTimeline'
import type { SubtitleChunk } from './subtitleCache'

async function until(predicate: () => boolean): Promise<void> {
  for (let index = 0; index < 100; index++) { if (predicate()) return; await delay(5) }
  assert.fail('scheduler did not reach expected state')
}
test('seek cancels irrelevant inference and publishes only new priority results', async () => {
  const starts: number[] = [], states: SubtitleSchedulerState[] = []
  let active = 0, peak = 0, aborted = false
  const scheduler = createSubtitleScheduler(180, {
    read: async () => null, write: async () => {},
    recognize: async (start, end, signal) => {
      starts.push(start); active++; peak = Math.max(peak, active)
      try { await delay(start === 0 ? 500 : 1, undefined, { signal }); return [{ start, end, japanese: String(start) }] }
      catch (error) { aborted = true; throw error }
      finally { active-- }
    },
    translate: async cues => cues.map(cue => ({ ...cue, chinese: '译文' })), changed: state => states.push(state)
  })
  scheduler.start(); await until(() => starts.length === 1)
  scheduler.position(125); await until(() => starts.length > 1)
  assert.equal(aborted, true); assert.deepEqual(starts.slice(0, 2), [0, 120]); assert.equal(peak, 1)
  await scheduler.stop()
  assert.ok(!states.some(state => state.cues.some(cue => cue.japanese === '0')))
})
test('cached Japanese survives translation failure and retry never repeats recognition', async () => {
  let stored: SubtitleChunk | null = null, recognizes = 0, translations = 0
  const states: SubtitleSchedulerState[] = []
  const scheduler = createSubtitleScheduler(15, {
    read: async () => stored, write: async value => { stored = structuredClone(value) },
    recognize: async () => { recognizes++; return [{ start: 0, end: 2, japanese: 'こんにちは' }] },
    translate: async cues => { translations++; if (translations === 1) throw new Error('offline engine failure'); return cues.map(cue => ({ ...cue, chinese: '你好' })) },
    changed: state => states.push(state)
  })
  scheduler.start(); await until(() => states.at(-1)?.phase === 'error')
  assert.equal(states.at(-1)?.cues[0].japanese, 'こんにちは')
  assert.equal(states.at(-1)?.recognizedSeconds, 15)
  assert.equal(states.at(-1)?.recognizedUntil, 15)
  assert.equal(states.at(-1)?.translatedUntil, null)
  scheduler.retry(); await until(() => states.at(-1)?.translatedSeconds === 15)
  assert.equal(recognizes, 1); assert.equal(translations, 2); assert.equal(states.at(-1)?.error, null)
  await scheduler.stop()
})
test('complete cached chunks load without starting either model', async () => {
  const states: SubtitleSchedulerState[] = []
  const scheduler = createSubtitleScheduler(45, {
    read: async index => ({ index, translated: true, cues: [{ start: index * 30, end: index * 30 + 1, japanese: 'はい', chinese: '是' }] }),
    write: async () => assert.fail('complete cache must not be rewritten'),
    recognize: async () => assert.fail('must reuse recognition'), translate: async () => assert.fail('must reuse translation'),
    changed: state => states.push(state)
  })
  scheduler.position(35); scheduler.start(); await until(() => states.at(-1)?.translatedSeconds === 45)
  assert.equal(states.at(-1)?.cues[0].start, 30)
  assert.equal(states.at(-1)?.recognizedUntil, 45)
  assert.equal(states.at(-1)?.translatedUntil, 45)
  await scheduler.stop()
})

test('time endpoints follow the seek range and partial translation without bridging gaps', async () => {
  const states: SubtitleSchedulerState[] = []
  const scheduler = createSubtitleScheduler(95, {
    read: async () => null, write: async () => {},
    recognize: async (start, _end, signal) => {
      if (start !== 60) await delay(1000, undefined, { signal })
      return [{ start: start + 2, end: start + 4, japanese: 'はい' }, { start: start + 8, end: start + 10, japanese: '次' }]
    },
    translate: async (cues, signal, updated) => {
      await updated(cues.map((cue, index) => index === 0 ? { ...cue, chinese: '是' } : cue))
      await delay(1000, undefined, { signal })
      return cues
    }, changed: state => states.push(state)
  })
  scheduler.position(65); scheduler.start()
  try {
    await until(() => states.at(-1)?.translatedUntil === 64)
    assert.equal(states.at(-1)?.recognizedSeconds, 30)
    assert.equal(states.at(-1)?.recognizedUntil, 90)
    assert.equal(states.at(-1)?.translatedSeconds, 0)
    scheduler.position(5)
    assert.equal(states.at(-1)?.recognizedUntil, null)
    assert.equal(states.at(-1)?.translatedUntil, null)
    assert.equal(states.at(-1)?.recognizedSeconds, 30, 'cached work remains, but is not coverage at the new position')
  } finally { await scheduler.stop() }
})

test('stream failure stops further chunk requests until retry, preserving earlier results', async () => {
  const starts: number[] = []
  const states: SubtitleSchedulerState[] = []
  const scheduler = createSubtitleScheduler(120, {
    read: async () => null,
    write: async () => {},
    recognize: async start => {
      starts.push(start)
      if (starts.length === 2) throw new SubtitleStreamError('视频流访问被拒绝（HTTP 403）')
      return []
    },
    translate: async cues => cues,
    changed: state => states.push(state)
  }, false)
  scheduler.start()
  await until(() => !!states.at(-1)?.finished)
  assert.deepEqual(starts, [0, 30])
  assert.match(states.at(-1)!.error!, /403/)
  scheduler.retry()
  await until(() => states.at(-1)?.recognizedSeconds === 120)
  assert.deepEqual(starts, [0, 30, 30, 60, 90])
  await scheduler.stop()
})

test('only isolated audio failures with usable cues qualify for partial delivery', async () => {
  for (const mode of ['gaps', 'silence', 'stream', 'legacy'] as const) {
    const written: number[] = []
    let state: SubtitleSchedulerState | undefined
    const scheduler = createSubtitleScheduler(95, {
      allowPartialAudio: mode !== 'legacy',
      read: async () => null,
      write: async chunk => { written.push(chunk.index) },
      recognize: async start => {
        if (start === 0 || start === 60) throw new SubtitleAudioError('incomplete')
        if (start === 90 && mode === 'stream') throw new SubtitleStreamError('HTTP 403')
        return mode === 'silence' ? [] : [{ start, end: start + 1, japanese: 'はい' }]
      },
      translate: async cues => cues, changed: value => { state = value }
    }, false)
    scheduler.start()
    await until(() => !!state?.finished)
    await scheduler.stop()
    assert.deepEqual(written, mode === 'stream' ? [1] : [1, 3])
    if (mode === 'gaps') {
      assert.equal(state!.phase, 'ready')
      assert.equal(state!.error, null)
      assert.deepEqual(state!.missingAudio, [0, 2])
      assert.equal(state!.recognizedSeconds, 35)
    } else {
      assert.equal(state!.phase, 'error')
      assert.equal(state!.missingAudio, undefined)
    }
  }
})

test('failure details distinguish recognition and checkpoint writes without exposing raw errors', async () => {
  for (const failure of ['recognize', 'partial', 'final'] as const) {
    const states: SubtitleSchedulerState[] = []
    const fail = () => { throw new Error('https://private.invalid/?signature=secret') }
    let writes = 0
    const scheduler = createSubtitleScheduler(32.2, {
      read: async index => index === 0 ? { index, translated: true, cues: [] } : null,
      write: async () => { if (++writes === (failure === 'partial' ? 2 : 3)) fail() },
      recognize: async () => { if (failure === 'recognize') fail(); return [{ start: 30, end: 31, japanese: 'はい' }] },
      translate: async (cues, _signal, update) => { await update(cues); return cues },
      changed: state => states.push(state)
    })
    scheduler.start()
    await until(() => !!states.at(-1)?.finished)
    const last = states.at(-1)!
    assert.equal(last.phase, 'error')
    assert.match(last.error!, /00:00:30–00:00:33.*1\/2 段/)
    assert.match(last.error!, failure === 'recognize' ? /语音识别失败/ : /保存字幕分段失败/)
    assert.doesNotMatch(last.error!, /private|secret/)
    await scheduler.stop()
  }
})
