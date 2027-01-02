import { formatNoteTime } from '@shared/videoNoteTime'

export function playbackTime(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '未知'
  const seconds = Math.max(0, Math.floor(value))
  return `${Math.floor(seconds / 3600).toString().padStart(2, '0')}:${Math.floor(seconds / 60 % 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
}

/** Round only the display. Frame requests and saved clip boundaries keep their milliseconds. */
export function clipTime(ms: number): string {
  const tenths = Math.round(ms / 100)
  return formatNoteTime(Math.floor(tenths / 10) * 1000) + '.' + tenths % 10
}

export function clipTimes({ startMs, endMs }: { startMs: number; endMs: number | null }): string {
  return endMs == null ? clipTime(startMs) : clipTime(startMs) + '–' + clipTime(endMs)
}
