export class SubtitleAudioError extends Error {
  constructor(reason: 'extract' | 'retry' | 'limit' | 'timeline') {
    super({
      extract: '音频提取失败，请检查文件和音轨',
      retry: '音频提取失败，无法按时间戳重新解码',
      limit: '音频提取失败，单段解码结果仍超限',
      timeline: '音频提取失败，时间戳与解码音频不匹配'
    }[reason])
  }
}

type MapInterval = (start: number, end: number) => [number, number]
export interface SubtitleAudioTiming {
  from: number
  map?: MapInterval
}

// FFmpeg reports the final resampled frames, including the trimmed last frame.
// Sample offsets are contiguous even when presentation timestamps repeat or jump.
export function subtitleAudioTimeline(stats: string, samples: number, seconds: number): MapInterval {
  const rate = 16000
  const frames: Array<{ offset: number; until: number; pts: number }> = []
  let next = 0
  const limit = Math.ceil(seconds * rate) + 1
  if (!samples || stats.length > 512 * 1024) throw new SubtitleAudioError('timeline')
  for (const line of stats.trim().split(/\r?\n/)) {
    const match = /^(\d+) 1\/16000 (\d+) (\d+)$/.exec(line)
    if (!match) throw new SubtitleAudioError('timeline')
    const pts = Number(match[1]), size = Number(match[2]), offset = Number(match[3])
    if (offset !== next || size <= 0 || pts + size > limit || next + size > samples) throw new SubtitleAudioError('timeline')
    next += size
    frames.push({ offset, until: next, pts })
  }
  if (next !== samples) throw new SubtitleAudioError('timeline')
  return (start, end) => {
    const first = Math.max(0, Math.round(start * rate)), last = Math.min(samples, Math.round(end * rate))
    let low = 0, high = frames.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (frames[mid].until <= first) low = mid + 1
      else high = mid
    }
    // Use the extent of the audible samples, not the PTS of the next frame at an
    // exclusive end boundary. Even a backwards jump must not invert a short cue.
    let from = Infinity, to = -Infinity
    for (let i = low; i < frames.length && frames[i].offset < last; i++) {
      const frame = frames[i]
      from = Math.min(from, frame.pts + Math.max(first - frame.offset, 0))
      to = Math.max(to, frame.pts + Math.min(last, frame.until) - frame.offset)
    }
    return [from / rate, to / rate]
  }
}
