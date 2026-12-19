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
export interface SubtitleAudioTiming {
  from: number
  map?: MapInterval
  empty?: boolean
}

const rate = 16000
export const maxSubtitlePcmBytes = 60 * rate * 2
type Frame = { offset: number; until: number; pts: number }

function intervalMap(frames: Frame[], samples: number): MapInterval {
  return (start, end) => {
    const first = Math.max(0, Math.round(start * rate)), last = Math.min(samples, Math.round(end * rate))
    let low = 0, high = frames.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (frames[mid].until <= first) low = mid + 1
      else high = mid
    }
    // The exclusive end belongs to the last audible sample, not the next frame.
    let from = Infinity, to = -Infinity
    for (let i = low; i < frames.length && frames[i].offset < last; i++) {
      const frame = frames[i]
      from = Math.min(from, frame.pts + Math.max(first - frame.offset, 0))
      to = Math.max(to, frame.pts + Math.min(last, frame.until) - frame.offset)
    }
    return from < to ? [from / rate, to / rate] : [0, 0]
  }
}

// FFmpeg's {sn} counts decoded samples, whereas {pts} is relative to the seek.
// Coalesce adjacent runs so ordinary linear windows need just one slice and no map.
export function subtitleAudioTimeline(stats: string, pcm: Buffer, seconds: number) {
  const limit = Math.round(seconds * rate)
  const frames: Frame[] = []
  let next = 0
  if (stats.length > 512 * 1024 * Math.max(1, seconds / 60)) throw new SubtitleAudioError('limit')
  for (const line of stats.trim().split(/\r?\n/)) {
    if (!line && !pcm.length) continue
    const match = /^(-?\d+) 1\/16000 (\d+) (\d+)$/.exec(line)
    if (!match) throw new SubtitleAudioError('timeline')
    const pts = Number(match[1]), size = Number(match[2]), offset = Number(match[3])
    if (offset !== next || size <= 0 || next + size > pcm.length / 2) {
      throw new SubtitleAudioError('timeline')
    }
    next += size
    const previous = frames.at(-1)
    if (previous && previous.pts + previous.until - previous.offset === pts) previous.until = next
    else frames.push({ offset, until: next, pts })
  }
  if (next * 2 !== pcm.length) throw new SubtitleAudioError('timeline')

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
    // Recovery still requires an interior gap with audio on both sides. Count
    // any clock offset at the edges against the same budget as the lost packets.
    hasSmallGap(start: number, end: number): boolean {
      if (frames.length < 2) return false
      let missing = Math.max(0, frames[0].pts - Math.round(start * rate)) + Math.max(0, Math.round(end * rate) - coverage)
      for (let i = 1; i < frames.length; i++) {
        const previous = frames[i - 1]
        const gap = frames[i].pts - (previous.pts + previous.until - previous.offset)
        if (gap <= 0) return false
        missing += gap
      }
      // At most 250 ms in total, and never more than 5% of a short clip.
      return missing <= rate / 4 && missing <= (end - start) * rate * 0.05
    },
    slice(start: number, end: number): { pcm: Buffer; map?: MapInterval } {
      const first = Math.round(start * rate), last = Math.min(limit, Math.round(end * rate))
      const parts: Buffer[] = [], selected: Frame[] = []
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
