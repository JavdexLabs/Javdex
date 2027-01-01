const two = (value: number) => String(value).padStart(2, '0')

export function formatNoteTime(ms: number): string {
  const value = Math.round(Math.abs(ms))
  const seconds = Math.floor(value / 1000)
  const hours = Math.floor(seconds / 3600)
  const fraction = value % 1000
  return (ms < 0 ? '−' : '') + (hours ? two(hours) + ':' : '') +
    two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60) +
    (fraction ? '.' + String(fraction).padStart(3, '0').replace(/0+$/, '') : '')
}

export function noteTimes({ startMs, endMs }: { startMs: number | null; endMs: number | null }): string {
  if (startMs === null) return '影片笔记'
  return formatNoteTime(startMs) + (endMs === null ? '' : '–' + formatNoteTime(endMs))
}

export function parseNoteTime(text: string): number | null {
  const parts = text.trim().replaceAll('：', ':').split(':')
  if (parts.length > 3 || !/^\d+(\.\d{1,3})?$/.test(parts.at(-1)!)) return null
  const seconds = Number(parts.pop())
  if (parts.some(part => !/^\d+$/.test(part)) || (parts.length && seconds >= 60)) return null
  const minutes = Number(parts.pop() ?? 0)
  if (parts.length && minutes >= 60) return null
  const ms = Math.round((Number(parts[0] ?? 0) * 3600 + minutes * 60 + seconds) * 1000)
  return Number.isSafeInteger(ms) ? ms : null
}
