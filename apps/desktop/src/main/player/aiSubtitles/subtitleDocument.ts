import type { SubtitleAudioTiming } from './subtitleAudioTimeline'

export interface SubtitleCue {
  start: number
  end: number
  japanese: string
  chinese?: string
}
export type SubtitleDisplay = 'bilingual' | 'chinese' | 'japanese'
export const SUBTITLE_CHUNK_SECONDS = 30
export const SUBTITLE_CONTEXT_SECONDS = 3

function cleanText(value: string): string {
  return value.replace(/\[[A-Z_]+\]/g, '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 1800)
}

interface RecognizedSegment { text: string; start: number; end: number; speechEnd?: number }
const maxEstimatedCueSeconds = 6

/** Both recognition engines report offsets into the prepared PCM, including context. */
export function subtitleCues(segments: RecognizedSegment[], timing: SubtitleAudioTiming, start: number, end: number,
  estimated?: () => void): SubtitleCue[] {
  const result: SubtitleCue[] = [], untimed: string[] = []
  const limit = Math.min(end, timing.mediaEnd ?? Infinity)
  let cursor = start, deadline = limit, usedEstimate = false
  // Only interpolate text for which the recognizer returned no usable timing.
  // Valid cues from the neighbouring context keep their original ownership.
  const placeUntimed = (before: number): void => {
    if (!untimed.length) return
    const step = (Math.min(deadline, before) - cursor) / untimed.length
    if (step <= 0) return
    usedEstimate = true
    for (const [index, japanese] of untimed.entries()) {
      const from = cursor + index * step
      result.push({ start: from, end: from + Math.min(step, maxEstimatedCueSeconds), japanese })
    }
    untimed.length = 0
    deadline = limit
  }
  // If there is no free time between two anchors, join the words at the
  // shared boundary instead of moving them into silence after the sentence.
  const takeRemaining = (): string => {
    if (!untimed.length) return ''
    usedEstimate = true
    deadline = limit
    return untimed.splice(0).join('')
  }
  for (const segment of segments) {
    const japanese = cleanText(segment.text)
    if (!japanese) continue
    const { start: begin, end: finish } = segment
    if (!Number.isFinite(begin) || !Number.isFinite(finish) || finish <= begin) {
      // A zero-length punctuation token can be the tail of a sentence in
      // the previous context. Never stretch it into the next silence.
      const punctuation = !/[\p{L}\p{N}]/u.test(japanese)
      if (Number.isFinite(begin) && begin >= 0) {
        const until = segment.speechEnd ?? begin + 0.001
        const [point, after] = timing.map ? timing.map(begin, until) : [begin, until]
        const anchor = timing.from + point
        const previous = result.at(-1)
        if (punctuation && previous && Math.abs(previous.end - anchor) < 0.001 && !previous.japanese.endsWith(japanese)) {
          previous.japanese = cleanText(previous.japanese + japanese)
        }
        const owner = segment.speechEnd == null ? anchor : timing.from + (point + after) / 2
        if (punctuation || point >= after || owner < start || owner >= end) continue
        placeUntimed(anchor)
        cursor = Math.max(cursor, anchor)
        if (segment.speechEnd != null) deadline = Math.min(deadline, timing.from + after)
      }
      if (punctuation) continue
      untimed.push(japanese)
      continue
    }
    const [left, right] = timing.map ? timing.map(begin, finish) : [begin, finish]
    const from = Math.max(0, timing.from + left), to = Math.min(timing.mediaEnd ?? Infinity, timing.from + right)
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue
    placeUntimed(from)
    cursor = Math.max(cursor, to)
    const midpoint = (from + to) / 2
    if (midpoint >= start && midpoint < end) {
      result.push({ start: from, end: to, japanese: untimed.length ? cleanText(takeRemaining() + japanese) : japanese })
    }
  }
  placeUntimed(limit)
  const last = result.at(-1)
  if (last && untimed.length) last.japanese = cleanText(last.japanese + takeRemaining())
  if (usedEstimate) estimated?.()
  return result
}

function whisperTime(milliseconds: unknown, formatted: unknown): number {
  if (typeof milliseconds === 'number' && Number.isFinite(milliseconds)) return milliseconds / 1000
  const match = typeof formatted === 'string' && /^(\d+):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(formatted)
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000 : NaN
}

export function parseWhisperCues(value: unknown, timing: SubtitleAudioTiming, start: number, end: number,
  estimated?: () => void): SubtitleCue[] {
  if (!value || typeof value !== 'object') throw new Error('日语识别结果格式无效')
  const segments = (value as { transcription?: unknown }).transcription
  if (!Array.isArray(segments) || segments.length > 1000) throw new Error('日语识别结果格式无效')
  const rows = segments.map(segment => {
    if (!segment || typeof segment.text !== 'string') throw new Error('日语识别结果缺少文本')
    const start = whisperTime(segment.offsets?.from, segment.timestamps?.from)
    const end = whisperTime(segment.offsets?.to, segment.timestamps?.to)
    if (end <= start && segment.timestamps) {
      const from = whisperTime(undefined, segment.timestamps.from), to = whisperTime(undefined, segment.timestamps.to)
      if (to > from) return { text: segment.text, start: from, end: to }
    }
    return { text: segment.text, start, end }
  })
  return subtitleCues(rows, timing, start, end, estimated)
}
const timestamp = (seconds: number): string => {
  const ticks = Math.max(0, Math.round(seconds * 100))
  return `${Math.floor(ticks / 360000)}:${String(Math.floor(ticks / 6000) % 60).padStart(2, '0')}:${String(Math.floor(ticks / 100) % 60).padStart(2, '0')}.${String(ticks % 100).padStart(2, '0')}`
}
// Model output is text, never executable ASS overrides or subtitle file metadata.
const escapeAss = (value: string): string => value.replace(/\\/g, '\uFF3C').replace(/\{/g, '\uFF5B').replace(/\}/g, '\uFF5D').replace(/[\r\n]+/g, '\\N')
export function orderedCues(cues: SubtitleCue[]): SubtitleCue[] {
  const result: SubtitleCue[] = []
  for (const cue of [...cues].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const previous = result.at(-1)
    if (previous && previous.japanese === cue.japanese && Math.abs(previous.start - cue.start) < 1 && cue.start < previous.end) {
      if (!previous.chinese && cue.chinese) previous.chinese = cue.chinese
      continue
    }
    result.push({ ...cue })
  }
  return result
}
export function renderSubtitleAss(cues: SubtitleCue[], display: SubtitleDisplay, fontSize = 42): string {
  const size = Math.max(20, Math.min(72, fontSize))
  // Bottom-center at 5% of the 1080-line ASS canvas, close to mpv's 34/720 default margin.
  const bottomMargin = 54
  const header = `[Script Info]\nTitle: AI 日中字幕\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 0\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,sans-serif,${size},&H00FFFFFF,&H00FFFFFF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,60,60,${bottomMargin},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`
  return header + orderedCues(cues).map(cue => {
    const ja = escapeAss(cue.japanese), zh = cue.chinese ? escapeAss(cue.chinese) : null
    const text = display === 'japanese' ? ja : display === 'chinese' ? zh ?? ja
      : zh ? `${zh}\\N{\\fs${Math.round(size * 0.8)}}${ja}` : ja
    return `Dialogue: 0,${timestamp(cue.start)},${timestamp(cue.end)},Default,,0,0,0,,${text}\n`
  }).join('')
}
export function renderSubtitleSrt(cues: SubtitleCue[], display: SubtitleDisplay): string {
  const time = (seconds: number): string => {
    const milliseconds = Math.max(0, Math.round(seconds * 1000))
    return `${String(Math.floor(milliseconds / 3600000)).padStart(2, '0')}:${String(Math.floor(milliseconds / 60000) % 60).padStart(2, '0')}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0')},${String(milliseconds % 1000).padStart(3, '0')}`
  }
  return orderedCues(cues).map((cue, index) => {
    const ja = cue.japanese.replace(/[\r\n]+/g, ' '), zh = cue.chinese?.replace(/[\r\n]+/g, ' ')
    const text = display === 'japanese' ? ja : display === 'chinese' ? zh ?? ja : zh ? `${zh}\n${ja}` : ja
    return `${index + 1}\n${time(cue.start)} --> ${time(cue.end)}\n${text}\n`
  }).join('\n')
}
