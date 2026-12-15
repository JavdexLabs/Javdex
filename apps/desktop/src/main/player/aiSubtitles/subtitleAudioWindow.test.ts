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
    const { from, map } = await audio.prepare(locator, index, start, Math.min(duration, start + 30), wav, controller.signal, async (offset, seconds, _limit, timestamps) => {
      assert.equal(timestamps, false)
      calls.push([offset, seconds])
      const pcm = Buffer.alloc(Math.min(duration - offset, seconds) * 32000)
      for (let i = 0; i < pcm.length; i += 32000) pcm.writeUInt16LE(offset + i / 32000, i)
      await fs.writeFile(wav, subtitleWav(pcm))
      if (cancel) controller.abort()
      return ''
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
      return ''
    })
    if (failure === 'timeout') assert.deepEqual(await pending, { from: 27 })
    else await assert.rejects(pending, failure === 'denied' ? /403/ : failure === 'abort' ? /abort/i : /timeout/)
    assert.deepEqual(attempts, failure === 'timeout' || failure === 'twice' ? [[27,96],[27,36]] : [[27,96]])
  }
})

test('timestamps handle gaps, repeated frames, backwards PTS and exclusive boundaries', () => {
  const map = subtitleAudioTimeline('0 1/16000 16000 0\n48000 1/16000 16000 16000\n32000 1/16000 16000 32000\n32000 1/16000 16000 48000', 64000, 4)
  assert.deepEqual(map(0.5, 1), [0.5, 1])
  assert.deepEqual(map(1, 1.5), [3, 3.5])
  assert.deepEqual(map(1.5, 2.5), [2, 4])
  assert.deepEqual(map(2.75, 3.25), [2, 3])
  for (const stats of ['', 'bad data', '0 1/48000 100 0', '0 1/16000 100 1', '0 1/16000 99 0',
    '16000 1/16000 100 0', '0 1/16000 101 0', '0 1/16000 50 0\n0 1/16000 50 51']) {
    assert.throws(() => subtitleAudioTimeline(stats, 100, 1), /时间戳/)
  }
})

test('a short final interval retries once, with strict bounds and no reuse of irregular PCM', async t => {
  for (const failure of ['abort', 'limit', 'stats', 'denied', 'decode', 'silent'] as const) {
    const { audio, wav, read, calls } = await fixture(t, 65)
    const controller = new AbortController()
    const attempts: boolean[] = []
    const pending = audio.prepare('/sample', 1, 60, 65, wav, controller.signal, async (from, seconds, _limit, timestamps) => {
      assert.deepEqual([from, seconds], [57, 11])
      attempts.push(timestamps)
      if (timestamps) {
        if (failure === 'abort') controller.abort()
        if (failure === 'denied') throw new SubtitleStreamError('HTTP 403')
        if (failure === 'decode') throw new Error('file name and signed address')
      }
      const length = timestamps && failure === 'limit' ? 61 : 14
      await fs.writeFile(wav, subtitleWav(Buffer.alloc(length * 32000)))
      return failure === 'stats' ? '' : '0 1/16000 96000 0\n0 1/16000 128000 96000\n'
    })
    if (failure === 'silent') {
      const { from, map } = await pending
      assert.equal(from, 57)
      assert.deepEqual(map!(10, 11), [4, 5])
      await read(60)
      assert.deepEqual(calls, [[57, 11]])
    } else {
      const reason = { abort: /abort/i, limit: /仍超限/, stats: /时间戳/, denied: /HTTP 403/, decode: /无法按时间戳重新解码/ }[failure]
      await assert.rejects(pending, reason)
    }
    assert.deepEqual(attempts, [false, true])
  }
})
