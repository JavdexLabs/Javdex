import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { readMonoPcm } from '../../services/localModels/haasAudio'
import { SubtitleStreamError, SubtitleStreamTimeout } from './strmSubtitleSource'
import { createSubtitleAudioWindow, subtitleWav } from './subtitleAudioWindow'

async function fixture(t: TestContext, duration: number, realtime = false) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-pcm-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const wav = path.join(dir, 'test.wav')
  const audio = createSubtitleAudioWindow(duration, realtime)
  const calls: number[][] = []
  async function read(start: number, locator = '/sample', index = 1, cancel = false) {
    const controller = new AbortController()
    const from = await audio.prepare(locator, index, start, Math.min(duration, start + 30), wav, controller.signal, async (offset, seconds) => {
      calls.push([offset, seconds])
      const pcm = Buffer.alloc(Math.min(duration - offset, seconds) * 32000)
      for (let i = 0; i < pcm.length; i += 32000) pcm.writeUInt16LE(offset + i / 32000, i)
      await fs.writeFile(wav, subtitleWav(pcm))
      if (cancel) controller.abort()
    })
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
    })
    if (failure === 'timeout') assert.equal(await pending, 27)
    else await assert.rejects(pending, failure === 'denied' ? /403/ : failure === 'abort' ? /abort/i : /timeout/)
    assert.deepEqual(attempts, failure === 'timeout' || failure === 'twice' ? [[27,96],[27,36]] : [[27,96]])
  }
})
