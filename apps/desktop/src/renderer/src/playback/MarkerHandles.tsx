import { useImperativeHandle, useRef, type PointerEvent, type RefObject } from 'react'
import { formatNoteTime } from '@shared/videoNoteTime'
import type { NoteBounds } from '../notes/VideoNoteEditor'
import { clipTime } from './playbackTime'
import styles from './PlaybackNotes.module.css'

export function markerTime(track: HTMLElement, clientX: number, duration: number) {
  const { left, width } = track.getBoundingClientRect()
  const thumb = typeof getComputedStyle === 'function' ? parseFloat(getComputedStyle(track).getPropertyValue('--playback-thumb')) || 0 : 0
  const ratio = Math.min(1, Math.max(0, (clientX - left - thumb / 2) / Math.max(1, width - thumb)))
  return Math.round(ratio * duration * 1000)
}

export default function MarkerHandles({ bounds, duration, range, preview, hide }: {
  bounds: NoteBounds; duration: number; range: RefObject<HTMLInputElement>
  preview(timeMs: number, edge: string, timed?: boolean): void
  hide(): void
}) {
  const pointer = useRef<{ id: number; x: number }>()
  const { startMs, endMs, setStart, setEnd } = bounds
  const length = Math.round(duration * 1000)
  const percent = (time: number) => Math.min(100, time * 100 / length)
  const midpoint = startMs != null && endMs != null && startMs <= endMs ? percent((startMs + endMs) / 2) : null
  const edgeLabel = (start: boolean) => start ? bounds.range ? '起点' : '书签' : '终点'
  function change(start: boolean, next: number, timed = false) {
    const min = start ? 0 : (startMs ?? 0) + 1
    const max = start ? Math.min(length, endMs ?? length) - 1 : length
    const value = Math.max(min, Math.min(next, max))
    if (start) setStart(formatNoteTime(value))
    else setEnd(formatNoteTime(value))
    preview(value, edgeLabel(start), timed)
  }
  useImperativeHandle(bounds.step, () => (edge, ms) => change(edge === 'start', ms, true))
  function handle(start: boolean, time: number) {
    const edge = edgeLabel(start)
    const move = (event: PointerEvent<HTMLButtonElement>) => {
      if (!range.current || pointer.current?.id !== event.pointerId || pointer.current.x === event.clientX) return
      pointer.current.x = event.clientX
      change(start, markerTime(range.current, event.clientX, duration))
    }
    const control = <button type="button" className={styles.handle} aria-label={start ? '拖动起点' : '拖动终点'}
      aria-description={bounds.range ? clipTime(time) : formatNoteTime(time)} style={{ left: percent(time) + '%' }}
      onPointerLeave={() => { if (!pointer.current) hide() }}
      onPointerDown={event => {
        if (event.button !== 0 || pointer.current) return
        event.preventDefault()
        pointer.current = { id: event.pointerId, x: event.clientX }
        event.currentTarget.setPointerCapture(event.pointerId)
        preview(time, edge)
      }} onPointerMove={event => {
        if (!pointer.current && !event.buttons) preview(time, edge)
        else move(event)
      }} onPointerUp={event => {
        if (pointer.current?.id !== event.pointerId) return
        move(event)
        pointer.current = undefined
        hide()
      }}
      onPointerCancel={() => { pointer.current = undefined; hide() }}
      onLostPointerCapture={() => { pointer.current = undefined; hide() }}
      onBlur={hide}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        event.stopPropagation()
        change(start, time + (event.key === 'ArrowLeft' ? -100 : 100))
      }} onKeyUp={hide} />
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
