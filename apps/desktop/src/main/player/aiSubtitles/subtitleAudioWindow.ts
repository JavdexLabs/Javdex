import fs from 'node:fs/promises'
import { SubtitleStreamError, SubtitleStreamTimeout } from './strmSubtitleSource'
import { readMonoPcm } from '../../services/localModels/haasAudio'
import { SUBTITLE_CHUNK_SECONDS, SUBTITLE_CONTEXT_SECONDS } from './subtitleDocument'
import { SubtitleAudioError, subtitleAudioTimeline, type SubtitleAudioTiming } from './subtitleAudioTimeline'

const bytesPerSecond = 16000 * 2
const sampleOffset = (seconds: number) => Math.round(seconds * 16000) * 2
const localWindow = 10 * SUBTITLE_CHUNK_SECONDS
const networkWindow = 3 * SUBTITLE_CHUNK_SECONDS
const maxWavBytes = (seconds: number) => Math.ceil(seconds * bytesPerSecond) + 65536
const maxRetrySeconds = 60

type Extract = (from: number, seconds: number, maxBytes: number, timestamps: boolean) => Promise<string>

interface Window {
  locator: string
  index: number
  from: number
  pcm: Buffer
}

export function subtitleWav(pcm: Buffer): Buffer {
  const wav = Buffer.alloc(44 + pcm.length)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(bytesPerSecond, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(pcm.length, 40)
  pcm.copy(wav, 44)
  return wav
}

async function retryWithTimestamps(from: number, seconds: number, wav: string, signal: AbortSignal, extract: Extract): Promise<SubtitleAudioTiming> {
  signal.throwIfAborted()
  const limit = maxWavBytes(maxRetrySeconds)
  try {
    const stats = await extract(from, seconds, limit, true)
    signal.throwIfAborted()
    if ((await fs.stat(wav)).size > limit) throw new SubtitleAudioError('limit')
    const pcm = readMonoPcm(await fs.readFile(wav, { signal }))
    signal.throwIfAborted()
    if (pcm.length > maxRetrySeconds * bytesPerSecond) throw new SubtitleAudioError('limit')
    return { from, map: subtitleAudioTimeline(stats, pcm.length / 2, seconds) }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof SubtitleStreamError || error instanceof SubtitleAudioError) throw error
    throw new SubtitleAudioError('retry')
  }
}

// Only the current engine owns PCM. The scheduler still validates the source before every chunk.
export function createSubtitleAudioWindow(duration?: number, realtime = false) {
  let window: Window | undefined
  let expected: number | undefined
  let nextNetworkSeconds = SUBTITLE_CHUNK_SECONDS
  return {
    clear() { window = undefined; expected = undefined; nextNetworkSeconds = SUBTITLE_CHUNK_SECONDS },
    async prepare(locator: string, index: number, start: number, end: number, wav: string,
      signal: AbortSignal, extract: Extract): Promise<SubtitleAudioTiming> {
      signal.throwIfAborted()
      const from = Math.max(0, start - SUBTITLE_CONTEXT_SECONDS)
      const until = end + SUBTITLE_CONTEXT_SECONDS
      const network = /^https?:\/\//i.test(locator)
      if (window && (window.locator !== locator || window.index !== index)) window = undefined
      const covers = window && from >= window.from &&
        sampleOffset(Math.min(until, duration ?? until) - window.from) <= window.pcm.length
      if (!covers) {
        window = undefined
        // Keep first audio and seeks responsive. Grow only for consecutive network/interactive reads.
        const immediate = start !== expected && (realtime || network || start !== 0)
        const seconds = network ? nextNetworkSeconds : localWindow
        let through = immediate || !duration ? end : Math.max(end, Math.min(duration, start + seconds))
        let length = through + SUBTITLE_CONTEXT_SECONDS - from
        const began = performance.now()
        try { await extract(from, length, maxWavBytes(length), false) }
        catch (error) {
          signal.throwIfAborted()
          if (!network || through <= end || !(error instanceof SubtitleStreamTimeout)) throw error
          through = end
          length = end + SUBTITLE_CONTEXT_SECONDS - from
          nextNetworkSeconds = SUBTITLE_CHUNK_SECONDS
          await extract(from, length, maxWavBytes(length), false)
        }
        signal.throwIfAborted()
        if ((await fs.stat(wav)).size > maxWavBytes(length)) {
          // Never slice a non-linear timeline by PCM duration or cache it for adjacent chunks.
          expected = undefined
          nextNetworkSeconds = SUBTITLE_CHUNK_SECONDS
          return retryWithTimestamps(from, until - from, wav, signal, extract)
        }
        if (network) {
          // Budget 30 of the 45 seconds for the next extraction, rounded down to whole chunks.
          const elapsed = Math.max(1, performance.now() - began)
          const estimate = (through - start) * 30000 / elapsed
          const chunks = Math.max(1, Math.floor(estimate / SUBTITLE_CHUNK_SECONDS))
          nextNetworkSeconds = Math.min(networkWindow, chunks * SUBTITLE_CHUNK_SECONDS)
        }
        if (through > end) {
          const pcm = readMonoPcm(await fs.readFile(wav, { signal }))
          signal.throwIfAborted()
          window = { locator, index, from, pcm }
        }
      }
      if (window) {
        const pcm = window.pcm.subarray(sampleOffset(from - window.from), sampleOffset(until - window.from))
        await fs.writeFile(wav, subtitleWav(pcm), { signal })
      }
      signal.throwIfAborted()
      expected = end
      return { from }
    }
  }
}
