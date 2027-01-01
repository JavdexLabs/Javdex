import { useRef, type PointerEvent, type RefObject } from 'react'
import { formatNoteTime } from '@shared/videoNoteTime'
import type { NoteBounds } from '../notes/VideoNoteEditor'
import styles from './PlaybackNotes.module.css'

export function markerTime(track: HTMLElement, clientX: number, duration: number) {
  const { left, width } = track.getBoundingClientRect()
  const thumb = typeof getComputedStyle === 'function' ? parseFloat(getComputedStyle(track).getPropertyValue('--playback-thumb')) || 0 : 0
  const ratio = Math.min(1, Math.max(0, (clientX - left - thumb / 2) / Math.max(1, width - thumb)))
  return Math.round(ratio * duration * 1000)
}

export default function MarkerHandles({ bounds, duration, range }: {
  bounds: NoteBounds; duration: number; range: RefObject<HTMLInputElement>
}) {
  const pointer = useRef<{ id: number; x: number }>()
  const { startMs, endMs, setStart, setEnd } = bounds
  const length = Math.round(duration * 1000)
  const percent = (time: number) => Math.min(100, time * 100 / length)
  const midpoint = startMs != null && endMs != null && startMs <= endMs ? percent((startMs + endMs) / 2) : null
  function handle(start: boolean, time: number) {
    const change = (next: number) => {
      const min = start ? 0 : (startMs ?? 0) + 1
      const max = start ? Math.min(length, endMs ?? length) - 1 : length
      const value = Math.max(min, Math.min(next, max))
      if (start) setStart(formatNoteTime(value))
      else setEnd(formatNoteTime(value))
    }
    const move = (event: PointerEvent<HTMLButtonElement>) => {
      if (!range.current || pointer.current?.id !== event.pointerId || pointer.current.x === event.clientX) return
      pointer.current.x = event.clientX
      change(markerTime(range.current, event.clientX, duration))
    }
    const control = <button type="button" className={styles.handle} aria-label={start ? '拖动起点' : '拖动终点'}
      title={formatNoteTime(time)} style={{ left: percent(time) + '%' }}
      onPointerDown={event => {
        event.preventDefault()
        pointer.current = { id: event.pointerId, x: event.clientX }
        event.currentTarget.setPointerCapture(event.pointerId)
      }} onPointerMove={move} onPointerUp={event => { move(event); pointer.current = undefined }}
      onPointerCancel={() => { pointer.current = undefined }}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        event.stopPropagation()
        change(time + (event.key === 'ArrowLeft' ? -100 : 100))
      }} />
    // Split overlapping hit targets at the midpoint, keeping the grips on the exact time coordinates.
    const clipPath = midpoint === null ? undefined : start
      ? 'inset(-50% ' + (100 - midpoint) + '% -50% -50%)'
      : 'inset(-50% -50% -50% ' + midpoint + '%)'
    return <div className={styles.handleZone} style={{ clipPath }}>{control}</div>
  }
  return <div className={styles.handles}>
    {startMs != null && handle(true, startMs)}
    {endMs != null && handle(false, endMs)}
  </div>
}
