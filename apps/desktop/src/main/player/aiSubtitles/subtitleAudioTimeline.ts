import { SUBTITLE_CONTEXT_SECONDS } from './subtitleDocument'

export class SubtitleAudioError extends Error {
  constructor(readonly reason: 'extract' | 'incomplete' | 'limit' | 'timeline') {
    super({
      extract: '音频提取失败，请检查文件和音轨',
      incomplete: '音频提取不完整，请检查源文件或网络连接',
      limit: '音频提取失败，单段解码结果仍超限',
      timeline: '音频提取失败，时间戳与解码音频不匹配'
    }[reason])
  }
}

type MapInterval = (start: number, end: number) => [number, number]
export type SubtitleAudioQuality = 'estimated' | 'partial'
export interface SubtitleAudioTiming {
  from: number
  mediaEnd?: number
  map?: MapInterval
  empty?: boolean
  quality?: SubtitleAudioQuality
}

export const subtitleSampleRate = 16000
const rate = subtitleSampleRate
export const maxSubtitlePcmBytes = 60 * rate * 2
export type AudioFrame = { offset: number; until: number; pts: number }

export function parseAudioFrame(line: string, offset: number): AudioFrame {
  const match = /^(-?\d+) 1\/16000 (\d+) (\d+)$/.exec(line)
  if (!match) throw new SubtitleAudioError('timeline')
  const pts = Number(match[1]), size = Number(match[2])
  if (!Number.isSafeInteger(pts) || !Number.isSafeInteger(size) || size <= 0 || Number(match[3]) !== offset) {
    throw new SubtitleAudioError('timeline')
  }
  return { offset, until: offset + size, pts }
}

function intervalMap(frames: AudioFrame[], samples: number): MapInterval {
  return (start, end) => {
    const first = Math.max(0, Math.round(start * rate)), last = Math.min(samples, Math.round(end * rate))
    let low = 0, high = frames.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (frames[mid].until <= first) low = mid + 1
      else high = mid
    }
    // The exclusive end belongs to the last audible sample, not the next frame.
    let from = Infinity, to = -Infinity, length = 0
    let best: { from: number; to: number; length: number } | undefined
    for (let i = low; i < frames.length && frames[i].offset < last; i++) {
      const frame = frames[i]
      const left = frame.pts + Math.max(first - frame.offset, 0)
      const right = frame.pts + Math.min(last, frame.until) - frame.offset
      // ASR sees adjacent PCM even across discontinuities. Anchor a cue to
      // the side with more speech instead of displaying it across a long hole.
      if (length && Math.max(left - to, from - right) > SUBTITLE_CONTEXT_SECONDS * rate) {
        if (!best || length > best.length) best = { from, to, length }
        from = Infinity; to = -Infinity; length = 0
      }
      from = Math.min(from, left)
      to = Math.max(to, right)
      length += right - left
    }
    if (best && best.length >= length) return [best.from / rate, best.to / rate]
    return from < to ? [from / rate, to / rate] : [0, 0]
  }
}

export function subtitleAudioTimeline(stats: string, pcm: Buffer, seconds: number) {
  const frames: AudioFrame[] = []
  let next = 0
  if (stats.length > 512 * 1024 * Math.max(1, seconds / 60)) throw new SubtitleAudioError('limit')
  for (const line of stats.trim().split(/\r?\n/)) {
    if (!line && !pcm.length) continue
    const frame = parseAudioFrame(line, next)
    frames.push(frame)
    next = frame.until
  }
  if (next * 2 !== pcm.length) throw new SubtitleAudioError('timeline')
  return timelineFromFrames(frames, pcm, seconds)
}

// {sn} counts samples in decode order. {pts} is presentation time relative to
// the seek. Compare to the start of the run so rounding cannot accumulate drift.
export function timelineFromFrames(input: AudioFrame[], pcm: Buffer, seconds: number) {
  const limit = Math.round(seconds * rate)
  const frames: AudioFrame[] = []
  for (const frame of input) {
    const previous = frames.at(-1)
    if (previous && Math.abs(previous.pts + previous.until - previous.offset - frame.pts) <= 1) previous.until = frame.until
    else frames.push({ ...frame })
  }

  // -t limits decoded duration, not necessarily the end PTS. Check each
  // continuous run after merging so splitting a boundary frame cannot change
  // the result. Only its overlap with the window contributes to coverage.
  let coverage = 0
  for (const frame of frames) {
    const end = frame.pts + frame.until - frame.offset
    if (end <= 0 || frame.pts >= limit) throw new SubtitleAudioError('timeline')
    coverage = Math.max(coverage, Math.min(limit, end))
  }

  return {
    byteLength: pcm.length,
    coverage: coverage / rate,
    // Measure only the requested core. Overlaps cannot compensate for a hole,
    // nor does a broken packet in the optional context invalidate the core.
    missingSeconds(start: number, end: number): number {
      let cursor = Math.round(start * rate), missing = 0
      const last = Math.round(end * rate)
      for (const frame of [...frames].sort((a, b) => a.pts - b.pts)) {
        if (cursor >= last || frame.pts >= last) break
        missing += Math.max(0, frame.pts - cursor)
        cursor = Math.max(cursor, frame.pts + frame.until - frame.offset)
      }
      return (missing + Math.max(0, last - cursor)) / rate
    },
    slice(start: number, end: number): { pcm: Buffer; map?: MapInterval } {
      const first = Math.round(start * rate), last = Math.min(limit, Math.round(end * rate))
      const parts: Buffer[] = [], selected: AudioFrame[] = []
      let samples = 0, rangeStart = 0, rangeEnd = 0
      for (const frame of frames) {
        // Select by presentation time, preserving decode order even across backwards jumps.
        const left = frame.offset + (first === 0 ? 0 : Math.max(0, first - frame.pts))
        const right = Math.min(frame.until, frame.offset + last - frame.pts)
        if (left >= right) continue
        if (rangeEnd !== left) {
          if (rangeEnd > rangeStart) parts.push(pcm.subarray(rangeStart * 2, rangeEnd * 2))
          rangeStart = left
        }
        rangeEnd = right
        // A resampler frame can straddle zero after a short first frame. Keep its
        // samples in the WAV but exclude the preroll from the subtitle time map.
        const pts = frame.pts + left - frame.offset - first
        const offset = samples + Math.max(0, -pts)
        samples += right - left
        selected.push({ offset, until: samples, pts: Math.max(0, pts) })
      }
      if (samples * 2 > maxSubtitlePcmBytes) throw new SubtitleAudioError('limit')
      const tail = pcm.subarray(rangeStart * 2, rangeEnd * 2)
      const audio = parts.length ? Buffer.concat([...parts, tail]) : tail
      if (selected.every(frame => frame.offset === frame.pts)) return { pcm: audio }
      return { pcm: audio, map: intervalMap(selected, samples) }
    }
  }
}
