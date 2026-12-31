// Native extraction and cue timing with generated audio markers; no user media or models.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createOfflineSubtitleInference } from '../apps/desktop/src/main/player/aiSubtitles/offlineInference.ts'
import { subtitleWav } from '../apps/desktop/src/main/player/aiSubtitles/subtitleAudioWindow.ts'
import { readMonoPcm } from '../apps/desktop/src/main/services/localModels/haasAudio.ts'

const [encoder, ffmpeg, ffprobe] = process.argv.slice(2)
assert.ok(encoder && ffmpeg && ffprobe, 'Provide a fixture encoder, the application FFmpeg and FFprobe')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-subtitle-audio-'))
const rate = 16000, duration = 96
const marks = [3, 26, 29.4, 30.5, 44, 59.4, 60.5, 75, 92]
const formats = [
  ['mp4', 'aac', 48000],
  ['avi', 'libmp3lame', 44100],
  ['mkv', 'flac', 44100],
  ['mkv', 'libopus', 48000],
  ['ts', 'mp2', 48000],
  ['mp4', 'aac', 44100, 'delay'],
  ['mkv', 'aac', 48000, 'gap']
]

// Blips at known source times let us test seek, resampling, context, ASR time
// mapping and chunk ownership together without involving model accuracy.
async function recognizeHaas(filename) {
  const pcm = readMonoPcm(await fs.readFile(filename))
  const cues = []
  for (let i = 0; i < pcm.length / 2; i++) {
    if (Math.abs(pcm.readInt16LE(i * 2)) < 8000) continue
    cues.push({ start: i / rate, end: i / rate + 0.1, text: 'marker' })
    i += Math.round(rate * 0.2)
  }
  return cues
}

// Exercise the real STRM range proxy and FFmpeg's HTTP input entirely on loopback.
async function serveFixture(media) {
  const bytes = await fs.readFile(media)
  const server = createServer((request, response) => {
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '')
    if (!range || request.url !== '/stream') { response.writeHead(400).end(); return }
    const start = Number(range[1]), end = Math.min(Number(range[2]), bytes.length - 1)
    if (start > end) { response.writeHead(416).end(); return }
    response.writeHead(206, { 'accept-ranges': 'bytes', etag: '"fixture"', 'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${bytes.length}` }).end(bytes.subarray(start, end + 1))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: `http://127.0.0.1:${server.address().port}/stream`,
    close() { server.close(); server.closeAllConnections() }
  }
}

try {
  const input = path.join(root, 'markers.wav')
  const pcm = Buffer.alloc(duration * rate * 2)
  for (const mark of marks) {
    for (let i = 0; i < rate / 10; i++) {
      pcm.writeInt16LE(i % 32 < 16 ? 16000 : -16000, 2 * (Math.round(mark * rate) + i))
    }
  }
  await fs.writeFile(input, subtitleWav(pcm))
  for (const [container, codec, sampleRate, variant] of formats) {
    const name = [container, codec, sampleRate, variant].filter(Boolean).join('-')
    const media = path.join(root, name + '.' + container)
    const delay = variant === 'delay' ? 2 : 0
    execFileSync(encoder, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=s=64x48:r=25:d=' + duration,
      '-itsoffset', String(delay), '-i', input, '-map', '0:v', '-map', '1:a',
      '-c:v', container === 'ts' ? 'mpeg2video' : 'mpeg4', '-c:a', codec, '-ar', String(sampleRate),
      ...(variant === 'gap' ? ['-af', "aselect='not(between(t,33,39))'"] : []), '-t', String(duration), media],
      { windowsHide: true, timeout: 30000 })
    for (const mode of ['continuous', 'seek', 'strm']) {
      const source = mode === 'strm' ? await serveFixture(media) : null
      const locator = source?.url ?? media, realtime = mode === 'seek'
      const engine = createOfflineSubtitleInference({ ffmpeg, ffprobe, recognitionModel: 'haas-ja-v1.0', recognizeHaas },
        path.join(root, 'work'), { duration, realtime, strmInput: !!source })
      try {
        const signal = AbortSignal.timeout(60000)
        const track = await engine.probe(locator, 1, signal)
        if (source) assert.ok(track.streamRevision)
        const found = [], quality = []
        for (const start of realtime ? [60, 90, 0, 30] : [0, 30, 60, 90]) {
          const result = await engine.recognize(locator, 1, start, Math.min(duration, start + 30), signal, value => quality.push(value))
          found.push(...result.map(cue => cue.start))
        }
        found.sort((a, b) => a - b)
        assert.equal(found.length, marks.length, `${name} ${mode} missing or repeated marker at ${found.join(', ')}`)
        const error = Math.max(...marks.map((mark, i) => Math.abs(found[i] - mark - delay)))
        console.log(name, mode, 'markers', found.length, 'max error (ms)', Math.round(error * 1000))
        assert.ok(error < 0.15, 'marker drift exceeds 150 ms')
        assert.deepEqual(quality, [], 'normal input should retain presentation timing')
      } finally { source?.close(); await engine.close() }
    }
  }
  assert.deepEqual(await fs.readdir(path.join(root, 'work')), [])
} finally { await fs.rm(root, { recursive: true, force: true }) }
