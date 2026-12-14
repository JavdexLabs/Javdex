import { useLayoutEffect, useMemo, useState, type CSSProperties, type RefObject } from 'react'
import { api } from '../api'
import { playbackTime } from './playbackTime'
import { createSeekPreviewQueue } from './seekPreviewQueue'
import styles from './PlaybackPanel.module.css'

interface Props {
  range: RefObject<HTMLInputElement>
  sessionId: string
  presentation: 'expanded' | 'fullscreen' | null
  suspended: boolean
  images: 'local' | 'network' | null
}

/** Observe the native slider without changing its value, pointer capture or seek commit. */
export default function SeekPreview({ range, sessionId, presentation, suspended, images }: Props): JSX.Element | null {
  const [point, setPoint] = useState<{ x: number; seconds: number } | null>(null)
  const [image, setImage] = useState<string | null>(null)
  // Keep completed thumbnails across transient buffering, seeks and fullscreen chrome changes.
  const queue = useMemo(() => images && createSeekPreviewQueue(
    (time, exact) => api.playback.seekPreview(sessionId, time, exact), setImage,
    images === 'network' ? () => { void api.playback.seekPreview(sessionId, null, false).catch(() => {}) } : undefined
  ), [images, sessionId])
  useLayoutEffect(() => {
    setPoint(null)
    setImage(null)
    const input = range.current
    const track = input?.parentElement
    if (!presentation || !input || !track) return
    const thumb = parseFloat(getComputedStyle(input).getPropertyValue('--playback-thumb')) || 0
    let dragging = false
    function hide(): void {
      dragging = false
      queue?.hide()
      setPoint(null)
      setImage(null)
    }
    const update = (clientX?: number): void => {
      const rect = input.getBoundingClientRect()
      const width = rect.width - thumb
      const max = Number(input.max)
      if (input.disabled || width <= 0 || !(max > 0)) return hide()
      const start = rect.left + thumb / 2
      const ratio = clientX == null ? input.valueAsNumber / max : Math.min(1, Math.max(0, (clientX - start) / width))
      const seconds = Math.min(max, Math.round(ratio * max * 10) / 10)
      const x = start + ratio * width - track.getBoundingClientRect().left
      setPoint({ x, seconds })
      if (!suspended) queue?.move(seconds, x)
    }
    const move = (event: PointerEvent): void => { if (!dragging) update(event.clientX) }
    const down = (event: PointerEvent): void => { dragging = true; update(event.clientX) }
    const change = (): void => { if (dragging) update() }
    const leave = (): void => { if (!dragging) hide() }
    const events = new AbortController()
    const options = { signal: events.signal }
    input.addEventListener('pointerenter', move, options)
    input.addEventListener('pointermove', move, options)
    input.addEventListener('pointerdown', down, options)
    input.addEventListener('input', change, options)
    input.addEventListener('pointerleave', leave, options)
    input.addEventListener('pointerup', hide, options)
    input.addEventListener('pointercancel', hide, options)
    input.addEventListener('keydown', hide, options)
    window.addEventListener('blur', hide, options)
    window.addEventListener('resize', hide, options)
    return () => { events.abort(); queue?.hide() }
  }, [range, presentation, queue, suspended])

  if (!presentation || !point) return null
  return <div className={styles.seekPreview} aria-hidden="true" data-seek-preview=""
    style={{ '--preview-x': point.x + 'px' } as CSSProperties}>
    {images && image && <img src={image} alt="" draggable={false} />}
    <span>{playbackTime(point.seconds)}</span>
  </div>
}
