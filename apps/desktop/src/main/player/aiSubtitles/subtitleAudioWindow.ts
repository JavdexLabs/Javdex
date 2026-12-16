import fs from 'node:fs/promises'
import { SubtitleStreamTimeout } from './strmSubtitleSource'
import { readMonoPcm } from '../../services/localModels/haasAudio'
import { SUBTITLE_CHUNK_SECONDS, SUBTITLE_CONTEXT_SECONDS } from './subtitleDocument'
import { maxSubtitlePcmBytes, SubtitleAudioError, subtitleAudioTimeline, type SubtitleAudioTiming } from './subtitleAudioTimeline'

const bytesPerSecond = 16000 * 2
const localWindow = 10 * SUBTITLE_CHUNK_SECONDS
const networkWindow = 3 * SUBTITLE_CHUNK_SECONDS
const maxWavBytes = (seconds: number) => Math.max(maxSubtitlePcmBytes, Math.ceil(seconds * 1.2 * bytesPerSecond)) + 65536

type Extract = (from: number, seconds: number, maxBytes: number, diagnostic: (text: string) => void) => Promise<string>
export interface AudioTrackRange { start: number; end: number }
interface Window {
  locator: string
  index: number
  from: number
  until: number
  timeline: ReturnType<typeof subtitleAudioTimeline>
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

// FFmpeg can exit successfully after either a broken read or a few rejected packets.
// Only invalid audio data is eligible for recovery. Keep unrelated errors fatal.
function hasPacketLoss(diagnostic: string): boolean {
  // The process runner keeps only the tail of large logs, so a missing error
  // marker cannot establish a clean read once the diagnostic budget is exceeded.
  if (diagnostic.length > 16 * 1024) throw new SubtitleAudioError('incomplete')
  if (/premature|partial file|input\/output error|error during demuxing|error reading|connection (reset|timed out)|corrupt input packet|packet corrupt/i.test(diagnostic)) {
    throw new SubtitleAudioError('incomplete')
  }
  if (!/error submitting packet|error while decoding/i.test(diagnostic)) return false
  const rejected = /(?:error submitting packet to decoder|error while decoding stream #\d+:\d+): invalid data found when processing input$/i
  const lines = diagnostic.trim().split(/\r?\n/)
  const packets = lines.filter(line => rejected.test(line))
  if (!packets.length || packets.length > 16) throw new SubtitleAudioError('incomplete')
  // The decoder also prints details (e.g. "[aac @ ...] Reserved bit set.").
  const codecs = new Set(packets.map(line => /\[dec:([\w-]+) @ /.exec(line)?.[1]).filter(Boolean))
  for (const line of lines) {
    if (rejected.test(line)) continue
    const codec = /^\[([\w-]+) @ /.exec(line)?.[1]
    if (!codec || !codecs.has(codec) || /error submitting packet|error while decoding/i.test(line)) {
      throw new SubtitleAudioError('incomplete')
    }
  }
  return true
}

async function decode(from: number, seconds: number, wav: string, signal: AbortSignal, extract: Extract, range: AudioTrackRange) {
  const limit = maxWavBytes(seconds)
  let diagnostic = ''
  const stats = await extract(from, seconds, limit, text => { diagnostic = text })
  signal.throwIfAborted()
  const damaged = hasPacketLoss(diagnostic)
  if ((await fs.stat(wav)).size > limit) throw new SubtitleAudioError('limit')
  const pcm = readMonoPcm(await fs.readFile(wav, { signal }))
  signal.throwIfAborted()
  if (seconds <= SUBTITLE_CHUNK_SECONDS + 2 * SUBTITLE_CONTEXT_SECONDS && pcm.length > maxSubtitlePcmBytes) {
    throw new SubtitleAudioError('limit')
  }
  const timeline = subtitleAudioTimeline(stats, pcm, seconds)
  if (damaged && !timeline.hasSmallGap(Math.max(0, range.start - from), Math.min(seconds, range.end - from))) {
    throw new SubtitleAudioError('incomplete')
  }
  return timeline
}

// Only the current engine owns PCM. The scheduler still validates the source before every chunk.
export function createSubtitleAudioWindow(duration?: number, realtime = false, track?: AudioTrackRange) {
  const range = track ?? { start: 0, end: duration ?? Infinity }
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
      let decodedBytes = 0
      let retried = false
      if (!window || window.locator !== locator || window.index !== index || window.from > from || window.until < until) {
        window = undefined
        const immediate = start !== expected && (realtime || network || start !== 0)
        const seconds = network ? nextNetworkSeconds : localWindow
        let through = immediate || !duration ? end : Math.max(end, Math.min(duration, start + seconds))
        const began = performance.now()
        let timeline: Window['timeline']
        try {
          timeline = await decode(from, through + SUBTITLE_CONTEXT_SECONDS - from, wav, signal, extract, range)
        } catch (error) {
          signal.throwIfAborted()
          const retry = (network && error instanceof SubtitleStreamTimeout)
            || (error instanceof SubtitleAudioError && (error.reason === 'limit' || error.reason === 'incomplete'))
          if (through <= end || !retry) throw error
          retried = true
          through = end
          nextNetworkSeconds = SUBTITLE_CHUNK_SECONDS
          timeline = await decode(from, until - from, wav, signal, extract, range)
        }
        if (network) {
          const elapsed = Math.max(1, performance.now() - began)
          const estimate = (through - start) * 30000 / elapsed
          const chunks = Math.max(1, Math.floor(estimate / SUBTITLE_CHUNK_SECONDS))
          nextNetworkSeconds = Math.min(networkWindow, chunks * SUBTITLE_CHUNK_SECONDS)
        }
        decodedBytes = timeline.byteLength
        window = { locator, index, from, until: through + SUBTITLE_CONTEXT_SECONDS, timeline }
      }
      // A selected stream may start late or end before the video. Check the actual
      // core interval only, not optional context or the container's full duration.
      if (track) {
        const required = Math.min(end, track.end) - 0.5
        if (required > Math.max(start, track.start, window.from + window.timeline.coverage)) {
          // A timestamp gap may outlast the context. Only a clean, short read
          // can look ahead one chunk for evidence that the stream continues.
          const extended = Math.min(until + SUBTITLE_CHUNK_SECONDS, track.end, duration ?? Infinity)
          const canExtend = !retried && extended > window.until
          window = undefined
          if (!canExtend) throw new SubtitleAudioError('incomplete')
          const timeline = await decode(from, extended - from, wav, signal, extract, range)
          if (from + timeline.coverage < required) throw new SubtitleAudioError('incomplete')
          decodedBytes = timeline.byteLength
          window = { locator, index, from, until: extended, timeline }
        }
      }
      const { pcm, map } = window.timeline.slice(from - window.from, until - window.from)
      if (window.until <= until) window = undefined
      signal.throwIfAborted()
      // For an unsliced, freshly extracted chunk FFmpeg already wrote this exact PCM.
      if (pcm.length && pcm.length !== decodedBytes) await fs.writeFile(wav, subtitleWav(pcm), { signal })
      signal.throwIfAborted()
      expected = end
      return { from, ...(map && { map }), ...(!pcm.length && { empty: true }) }
    }
  }
}
