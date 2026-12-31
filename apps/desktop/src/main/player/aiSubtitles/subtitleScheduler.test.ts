import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createSubtitleScheduler, type SubtitleSchedulerState } from './subtitleScheduler'
import { SubtitleStreamError, SubtitleStreamTimeout } from './strmSubtitleSource'
import { SubtitleAudioError } from './subtitleAudioTimeline'
import { SubtitleTranslationUnavailable } from './subtitleGaps'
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

test('only durable results with usable cues and no stream-wide error qualify for partial delivery', async () => {
  for (const mode of ['gaps', 'silence', 'stream', 'legacy'] as const) {
    const written: number[] = []
    let state: SubtitleSchedulerState | undefined
    const scheduler = createSubtitleScheduler(95, {
      durable: mode !== 'legacy',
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
      assert.deepEqual(state!.gaps?.audio, [0, 2])
      assert.equal(state!.recognizedSeconds, 35)
    } else {
      assert.equal(state!.phase, 'error')
      assert.equal(state!.gaps, undefined)
    }
  }
})

test('the recovery pass waits for later speech and retries each localized fault once', async () => {
  const started: number[] = [], states: SubtitleSchedulerState[] = []
  const scheduler = createSubtitleScheduler(155, {
    durable: true, read: async () => null, write: async () => {},
    recognize: async (start, end) => {
      started.push(start)
      if (start === 0 && started.length === 1) throw new SubtitleStreamTimeout('网络超时')
      if (start === 30) throw new Error('private path')
      if (start === 60) throw new SubtitleAudioError('extract')
      return [{ start, end, japanese: 'はい' }]
    },
    translate: async cues => {
      if (cues[0].start === 90) throw new Error('model offline')
      return cues.map(cue => ({ ...cue, chinese: '是' }))
    },
    changed: state => states.push(state)
  })
  scheduler.start()
  await until(() => !!states.at(-1)?.finished)
  const last = states.at(-1)!
  assert.equal(last.error, null)
  assert.equal(last.phase, 'ready')
  assert.ok(states.every(state => !state.error))
  assert.ok(states.some(state => state.recovery?.checked === 2 && state.recovery.pending === 2 && !state.recovery.repairing))
  assert.ok(states.some(state => state.recovery?.repairing && state.recovery.pending === 4 && state.recovery.total === 6))
  assert.equal(last.recovery, undefined)
  assert.deepEqual(started, [0, 30, 60, 90, 120, 150, 0, 30, 60])
  assert.deepEqual(last.gaps, { audio: [2], recognition: [1], incomplete: [], translation: [3] })
  assert.equal(last.recognizedSeconds, 95)
  assert.equal(last.translatedSeconds, 65)
  assert.equal(last.cues.find(cue => cue.start === 90)?.japanese, 'はい')
  assert.equal(last.cues.find(cue => cue.start === 150)?.chinese, '是')
  await scheduler.stop()
})

// Exercise faults before and after the playback position, including a short
// final chunk. A new scheduler gets only the checkpoints after a restart.
test('mixed chunk outcomes survive restart without losing speech or redoing completed work', async () => {
  const outcomes = ['ok', 'silent', 'audio', 'recognition', 'incomplete', 'translation', 'both', 'estimated'] as const
  for (const first of outcomes) for (const middle of outcomes) for (const last of outcomes) {
    const modes = [first, middle, last], label = modes.join('/')
    const cache = new Map<number, SubtitleChunk>()
    const reads: number[] = [], translations: number[] = []
    async function pass(recovered: boolean): Promise<SubtitleSchedulerState> {
      let finish!: (state: SubtitleSchedulerState) => void
      const done = new Promise<SubtitleSchedulerState>(resolve => { finish = resolve })
      const scheduler = createSubtitleScheduler(65, {
        durable: true,
        read: async index => cache.get(index) ?? null,
        write: async chunk => { cache.set(chunk.index, chunk) },
        recognize: async (start, _end, _signal, quality) => {
          const index = start / 30, mode = modes[index]
          reads.push(index)
          if (!recovered) {
            if (mode === 'audio') throw new SubtitleAudioError('extract')
            if (mode === 'recognition') throw new Error('recognizer unavailable')
            if (mode === 'incomplete' || mode === 'both') quality('partial')
            if (mode === 'estimated') quality('estimated')
          }
          return mode === 'silent' ? [] : [{ start, end: start + 1, japanese: String(index) }]
        },
        translate: async cues => {
          const index = Number(cues[0].japanese)
          translations.push(index)
          if (!recovered && (modes[index] === 'translation' || modes[index] === 'both')) return cues
          return cues.map(cue => ({ ...cue, chinese: '译文' }))
        },
        changed: state => { if (state.finished) finish(state) }
      })
      scheduler.position(31)
      scheduler.start()
      const state = await done
      await scheduler.stop()
      return state
    }
    const indices = (...types: typeof modes) => modes.flatMap((mode, i) => types.includes(mode) ? [i] : [])
    const missing = indices('audio', 'recognition'), incomplete = indices('incomplete', 'both')
    const translation = indices('translation', 'both')
    const speech = 3 - missing.length - indices('silent').length
    const initial = await pass(false)
    assert.equal(initial.cues.length, speech, label)
    assert.equal(initial.estimatedSegments ?? 0, indices('estimated').length, label)
    if (missing.length && !speech) {
      assert.ok(initial.error && !initial.gaps, label)
    } else {
      assert.equal(initial.error, null, label)
      const gaps = missing.length || incomplete.length || translation.length
      assert.deepEqual(initial.gaps, gaps ? { audio: indices('audio'), recognition: indices('recognition'), incomplete, translation } : undefined, label)
    }
    reads.length = translations.length = 0
    const final = await pass(true)
    assert.deepEqual(reads.sort(), [...missing, ...incomplete].sort(), label)
    assert.deepEqual(translations.sort(), [...missing, ...translation].sort(), label)
    assert.equal(final.translatedSeconds, 65, label)
    assert.equal(final.cues.length, 3 - indices('silent').length, label)
    assert.ok(!final.error && !final.gaps && final.cues.every(cue => cue.chinese), label)
  }
})

test('an unavailable translator cannot delay every chunk and can recover without repeating ASR', async () => {
  for (const restored of [false, true]) {
    const states: SubtitleSchedulerState[] = []
    let reads = 0, requests = 0
    const scheduler = createSubtitleScheduler(300, {
      durable: true, read: async () => null, write: async () => {},
      recognize: async (start, end) => { reads++; return [{ start, end, japanese: 'はい' }] },
      translate: async cues => {
        requests++
        if (!restored || reads < 10) throw new SubtitleTranslationUnavailable()
        return cues.map(cue => ({ ...cue, chinese: '好' }))
      },
      changed: state => states.push(state)
    })
    scheduler.start()
    await until(() => !!states.at(-1)?.finished)
    await scheduler.stop()
    const last = states.at(-1)!
    assert.equal(reads, 10)
    assert.equal(requests, restored ? 12 : 4)
    assert.equal(last.cues.length, 10)
    assert.equal(last.translatedSeconds, restored ? 300 : 0)
    assert.equal(last.gaps?.translation.length ?? 0, restored ? 0 : 10)
  }
})

test('an empty or failed reread preserves the usable excerpt and can still translate it', async () => {
  for (const failure of [null, new SubtitleAudioError('incomplete'), new SubtitleStreamTimeout('网络超时')]) {
    const states: SubtitleSchedulerState[] = []
    const original = { start: 12, end: 14, japanese: 'はい' }
    let stored: SubtitleChunk = { index: 0, audioQuality: 'partial', translated: false, cues: [original] }
    const scheduler = createSubtitleScheduler(30, {
      durable: true, read: async () => stored, write: async value => { stored = value },
      recognize: async () => { if (failure) throw failure; return [] },
      translate: async cues => cues.map(cue => ({ ...cue, chinese: '好' })),
      changed: state => states.push(state)
    })
    scheduler.start()
    await until(() => !!states.at(-1)?.finished)
    await scheduler.stop()
    assert.deepEqual(states.at(-1)!.gaps, { audio: [], recognition: [], incomplete: [0], translation: [] })
    assert.deepEqual(stored.cues, [{ ...original, chinese: '好' }])
    assert.equal(stored.audioQuality, 'partial')
  }
})

test('cached excerpts never bypass a source-wide denial or extend a network outage', async () => {
  for (const error of [new SubtitleStreamError('403'), new SubtitleStreamTimeout('超时')]) {
    let requests = 0, translations = 0
    const states: SubtitleSchedulerState[] = []
    const scheduler = createSubtitleScheduler(150, {
      durable: true,
      read: async index => ({ index, translated: false, audioQuality: 'partial',
        cues: [{ start: index * 30, end: index * 30 + 1, japanese: 'はい' }] }),
      write: async () => {},
      recognize: async () => { requests++; throw error },
      translate: async cues => { translations++; return cues.map(cue => ({ ...cue, chinese: '好' })) },
      changed: state => states.push(state)
    })
    scheduler.start()
    await until(() => !!states.at(-1)?.finished)
    await scheduler.stop()
    assert.equal(requests, error instanceof SubtitleStreamTimeout ? 3 : 1)
    assert.equal(translations, requests - 1)
    assert.ok(states.at(-1)?.error?.includes(error.message))
    assert.equal(states.at(-1)?.gaps, undefined)
  }
})

test('a better read adds dialogue without losing existing translations or applying them to repeated lines', async () => {
  const original = { start: 4, end: 6, japanese: 'はい' }
  const states: SubtitleSchedulerState[] = []
  const scheduler = createSubtitleScheduler(30, {
    durable: true,
    read: async index => ({ index, translated: true, audioQuality: 'partial', cues: [{ ...original, chinese: '好' }] }),
    write: async () => {},
    recognize: async () => [original, { ...original, start: 23, end: 24 }],
    translate: async () => { throw new SubtitleTranslationUnavailable() },
    changed: state => states.push(state)
  })
  scheduler.start()
  await until(() => !!states.at(-1)?.finished)
  await scheduler.stop()
  const last = states.at(-1)!
  assert.equal(last.recognizedSeconds, 30)
  assert.deepEqual(last.gaps, { audio: [], recognition: [], incomplete: [], translation: [0] })
  assert.equal(last.cues[0].chinese, '好')
  assert.equal(last.cues[1].chinese, undefined)
})

test('a long damaged range cannot hide later speech or turn the recovery pass into a fatal outage', async () => {
  const starts: number[] = [], states: SubtitleSchedulerState[] = []
  let translations = 0
  const scheduler = createSubtitleScheduler(180, {
    durable: true, read: async () => null, write: async () => {},
    recognize: async (start, end) => {
      starts.push(start)
      if (start < 120) throw new SubtitleStreamTimeout('网络超时')
      return [{ start, end, japanese: 'はい' }]
    },
    translate: async cues => {
      translations++
      if (translations <= 2) throw new Error('translator restarting')
      return cues.map(cue => ({ ...cue, chinese: '是' }))
    },
    changed: state => states.push(state)
  })
  scheduler.start()
  await until(() => !!states.at(-1)?.finished)
  await scheduler.stop()
  assert.deepEqual(starts, [0, 30, 150, 60, 90, 120, 0, 30, 60])
  assert.deepEqual(states.at(-1)?.gaps?.audio, [0, 1, 2, 3])
  assert.equal(states.at(-1)?.translatedSeconds, 60)
  assert.equal(states.at(-1)?.error, null)
})

test('repeated network timeouts stop network requests and never report unattempted chunks as failed', async () => {
  let calls = 0, state: SubtitleSchedulerState | undefined
  const scheduler = createSubtitleScheduler(300, {
    durable: true, read: async () => null, write: async () => {},
    recognize: async () => { calls++; throw new SubtitleStreamTimeout('读取视频流超时') },
    translate: async cues => cues, changed: value => { state = value }
  })
  scheduler.start()
  await until(() => !!state?.finished)
  assert.equal(calls, 3)
  assert.match(state!.error!, /超时.*0\/10 段/)
  assert.doesNotMatch(state!.error!, /全部|已生成字幕保留/)
  await scheduler.stop()
})

test('a movie with no readable segments reports the total and never creates silent checkpoints', async () => {
  let calls = 0, state: SubtitleSchedulerState | undefined
  const scheduler = createSubtitleScheduler(11229.53, {
    durable: true, read: async () => null, write: async () => assert.fail('no audio'),
    recognize: async () => { calls++; throw new SubtitleAudioError('incomplete') },
    translate: async cues => cues, changed: value => { state = value }
  })
  scheduler.start()
  await until(() => !!state?.finished)
  assert.equal(calls, 375)
  assert.match(state!.error!, /全部 375 段.*首个区间.*0\/375 段/)
  assert.doesNotMatch(state!.error!, /已生成字幕保留/)
  await scheduler.stop()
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
