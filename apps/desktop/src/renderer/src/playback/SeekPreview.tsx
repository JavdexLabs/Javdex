import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { formatNoteTime } from '@shared/videoNoteTime'
import { api } from '../api'
import type { NoteBounds } from '../notes/VideoNoteEditor'
import ClipSelectionPreview, { type PendingClip } from './ClipSelectionPreview'
import MarkerHandles from './MarkerHandles'
import { clipTime, playbackTime } from './playbackTime'
import { createSeekPreviewQueue } from './seekPreviewQueue'
import styles from './PlaybackPanel.module.css'

type Display = (image: string | null) => void

// Each player has one decoder and one cache, including when the pointer changes sliders.
function sessionFrames(sessionId: string, images: 'local' | 'network') {
  let owner: { display: Display; dismiss(): void } | undefined
  const queue = createSeekPreviewQueue(
    (time, exact) => api.playback.seekPreview(sessionId, time, exact), image => owner?.display(image),
    images === 'network' ? () => { void api.playback.seekPreview(sessionId, null, false).catch(() => {}) } : undefined
  )
  return {
    move(display: Display, dismiss: () => void, seconds: number, x: number) {
      if (owner?.display !== display) {
        // A step preview can still be visible when the pointer moves to the cover slider.
        owner?.dismiss()
        owner = { display, dismiss }
      }
      queue.move(seconds, x)
    },
    hide(display: Display) {
      if (display !== owner?.display) return
      owner = undefined
      queue.hide()
    }
  }
}

const PreviewContext = createContext<{
  frames: ReturnType<typeof sessionFrames> | null
  suspended: boolean
  resourceId: number
} | null>(null)

export function SeekPreviewProvider({ sessionId, images, suspended, resourceId, children }: {
  sessionId: string
  resourceId: number
  suspended: boolean
  images: 'local' | 'network' | null
  children: ReactNode
}) {
  const frames = useMemo(() => images && sessionFrames(sessionId, images), [images, sessionId])
  return <PreviewContext.Provider value={{ frames, suspended, resourceId }}>{children}</PreviewContext.Provider>
}

interface Point {
  x: number
  ms: number
  label: string
  timed?: boolean
  cover?: { top: number; bottom: number }
}

/** Observe movement without changing the native slider value, pointer capture or seek commit. */
export function useRangePreview(range: RefObject<HTMLInputElement>, presentation: 'expanded' | 'fullscreen' | 'cover' | null,
  resourceId?: number, hidden = false) {
  const session = useContext(PreviewContext)
  const cover = presentation === 'cover'
  const useSession = !cover || session?.resourceId === resourceId
  const frames = useSession && !hidden ? session?.frames : null
  const suspended = useSession && session?.suspended
  const [point, setPoint] = useState<Point | null>(null)
  const [image, setImage] = useState<string | null>(null)
  const hide = useCallback(() => {
    frames?.hide(setImage)
    setPoint(null)
    setImage(null)
  }, [frames])

  useLayoutEffect(() => {
    if (!point?.timed) return
    const timer = setTimeout(hide, 1600)
    return () => clearTimeout(timer)
  }, [point, hide])

  const update = useCallback((clientX?: number, boundary?: { ms: number; edge: string; timed?: boolean }) => {
    const input = range.current
    if (!presentation || !input || input.disabled) return hide()
    const rect = input.getBoundingClientRect()
    const thumb = typeof getComputedStyle === 'function' ? parseFloat(getComputedStyle(input).getPropertyValue('--playback-thumb')) || 0 : 0
    const width = rect.width - thumb
    const min = Number(input.min || 0)
    const max = Number(input.max)
    if (width <= 0 || !(max > min)) return hide()
    const left = rect.left + thumb / 2
    const value = boundary ? boundary.ms / 1000 : input.valueAsNumber
    const ratio = Math.min(1, Math.max(0, clientX == null ? (value - min) / (max - min) : (clientX - left) / width))
    const time = min + ratio * (max - min)
    const ms = boundary?.ms ?? (cover ? Math.round(time) : Math.min(max * 1000, Math.round(time * 10) * 100))
    const x = left + ratio * width
    const label = boundary ? boundary.edge + ' · ' + (boundary.edge === '书签' ? formatNoteTime(ms) : clipTime(ms))
      : cover ? (useSession ? clipTime(ms) : formatNoteTime(ms)) : playbackTime(ms / 1000)
    setPoint(cover ? { x, ms, label, cover: { top: rect.top, bottom: rect.bottom } }
      : { x: x - (input.parentElement?.getBoundingClientRect().left ?? rect.left), ms, label, timed: boundary?.timed })
    if (!suspended) frames?.move(setImage, hide, ms / 1000, x)
  }, [range, presentation, cover, useSession, suspended, frames, hide])

  useLayoutEffect(() => {
    hide()
    const input = range.current
    if (!presentation || !input?.parentElement) return
    let dragging = false
    const stop = (): void => { dragging = false; hide() }
    const move = (event: PointerEvent): void => { if (!dragging && !event.buttons) update(event.clientX) }
    const down = (event: PointerEvent): void => { if (event.button === 0) { dragging = true; update(event.clientX) } }
    const change = (): void => { if (dragging) update() }
    const leave = (): void => { if (!dragging) stop() }
    const events = new AbortController()
    const options = { signal: events.signal }
    input.addEventListener('pointerenter', move, options)
    input.addEventListener('pointermove', move, options)
    input.addEventListener('pointerdown', down, options)
    input.addEventListener('input', change, options)
    input.addEventListener('pointerleave', leave, options)
    input.addEventListener('pointerup', stop, options)
    input.addEventListener('pointercancel', stop, options)
    input.addEventListener('keydown', stop, options)
    window.addEventListener('blur', stop, options)
    window.addEventListener('resize', stop, options)
    if (cover) window.addEventListener('scroll', stop, { ...options, capture: true })
    return () => { events.abort(); frames?.hide(setImage) }
  }, [range, presentation, cover, update, hide, frames])

  return { point, image: frames ? image : null, useSession, hide,
    preview: (ms: number, edge: string, timed?: boolean) => update(undefined, { ms, edge, timed }) }
}

export function PreviewBubble({ point, image }: { point: Point; image: string | null | undefined }) {
  const { cover, x, label } = point
  const below = cover && cover.top < 210 && window.innerHeight - cover.bottom > cover.top
  const style = { '--preview-x': x + 'px' } as CSSProperties
  if (cover) {
    if (below) style.top = cover.bottom
    else style.bottom = window.innerHeight - cover.top
  }
  const bubble = <div className={styles.seekPreview} aria-hidden="true" data-seek-preview=""
    data-cover-preview={cover ? true : undefined} style={style}>
    {image && <img src={image} alt="" draggable={false} />}
    <span>{label}</span>
  </div>
  return cover ? createPortal(bubble, document.fullscreenElement ?? document.body) : bubble
}

export default function SeekPreview({ range, presentation, handles, pending, duration }: {
  range: RefObject<HTMLInputElement>
  presentation: 'expanded' | 'fullscreen' | null
  handles?: NoteBounds
  pending?: PendingClip
  duration: number | null
}) {
  const { point, image, preview, hide } = useRangePreview(range, presentation)
  const editing = !!handles
  const selecting = !!pending
  useLayoutEffect(() => hide(), [editing, selecting, hide])
  return <>
    {pending && !!duration && <ClipSelectionPreview {...pending} duration={duration} preview={preview} hide={hide} />}
    {handles && !!duration && <MarkerHandles bounds={handles} duration={duration} range={range} preview={preview} hide={hide} />}
    {presentation && point && <PreviewBubble point={point} image={image} />}
  </>
}
