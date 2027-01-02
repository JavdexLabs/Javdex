import { GripVertical } from 'lucide-react'
import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { clipTime } from './playbackTime'
import styles from './PlaybackNotes.module.css'

export interface PendingClip {
  id: string
  start: { startMs: number; prefix: string; setStartMs(ms: number): void }
  position: number
  showShortcuts: boolean
}

interface Props extends PendingClip {
  duration: number
  preview(ms: number, edge: string): void
  hide(): void
}

function selectionLength(ms: number) {
  if (ms < 0) return '请移到起点后'
  if (ms === 0) return '等待终点'
  if (ms < 100) return '已选 < 0.1 秒'
  return '已选 ' + clipTime(ms)
}

export default function ClipSelectionPreview({ id, start, position, duration, showShortcuts, preview, hide }: Props) {
  const drag = useRef<{ pointer: number; x: number; startMs: number; travel: number }>()
  const time = clipTime(start.startMs)
  const maxMs = Math.max(0, Math.round(duration * 1000) - 1)
  const endMs = Math.round(position * 1000)
  const length = endMs - start.startMs
  const percent = (ms: number) => Math.min(100, ms * 100 / (duration * 1000)) + '%'
  function adjust(ms: number) {
    const next = Math.max(0, Math.min(maxMs, Math.round(ms)))
    if (next !== start.startMs) start.setStartMs(next)
    preview(next, '起点')
  }
  function grab(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return
    event.preventDefault()
    const label = event.currentTarget
    // Match the label's CSS travel, keeping the grabbed point under the pointer.
    const travel = label.parentElement!.getBoundingClientRect().width - label.getBoundingClientRect().width
    drag.current = { pointer: event.pointerId, x: event.clientX, startMs: start.startMs, travel: Math.max(1, travel) }
    label.setPointerCapture(event.pointerId)
    preview(start.startMs, '起点')
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const from = drag.current
    if (!from || from.pointer !== event.pointerId) return
    adjust(from.startMs + (event.clientX - from.x) / from.travel * duration * 1000)
  }
  function release(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return
    drag.current = undefined
    hide()
  }
  function nudge(event: KeyboardEvent<HTMLDivElement>) {
    if (drag.current || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    let next: number
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowDown': next = start.startMs - 100; break
      case 'ArrowRight': case 'ArrowUp': next = start.startMs + 100; break
      case 'Home': next = 0; break
      case 'End': next = maxMs; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    adjust(next)
  }
  function hideWhenIdle() { if (!drag.current) hide() }
  return <div className={styles.pendingClip} role="group" aria-label="正在选取片段"
    style={{ '--clip-start': percent(start.startMs), '--clip-end': percent(endMs) } as CSSProperties}>
    <div id={id} className={styles.clipLabel} role="slider" tabIndex={0} aria-label="片段起点"
      data-hours={duration >= 3600 || undefined}
      aria-valuemin={0} aria-valuemax={maxMs} aria-valuenow={start.startMs} aria-valuetext={start.prefix + time}
      aria-description="左右拖动调整起点，方向键每次微调 0.1 秒"
      onPointerDown={grab} onPointerMove={move} onPointerUp={event => { move(event); release(event) }}
      onPointerCancel={release} onLostPointerCapture={release}
      onKeyDown={nudge} onKeyUp={hideWhenIdle} onBlur={hideWhenIdle}>
      <GripVertical size={14} aria-hidden />
      <strong role={showShortcuts ? 'status' : undefined}>
        {showShortcuts ? '已设起点' : '起点'} {start.prefix}<span className={styles.clipTime}>{time}</span>
      </strong>
      <span className={styles.clipLength}>{selectionLength(length)}</span>
      {showShortcuts && <span>O 设为终点 · Esc 取消</span>}
    </div>
    <div className={styles.pendingBounds} aria-hidden="true">
      {length > 0 && <span className={styles.pendingFill} />}
      <span className={styles.startPin} />
    </div>
  </div>
}
