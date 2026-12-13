export interface PlaybackDisc {
  id: number
  partNumber: number
  durationSeconds: number | null
  playable: boolean
}

/** The caller supplies only the current library, film and version. Never jump over a gap. */
export function adjacentDisc(discs: PlaybackDisc[], currentId: number, direction: 1 | -1): PlaybackDisc | string | null {
  const current = discs.find(disc => disc.id === currentId)
  if (!current) return null
  if (direction === -1 && current.partNumber === 1) return null
  if (direction === 1 && !discs.some(disc => disc.partNumber > current.partNumber)) return null
  const number = current.partNumber + direction
  const matches = discs.filter(disc => disc.partNumber === number)
  if (!matches.length) return `缺少 CD${number}，已停止连播`
  if (matches.length > 1) return `CD${number} 盘号重复，已停止连播`
  return matches[0].playable ? matches[0] : `CD${number} 不可用，已停止连播`
}

/** Positive offsets start at the next disc's beginning, negative ones count back from the previous disc's end. */
export function discSeekOffset(position: number, duration: number | null, delta: number): number | null {
  const target = position + delta
  if (delta < 0 && target < 0) return target
  if (delta > 0 && duration != null && duration > 0 && target >= duration) return target - duration
  return null
}

export function discSeekPosition(offset: number, duration: number | null): number | null {
  if (duration == null || !Number.isFinite(duration) || duration <= 0) return offset < 0 ? null : offset
  // A long step into a short disc must not seek straight to EOF and trigger another advance.
  return Math.max(0, Math.min(duration - 0.1, offset < 0 ? duration + offset : offset))
}

export function discDuration(seconds: number | null): string {
  if (!seconds || seconds < 0) return '—'
  const minutes = Math.floor(seconds / 60)
  const tail = String(Math.floor(seconds % 60)).padStart(2, '0')
  return minutes < 60 ? `${minutes}:${tail}` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${tail}`
}
