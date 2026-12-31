import { SUBTITLE_CHUNK_SECONDS } from './subtitleDocument'

/** The engine failed to start or respond, as opposed to rejecting one line. */
export class SubtitleTranslationUnavailable extends Error {}

export interface SubtitleGaps {
  audio: number[]
  recognition: number[]
  incomplete: number[]
  translation: number[]
}
export const emptySubtitleGaps = (): SubtitleGaps => ({ audio: [], recognition: [], incomplete: [], translation: [] })

function chunkTime(seconds: number): string {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
}

export function chunkInterval(index: number, duration: number, last = index): string {
  return `${chunkTime(index * SUBTITLE_CHUNK_SECONDS)}–${chunkTime(Math.ceil(Math.min(duration, (last + 1) * SUBTITLE_CHUNK_SECONDS)))}`
}

function intervals(indices: number[], duration: number): string {
  const ranges: string[] = []
  for (let i = 0; i < indices.length; i++) {
    if (ranges.length === 3) return ranges.join('、') + '等'
    const start = indices[i]
    while (indices[i + 1] === indices[i] + 1) i++
    ranges.push(chunkInterval(start, duration, indices[i]))
  }
  return ranges.join('、')
}

export function subtitleGapWarning(gaps: SubtitleGaps, duration: number): string {
  const labels = [
    [gaps.audio, '音频未能提取'], [gaps.incomplete, '音频不完整'], [gaps.recognition, '语音未能识别'],
    [gaps.translation, '缺少译文，已保留原文']
  ] as const
  return labels.filter(([indices]) => indices.length).map(([indices, label]) =>
    `${indices.length} 段${label}（${intervals(indices, duration)}）`).join('。') + '。'
}

/** A repair may improve a task-owned file, never silently widen its gaps. */
export function addsSubtitleGaps(previous: SubtitleGaps | undefined, current: SubtitleGaps): boolean {
  if (!previous) return true
  const missing = new Set([...previous.audio, ...previous.recognition])
  if ([...current.audio, ...current.recognition].some(index => !missing.has(index))) return true
  const incomplete = new Set([...missing, ...previous.incomplete])
  const untranslated = new Set([...missing, ...previous.translation])
  return current.incomplete.some(index => !incomplete.has(index))
    || current.translation.some(index => !untranslated.has(index))
}
