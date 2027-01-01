import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Film, Square, VolumeX } from 'lucide-react'
import type { NoteMotionFrame } from '@shared/desktop/playback'
import type { VideoNoteVersion } from '@shared/videoNotes'
import { formatNoteTime } from '@shared/videoNoteTime'
import { api } from '../api'
import IconButton from '../components/IconButton'
import { useTheme } from '../components/ThemeProvider'
import { useToast } from '../components/Toast'
import styles from './NoteMotion.module.css'

let cancelCurrent: (() => void) | undefined
type Preview = { frame: NoteMotionFrame; anchor: HTMLElement; manual: boolean }

function MotionFrame({ frame, anchor }: Preview) {
  const { image, positionMs, startMs, endMs } = frame
  const thumb = anchor.closest('[data-motion-row]')?.querySelector('[data-motion-thumb]')
  const rect = anchor.getBoundingClientRect()
  const left = Math.max(8, Math.min(window.innerWidth - 264, rect.left + rect.width / 2 - 128))
  const top = Math.max(8, Math.min(window.innerHeight - 152, rect.top > 160 ? rect.top - 152 : rect.bottom + 8))
  const progress = (positionMs - startMs) / (endMs - startMs)
  return createPortal(<div className={thumb ? styles.inline : styles.floating} style={thumb ? undefined : { top, left }}>
    <img alt="静音动态预览" src={image} data-position-ms={positionMs} draggable={false} />
    <span><VolumeX size={13} aria-hidden />预览 {formatNoteTime(Math.floor(positionMs / 1000) * 1000)}</span>
    <i style={{ transform: 'scaleX(' + progress + ')' }} />
  </div>, thumb ?? document.fullscreenElement ?? document.body)
}

// Subscribe only for the current target. Hundreds of markers share one preview slot.
export function useNoteMotion(catalogId: string, note?: VideoNoteVersion, anchor?: HTMLElement) {
  const { privacyMode } = useTheme()
  const enabled = !!note && !privacyMode.privacyModeEnabled
  const toast = useToast()
  const [preview, setPreview] = useState<Preview>()
  const cancel = useRef<() => void>()
  const { id, revision, generation } = note ?? {}
  const begin = useCallback((anchor: HTMLElement, manual: boolean) => {
    if (!enabled || !id || revision == null || generation == null) return
    cancelCurrent?.()
    const ref = { id, revision, generation }
    const requestId = crypto.randomUUID()
    const lifetime = new AbortController()
    const { signal } = lifetime
    let started = false
    let timer: ReturnType<typeof setTimeout>
    function stop() {
      if (signal.aborted) return
      lifetime.abort()
      clearTimeout(timer)
      cancelCurrent = cancel.current = undefined
      setPreview(undefined)
      if (started) void api.playback.noteMotion({ action: 'stop', requestId }).catch(() => {})
    }
    cancelCurrent = cancel.current = stop
    const capture = { signal, capture: true }
    for (const type of ['blur', 'resize']) window.addEventListener(type, stop, { signal })
    for (const type of ['scroll', 'wheel', 'dragstart', 'visibilitychange']) document.addEventListener(type, stop, capture)
    document.addEventListener('pointerdown', e => {
      if (!manual || !anchor.contains(e.target as Node)) stop()
    }, capture)
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation() }
      stop()
    }, capture)
    async function advance() {
      if (!anchor.isConnected || document.hidden) { stop(); return }
      const first = !started
      started = true
      const frame = await api.playback.noteMotion(first ? { action: 'start', catalogId, ref, requestId, manual } :
        { action: 'next', requestId }).catch(() => null)
      if (signal.aborted) return
      if (!frame) {
        stop()
        if (manual && first) toast.show('暂时无法动态预览，请检查预览设置和原视频。仅支持可定位的平面 SDR 视频。', 'info')
        return
      }
      setPreview({ frame, anchor, manual })
      timer = setTimeout(() => void advance(), 80)
    }
    if (manual) void advance()
    else timer = setTimeout(() => void advance(), 400)
  }, [catalogId, enabled, id, revision, generation, toast])

  useEffect(() => {
    if (anchor) begin(anchor, false)
    return () => cancel.current?.()
  }, [anchor, begin])

  const hover = {
    onPointerEnter(event: PointerEvent<HTMLElement>) {
      if (!event.buttons && event.pointerType !== 'touch') begin(event.currentTarget, false)
    },
    onPointerLeave() { cancel.current?.() }
  }
  return {
    hover,
    button: enabled && <IconButton label={preview?.manual ? '停止动态预览' : '动态预览'} size="sm"
      icon={preview?.manual ? <Square size={13} /> : <Film size={14} />}
      onClick={event => preview?.manual ? cancel.current?.() : begin(event.currentTarget, true)}
      onPointerLeave={hover.onPointerLeave} onBlur={() => cancel.current?.()} />,
    overlay: enabled && preview && <MotionFrame {...preview} />
  }
}
