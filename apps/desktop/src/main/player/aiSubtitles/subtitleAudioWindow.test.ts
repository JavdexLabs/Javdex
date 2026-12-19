import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { readMonoPcm } from '../../services/localModels/haasAudio'
import { SubtitleStreamError, SubtitleStreamTimeout } from './strmSubtitleSource'
import { createSubtitleAudioWindow, subtitleWav } from './subtitleAudioWindow'
import { subtitleAudioTimeline } from './subtitleAudioTimeline'

async function fixture(t: TestContext, duration: number, realtime = false) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-pcm-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const wav = path.join(dir, 'test.wav')
  const audio = createSubtitleAudioWindow(duration, realtime)
  const calls: number[][] = []
  async function read(start: number, locator = '/sample', index = 1, cancel = false) {
    const controller = new AbortController()
    const { from, map } = await audio.prepare(locator, index, start, Math.min(duration, start + 30), wav, controller.signal, async (offset, seconds) => {
      calls.push([offset, seconds])
      const pcm = Buffer.alloc(Math.min(duration - offset, seconds) * 32000)
      for (let i = 0; i < pcm.length; i += 32000) pcm.writeUInt16LE(offset + i / 32000, i)
      await fs.writeFile(wav, subtitleWav(pcm))
      if (cancel) controller.abort()
      return `0 1/16000 ${pcm.length / 2} 0`
    })
    assert.equal(map, undefined)
    const pcm = readMonoPcm(await fs.readFile(wav))
    assert.equal(from, Math.max(0, start - 3))
    assert.equal(pcm.length, (Math.min(duration, start + 33) - from) * 32000)
    assert.equal(pcm.readUInt16LE(0), from)
    return pcm
  }
  return { read, calls, audio, wav }
}

test('ten adjacent recognition chunks share one extraction and keep both sides of the context', async t => {
  const { read, calls } = await fixture(t, 615)
  for (let start = 0; start < 615; start += 30) await read(start)
  assert.deepEqual(calls, [[0,303], [297,306], [597,21]])
})

test('interactive playback and network audio prioritize the first chunk and seeks', async t => {
  const { read, calls } = await fixture(t, 900, true)
  await read(60)
  await read(90)
  await read(120)
  await read(600)
  assert.deepEqual(calls, [[57,36], [87,306], [597,36]])
  const network = await fixture(t, 900)
  for (const start of [0,30,60,90,120]) await network.read(start, 'https://example.test/video')
  assert.deepEqual(network.calls, [[0,33], [27,96], [117,96]])
})

test('cancelled extractions, changes of source or track, and closure invalidate buffered audio', async t => {
  const { read, calls, audio } = await fixture(t, 600)
  await assert.rejects(read(0, '/sample', 1, true), { name: 'AbortError' })
  await read(0)
  await read(30, '/sample', 2)
  await read(60, '/other', 2)
  audio.clear()
  await read(90, '/other', 2)
  assert.equal(calls.length, 5)
})

test('a slow local volume retries only the current chunk on an expanded read timeout', async t => {
  const { audio, wav } = await fixture(t, 600)
  const attempts: number[] = []
  await audio.prepare('/sample', 1, 0, 30, wav, new AbortController().signal, async (_, seconds) => {
    attempts.push(seconds)
    if (attempts.length === 1) throw new Error('本地模型任务超时')
    await fs.writeFile(wav, subtitleWav(Buffer.alloc(seconds * 32000)))
    return `0 1/16000 ${seconds * 16000} 0`
  })
  assert.deepEqual(attempts, [303, 33])
})

test('only a timed out expanded network window falls back once, preserving context and cancellation', async t => {
  for (const failure of ['timeout', 'denied', 'abort', 'twice'] as const) {
    const { read, audio, wav } = await fixture(t, 180)
    const locator = 'https://media.invalid/stream'
    await read(0, locator)
    const attempts: number[][] = []
    const controller = new AbortController()
    const pending = audio.prepare(locator, 1, 30, 60, wav, controller.signal, async (from, seconds) => {
      attempts.push([from, seconds])
      if (failure === 'denied') throw new SubtitleStreamError('403')
      if (failure === 'abort') controller.abort()
      if (attempts.length === 1 || failure === 'twice') throw new SubtitleStreamTimeout('timeout')
      await fs.writeFile(wav, subtitleWav(Buffer.alloc(seconds * 32000)))
      return `0 1/16000 ${seconds * 16000} 0`
    })
    if (failure === 'timeout') assert.deepEqual(await pending, { from: 27 })
    else await assert.rejects(pending, failure === 'denied' ? /403/ : failure === 'abort' ? /abort/i : /timeout/)
    assert.deepEqual(attempts, failure === 'timeout' || failure === 'twice' ? [[27,96],[27,36]] : [[27,96]])
  }
})

test('timestamps handle gaps, repeated frames, backwards PTS and exclusive boundaries', () => {
  const map = subtitleAudioTimeline('0 1/16000 16000 0\n48000 1/16000 16000 16000\n32000 1/16000 16000 32000\n32000 1/16000 16000 48000', Buffer.alloc(64000 * 2), 4).slice(0, 4).map!
  assert.deepEqual(map(0.5, 1), [0.5, 1])
  assert.deepEqual(map(1, 1.5), [3, 3.5])
  assert.deepEqual(map(1.5, 2.5), [2, 4])
  assert.deepEqual(map(2.75, 3.25), [2, 3])
  for (const stats of ['', 'bad data', '0 1/48000 100 0', '0 1/16000 100 1', '0 1/16000 99 0',
    '16000 1/16000 100 0', '0 1/16000 101 0', '0 1/16000 50 0\n0 1/16000 50 51']) {
    assert.throws(() => subtitleAudioTimeline(stats, Buffer.alloc(200), 1), /时间戳/)
  }
})

test('decoder recovery bounds the sum of all gaps and rejects proportionally large loss on short tracks', () => {
  const twoGaps = (second: number) => subtitleAudioTimeline(
    '0 1/16000 32000 0\n34000 1/16000 32000 32000\n' + second + ' 1/16000 ' + (96000 - second) + ' 64000',
    Buffer.alloc((64000 + 96000 - second) * 2), 6)
  const bounded = twoGaps(68000)
  assert.equal(bounded.hasSmallGap(0, 6), true)
  assert.deepEqual(bounded.slice(0, 6).map!(5, 5.5), [5.25, 5.75])
  assert.equal(twoGaps(68001).hasSmallGap(0, 6), false)
  const drift = (gap: number) => subtitleAudioTimeline(
    `3 1/16000 32000 0\n${32003 + gap} 1/16000 ${63994 - gap} 32000`, Buffer.alloc((95994 - gap) * 2), 6)
  assert.equal(drift(3994).hasSmallGap(0, 6), true)
  assert.equal(drift(3995).hasSmallGap(0, 6), false)
  const short = subtitleAudioTimeline('0 1/16000 8000 0\n9600 1/16000 6400 8000', Buffer.alloc(14400 * 2), 4)
  assert.equal(short.hasSmallGap(0, 1), false)
})

test('negative resampler PTS crossing zero preserves sample offsets without shifting the next cue', () => {
  // A short first frame followed by 1 ms of preroll at the seek boundary.
  const map = subtitleAudioTimeline('0 1/16000 18 0\n-16 1/16000 314 18\n298 1/16000 372 332', Buffer.alloc(704 * 2), 1).slice(0, 1).map!
  assert.deepEqual(map(0, 18 / 16000), [0, 18 / 16000])
  assert.deepEqual(map(18 / 16000, 34 / 16000), [0, 0])
  assert.deepEqual(map(18 / 16000, 332 / 16000), [0, 298 / 16000])
  assert.deepEqual(map(50 / 16000, 704 / 16000), [16 / 16000, 670 / 16000])
  for (const stats of ['-100 1/16000 100 0', '-16 1/16000 100 1', '-16 1/16000 99 0', '0 1/16000 -100 0']) {
    assert.throws(() => subtitleAudioTimeline(stats, Buffer.alloc(200), 1), /时间戳/)
  }
})

test('positive resampler offsets keep media time and trim the last frame at the window boundary', async t => {
  for (const realtime of [true, false]) {
    const { audio, wav } = await fixture(t, 360, realtime)
    const seconds = realtime ? 33 : 303
    const total = seconds * 16000, tail = realtime ? 320 : 64
    const pcm = Buffer.alloc(total * 2)
    pcm.writeInt16LE(777, (33 * 16000 - 4) * 2)
    let reads = 0
    const extract = async (_from: number, length: number) => {
      reads++
      assert.equal(length, seconds)
      await fs.writeFile(wav, subtitleWav(pcm))
      // AAC at 48 kHz starts 8 samples late. The 16 kHz WAV still has a full -t worth of samples.
      return `3 1/16000 ${total - tail} 0\n${total - tail + 3} 1/16000 ${tail} ${total - tail}`
    }
    const signal = new AbortController().signal
    const first = await audio.prepare('/movie', 1, 0, 30, wav, signal, extract)
    assert.deepEqual(first.map!(0, 1), [3 / 16000, 1 + 3 / 16000])
    const firstPcm = readMonoPcm(await fs.readFile(wav))
    assert.equal(firstPcm.length, (33 * 16000 - 3) * 2)
    assert.equal(firstPcm.readInt16LE(firstPcm.length - 2), 777)
    if (!realtime) {
      const next = await audio.prepare('/movie', 1, 30, 60, wav, signal, extract)
      assert.deepEqual(next, { from: 27 })
      assert.equal(readMonoPcm(await fs.readFile(wav)).readInt16LE(6 * 32000 - 2), 777)
    }
    assert.equal(reads, 1)
  }
})

test('only the overlap counts towards coverage, even with a gap and a frame crossing the end', () => {
  const pcm = Buffer.alloc(32000)
  const timeline = subtitleAudioTimeline('0 1/16000 8000 0\n8200 1/16000 8000 8000', pcm, 1)
  assert.equal(timeline.coverage, 1)
  assert.equal(timeline.hasSmallGap(0, 1), true)
  const slice = timeline.slice(0, 2)
  assert.equal(slice.pcm.length, 31600)
  assert.deepEqual(slice.map!(0.5, 1), [8200 / 16000, 1])
  const split = subtitleAudioTimeline('0 1/16000 8000 0\n8200 1/16000 7800 8000\n16000 1/16000 200 15800', pcm, 1)
  assert.deepEqual(split.slice(0, 1).pcm, slice.pcm)
  assert.deepEqual(split.slice(0, 1).map!(0.5, 1), [8200 / 16000, 1])
  assert.throws(() => subtitleAudioTimeline('0 1/16000 8000 0\n32000 1/16000 8000 8000', pcm, 1), /时间戳/)
  assert.throws(() => subtitleAudioTimeline('3 1/16000 16000 0', pcm.subarray(6), 1), /时间戳/)
})

test('a short final interval keeps irregular PCM, rejects invalid frames and never retries access errors', async t => {
  for (const failure of ['abort', 'limit', 'stats', 'denied', 'silent'] as const) {
    const { audio, wav } = await fixture(t, 65)
    const controller = new AbortController()
    let attempts = 0
    const pending = audio.prepare('/sample', 1, 60, 65, wav, controller.signal, async (from, seconds) => {
      assert.deepEqual([from, seconds], [57, 11])
      attempts++
      if (failure === 'abort') controller.abort()
      if (failure === 'denied') throw new SubtitleStreamError('HTTP 403')
      const length = failure === 'limit' ? 61 : 14
      await fs.writeFile(wav, subtitleWav(Buffer.alloc(length * 32000)))
      return failure === 'stats' ? '' : '0 1/16000 96000 0\n0 1/16000 128000 96000\n'
    })
    if (failure === 'silent') {
      const { from, map } = await pending
      assert.equal(from, 57)
      assert.deepEqual(map!(10, 11), [4, 5])
    } else {
      const reason = { abort: /abort/i, limit: /仍超限/, stats: /时间戳/, denied: /HTTP 403/ }[failure]
      await assert.rejects(pending, reason)
    }
    assert.equal(attempts, 1)
  }
})

test('a cached window uses presentation time for the slice and the cue even when PCM is shorter', async t => {
  const { audio, wav } = await fixture(t, 68)
  let extractions = 0
  const pcm = Buffer.alloc(66 * 32000)
  pcm.writeInt16LE(777, 28.5 * 32000) // Audible at 30.5 after a 2-second gap.
  const extract = async () => {
    extractions++
    await fs.writeFile(wav, subtitleWav(pcm))
    return '0 1/16000 80000 0\n112000 1/16000 976000 80000'
  }
  const signal = new AbortController().signal
  const one = await audio.prepare('/gap', 1, 0, 30, wav, signal, extract)
  assert.deepEqual(one.map!(28.5, 28.8), [30.5, 30.8])
  assert.equal(readMonoPcm(await fs.readFile(wav)).length, 31 * 32000)
  const two = await audio.prepare('/gap', 1, 30, 60, wav, signal, extract)
  assert.deepEqual(two, { from: 27 })
  assert.equal(readMonoPcm(await fs.readFile(wav)).readInt16LE(3.5 * 32000), 777)
  await audio.prepare('/gap', 1, 60, 68, wav, signal, extract)
  assert.equal(extractions, 1)
})

test('a late stream keeps its offset and a nonmonotonic window selects only the requested samples', () => {
  const late = subtitleAudioTimeline('32000 1/16000 480000 0', Buffer.alloc(30 * 32000), 33)
  assert.deepEqual(late.slice(0, 33).map!(28.5, 29), [30.5, 31])
  const reordered = subtitleAudioTimeline('0 1/16000 16000 0\n64000 1/16000 16000 16000\n16000 1/16000 16000 32000',
    Buffer.concat([Buffer.alloc(32000, 1), Buffer.alloc(32000, 4), Buffer.alloc(32000, 2)]), 5)
  assert.deepEqual(reordered.slice(0, 2).pcm, Buffer.concat([Buffer.alloc(32000, 1), Buffer.alloc(32000, 2)]))
})

test('declared short tracks and delayed starts allow empty sections but unexpected missing audio fails', async t => {
  const { wav } = await fixture(t, 90)
  const signal = new AbortController().signal
  const extract = async () => { await fs.writeFile(wav, subtitleWav(Buffer.alloc(0))); return '' }
  const audio = createSubtitleAudioWindow(90, true, { start: 34, end: 56 })
  assert.equal((await audio.prepare('/movie', 1, 0, 30, wav, signal, extract)).empty, true)
  await assert.rejects(audio.prepare('/movie', 1, 30, 60, wav, signal, extract), /不完整/)
  assert.equal((await audio.prepare('/movie', 1, 60, 90, wav, signal, extract)).empty, true)
})

test('a gap spanning the end of the first window is distinguished from a truncated stream', async t => {
  const { wav } = await fixture(t, 68)
  for (const truncated of [false, true]) {
    const audio = createSubtitleAudioWindow(68, true, { start: 0, end: 68 })
    const calls: number[] = []
    const extract = async (from: number, seconds: number) => {
      assert.equal(from, 0)
      calls.push(seconds)
      const resumed = !truncated && seconds > 35
      await fs.writeFile(wav, subtitleWav(Buffer.alloc((resumed ? 56 : 28) * 32000)))
      return '0 1/16000 448000 0' + (resumed ? '\n560000 1/16000 448000 448000' : '')
    }
    const signal = new AbortController().signal
    const first = audio.prepare('/gap.ts', 1, 0, 30, wav, signal, extract)
    if (truncated) await assert.rejects(first, /不完整/)
    else {
      await first
      assert.equal(readMonoPcm(await fs.readFile(wav)).length, 28 * 32000)
      const next = await audio.prepare('/gap.ts', 1, 30, 60, wav, signal, extract)
      assert.equal(next.from, 27)
      assert.deepEqual(next.map!(3, 3.3), [10, 10.3])
    }
    assert.deepEqual(calls, [33, 63])
  }
})

test('bounded read-ahead can fall back once without disabling the per-chunk PCM limit', async t => {
  const { audio, wav } = await fixture(t, 360)
  const calls: number[] = []
  await audio.prepare('/movie', 1, 0, 30, wav, new AbortController().signal, async (_, seconds, limit) => {
    calls.push(seconds)
    if (seconds > 33) { await fs.writeFile(wav, Buffer.alloc(limit + 1)); return '' }
    await fs.writeFile(wav, subtitleWav(Buffer.alloc(33 * 32000)))
    return '0 1/16000 528000 0'
  })
  assert.deepEqual(calls, [303, 33])
})

test('a malformed read-ahead timeline gets one independently validated chunk, never unchecked PCM', async t => {
  for (const broken of [false, true]) {
    const { audio, wav } = await fixture(t, 360)
    const calls: number[] = []
    const result = audio.prepare('/movie', 1, 0, 30, wav, new AbortController().signal, async (_, seconds) => {
      calls.push(seconds)
      await fs.writeFile(wav, subtitleWav(Buffer.alloc(seconds * 32000)))
      return seconds > 33 || broken ? 'bad data' : '0 1/16000 528000 0'
    })
    if (broken) await assert.rejects(result, /时间戳/)
    else assert.deepEqual(await result, { from: 0 })
    assert.deepEqual(calls, [303, 33])
  }
})
