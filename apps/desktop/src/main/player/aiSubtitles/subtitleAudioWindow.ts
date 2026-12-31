import fs from 'node:fs/promises'
import { isSubtitleReadTimeout, SubtitleRangeError, SubtitleStreamError } from './strmSubtitleSource'
import { readMonoPcm } from '../../services/localModels/haasAudio'
import { LocalModelProcessFailure } from '../../services/localModels/processRunner'
import { SUBTITLE_CHUNK_SECONDS, SUBTITLE_CONTEXT_SECONDS } from './subtitleDocument'
import { checkAudioRead } from './subtitleAudioDecoder'
import type { openSubtitleAudioStream } from './subtitleAudioStream'
import { maxSubtitlePcmBytes, SubtitleAudioError, subtitleAudioTimeline, subtitleSampleRate as rate,
  timelineFromFrames, type SubtitleAudioTiming } from './subtitleAudioTimeline'

const bytesPerSecond = rate * 2
const localWindow = 10 * SUBTITLE_CHUNK_SECONDS
const networkWindow = 3 * SUBTITLE_CHUNK_SECONDS
const maxWavBytes = (seconds: number) => Math.max(maxSubtitlePcmBytes, Math.ceil(seconds * 1.2 * bytesPerSecond)) + 65536

type Extract = (from: number, seconds: number, maxBytes: number, diagnostic: (text: string) => void) => Promise<string>
export interface AudioTrackRange { start: number; end: number }
interface Window {
  from: number
  until: number
  through: number
  damaged: boolean
  estimated?: boolean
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
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(bytesPerSecond, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(pcm.length, 40)
  pcm.copy(wav, 44)
  return wav
}

async function decode(from: number, until: number, wav: string, signal: AbortSignal, extract: Extract,
  range: AudioTrackRange, coreEnd: number, single: boolean): Promise<Window> {
  const seconds = until - from
  const limit = maxWavBytes(seconds)
  let diagnostic = ''
  const stats = await extract(from, seconds, limit, text => { diagnostic = text })
  signal.throwIfAborted()
  const damaged = checkAudioRead(diagnostic)
  if ((await fs.stat(wav)).size > limit) throw new SubtitleAudioError('limit')
  const bytes = await fs.readFile(wav, { signal })
  let pcm: Buffer
  try { pcm = readMonoPcm(bytes) }
  catch { throw new SubtitleAudioError('incomplete') }
  signal.throwIfAborted()
  if (single && pcm.length > maxSubtitlePcmBytes) throw new SubtitleAudioError('limit')
  let timeline: Window['timeline'], estimated = false
  try {
    timeline = subtitleAudioTimeline(stats, pcm, seconds)
    // Some containers repeat/reset PTS while delivering a full-length PCM
    // stream. A physically full read with a stalled clock can still be used.
    if (from + timeline.coverage + 0.5 < coreEnd && Math.max(from, range.start) + pcm.length / bytesPerSecond >= coreEnd) {
      throw new SubtitleAudioError('timeline')
    }
  } catch (cause) {
    // A valid WAV is sufficient for recognition. Never extrapolate a broken
    // clock across a read-ahead window; re-anchor it at each independent seek.
    if (!single || !pcm.length || !(cause instanceof SubtitleAudioError)) throw cause
    estimated = true
    const pts = Math.round(Math.max(0, range.start - from) * rate)
    timeline = timelineFromFrames([{ pts, offset: 0, until: pcm.length / 2 }], pcm, seconds)
  }
  return { from, until, through: from + timeline.coverage, timeline, damaged, estimated }
}

type Stream = ReturnType<typeof openSubtitleAudioStream>
type OpenStream = (locator: string, index: number, from: number) => Stream

function selectAudio(data: Window, from: number, until: number, left: number, right: number, short: boolean) {
  const gap = data.timeline.missingSeconds(left - data.from, right - data.from)
  const partial = short || (data.damaged && gap > Math.min(0.25, (right - left) * 0.05))
  if (gap >= right - left - 0.5 / rate) {
    if (partial || data.through < right - 0.5 / rate) throw new SubtitleAudioError('incomplete')
    // A clean timeline continued past a genuine hole. Passing only the two
    // context tails to ASR could repeat dialogue across the empty interval.
    return { pcm: Buffer.alloc(0), map: undefined, gap, partial: false, estimated: false }
  }
  const slice = data.timeline.slice(from - data.from, until - data.from)
  return { ...slice, gap, partial, estimated: data.estimated }
}

function canRetryShortRead(error: unknown): boolean {
  return error instanceof SubtitleRangeError || isSubtitleReadTimeout(error)
    || error instanceof LocalModelProcessFailure && error.exitCode != null
    || error instanceof SubtitleAudioError && error.reason !== 'extract'
}

// Local files use one flow-controlled decoder. Random access, network grants
// and recovery stay independent and bounded by the existing window budgets.
export function createSubtitleAudioWindow(duration?: number, realtime = false, track?: AudioTrackRange, open?: OpenStream) {
  const range = track ?? { start: 0, end: duration ?? Infinity }
  let window: Window | undefined
  let stream: Stream | undefined
  let source: { locator: string; index: number } | undefined
  let expected: number | undefined
  let nextNetworkSeconds = SUBTITLE_CHUNK_SECONDS
  let streaming = true, readAhead = true

  function closeStream(): Promise<void> | undefined {
    const current = stream
    stream = undefined
    return current?.close()
  }
  function clear() {
    window = undefined
    source = undefined
    expected = undefined
    streaming = readAhead = true
    nextNetworkSeconds = SUBTITLE_CHUNK_SECONDS
    return closeStream()
  }
  return {
    clear,
    async prepare(locator: string, index: number, start: number, end: number, wav: string,
      signal: AbortSignal, extract: Extract): Promise<SubtitleAudioTiming> {
      signal.throwIfAborted()
      if (source?.locator !== locator || source.index !== index) {
        await clear()
        source = { locator, index }
      }
      const from = Math.max(0, start - SUBTITLE_CONTEXT_SECONDS), until = end + SUBTITLE_CONTEXT_SECONDS
      const network = /^https?:\/\//i.test(locator)
      const left = Math.max(start, range.start), right = Math.min(end, range.end)
      if (right <= left) {
        await closeStream()
        return { from, empty: true }
      }
      const sequential = start === expected
      if (!sequential && stream) await closeStream()
      const immediate = !readAhead || !sequential && (realtime || network || start !== 0)
      let decodedBytes = 0
      const read = async (to: number): Promise<Window> => {
        signal.throwIfAborted()
        decodedBytes = 0 // Even a failed extraction may overwrite the previous WAV.
        const result = await decode(from, to, wav, signal, extract, range, right, to === until)
        decodedBytes = result.timeline.byteLength
        return result
      }
      const short = (data: Window): boolean => !!(duration || track) && data.through + 0.5 < right
      const select = (data: Window) => selectAudio(data, from, until, left, right, short(data))
      type Slice = ReturnType<typeof select>
      // A second read can replace the WAV even when it fails. Restore the
      // retained samples explicitly, including when both WAVs have equal size.
      const retain = (excerpt: Slice): Slice => { decodedBytes = 0; return excerpt }

      const seek = async (): Promise<Slice> => {
        const cached = window && window.from <= from && window.until >= until ? window : undefined
        window = undefined
        const seconds = network ? nextNetworkSeconds : localWindow
        const through = immediate || !duration ? end : Math.max(end, Math.min(duration, start + seconds))
        const began = performance.now()
        let extended = false
        try {
          let data = cached ?? await read(through + SUBTITLE_CONTEXT_SECONDS)
          let selected: Slice | undefined
          // A clean read can end inside a timestamp hole. Look one chunk
          // further for evidence of resumed audio before marking a gap.
          if (track && short(data)) {
            const to = Math.min(until + SUBTITLE_CHUNK_SECONDS, track.end, duration ?? Infinity)
            if (to > data.until) {
              extended = true
              let excerpt: Slice | undefined
              try { excerpt = select(data) }
              catch (error) { if (!(error instanceof SubtitleAudioError)) throw error }
              try {
                data = await read(to)
                selected = select(data)
              } catch (error) {
                signal.throwIfAborted()
                if (!excerpt || error instanceof SubtitleStreamError && !(error instanceof SubtitleRangeError)) throw error
                return retain(excerpt)
              }
              if (excerpt && selected.gap > excerpt.gap) return retain(excerpt)
            }
          }
          selected ??= select(data)
          if (network && !cached) {
            const elapsed = Math.max(1, performance.now() - began)
            const estimate = (data.until - SUBTITLE_CONTEXT_SECONDS - start) * 30000 / elapsed
            const chunks = Math.max(1, Math.floor(estimate / SUBTITLE_CHUNK_SECONDS))
            nextNetworkSeconds = Math.min(networkWindow, chunks * SUBTITLE_CHUNK_SECONDS)
          }
          if (data.until > until && !selected.partial) window = data
          return selected
        } catch (error) {
          signal.throwIfAborted()
          const expanded = cached ? cached.from < from || cached.until > until : through > end
          if (extended || !expanded || !canRetryShortRead(error)) throw error
          nextNetworkSeconds = SUBTITLE_CHUNK_SECONDS
          return select(await read(until))
        }
      }

      const sequentialRead = async (startStream: OpenStream): Promise<Slice> => {
        window = undefined
        let excerpt: Slice | undefined
        try {
          signal.throwIfAborted()
          stream ??= startStream(locator, index, from)
          const data = await stream.read(from, until, signal)
          excerpt = select({ ...data, until })
          if (!excerpt.partial) return excerpt
        } catch (error) {
          if (signal.aborted || error instanceof SubtitleStreamError) {
            await closeStream()
            signal.throwIfAborted()
            throw error
          }
        }
        // Switch to independent seeks for this source. Give the current chunk
        // one direct read, retaining the excerpt with the best core coverage.
        await closeStream()
        streaming = false
        try {
          const direct = select(await read(until))
          if (!excerpt || (direct.pcm.length && direct.gap <= excerpt.gap)) return direct
        } catch (error) {
          signal.throwIfAborted()
          if (!excerpt || error instanceof SubtitleStreamError) throw error
        }
        return retain(excerpt)
      }

      const slice = open && streaming && !network && duration && !immediate
        ? await sequentialRead(open) : await seek()
      signal.throwIfAborted()
      const { pcm, map, partial, estimated } = slice
      if (pcm.length && pcm.length !== decodedBytes) await fs.writeFile(wav, subtitleWav(pcm), { signal })
      signal.throwIfAborted()
      expected = end
      // A persistently unusable clock must not cost another five-minute
      // extraction per chunk. Resume read-ahead after a reliable short read.
      readAhead = !partial && !estimated
      return { from, ...(map && { map }), ...(!pcm.length && { empty: true }),
        ...(partial ? { quality: 'partial' } : estimated ? { quality: 'estimated' } : {}) }
    }
  }
}
