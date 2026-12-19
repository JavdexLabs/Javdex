import { useCallback, useLayoutEffect, useRef, type PointerEvent } from 'react'
import type { PlaybackControl, PlaybackSnapshot, VrView } from '@shared/desktop/playback'

const radians = Math.PI / 180
const clamp = (angle: number, limit: number): number => Math.max(-limit, Math.min(limit, angle))

export function panVrView(view: VrView, dx: number, dy: number, width: number, height: number): VrView {
  if (width <= 0 || height <= 0 || view.mode === 'flat') return view
  const aspect = height / width
  const pitch = clamp(view.pitch + dy * 90 / width, Math.max(0, 89 - Math.atan(aspect) / radians))
  const p = pitch * radians
  const edge = Math.atan(Math.max(0, Math.cos(p) - aspect * Math.abs(Math.sin(p)))) / radians
  const x = view.yaw - dx * 90 / width
  const yaw = view.mode === 'vr180' ? clamp(x, edge) : ((x + 180) % 360 + 360) % 360 - 180
  return { ...view, yaw, pitch }
}

type VideoPointer = PointerEvent<HTMLButtonElement>
export function useVrView(state: PlaybackSnapshot | null, options: boolean, cancelClick: () => void,
  control: (command: PlaybackControl) => void) {
  const view = state?.vrView
  const enabled = Boolean(view && view.mode !== 'flat' && !options && state?.presentation !== 'docked'
    && state?.phase !== 'error' && state?.phase !== 'opening' && state?.resumePosition == null && !state?.switchingDisc)
  const camera = useRef(view)
  const cameraSession = useRef(state?.sessionId)
  const drag = useRef<{ id: number; x: number; y: number; button: HTMLButtonElement } | null>(null)
  const moved = useRef(false)
  const frame = useRef<number | null>(null)
  const last = useRef(0)
  const cpu = state?.info.playbackMode === 'cpu'
  const cancel = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
    const active = drag.current
    drag.current = null
    if (active?.button.hasPointerCapture(active.id)) active.button.releasePointerCapture(active.id)
  }, [])
  // Ignore delayed position observations during a drag. On a disc change the
  // session supplies the carried view even when the format is unchanged.
  useLayoutEffect(() => {
    if (cameraSession.current === state?.sessionId && camera.current?.mode === view?.mode
      && camera.current?.layout === view?.layout) return
    cancel()
    cameraSession.current = state?.sessionId
    camera.current = view
    moved.current = false
  }, [state?.sessionId, view, cancel])
  useLayoutEffect(() => cancel, [enabled, state?.presentation, cancel])
  const reset = useCallback(() => {
    if (!camera.current || camera.current.mode === 'flat') return
    cancel()
    cancelClick()
    camera.current = { ...camera.current, yaw: 0, pitch: 0 }
    control({ kind: 'vr-view', view: camera.current })
  }, [cancel, cancelClick, control])
  const flush = (now: number): void => {
    frame.current = null
    if (!camera.current) return
    if (cpu && drag.current && now - last.current < 100) {
      frame.current = requestAnimationFrame(flush)
      return
    }
    last.current = now
    control({ kind: 'vr-view', view: camera.current })
  }
  const finish = (event: VideoPointer): void => {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
  }
  return {
    enabled, reset, suppressClick: () => moved.current,
    handlers: {
      onPointerDown(event: VideoPointer) {
        if (event.button !== 0 || !event.isPrimary) return
        moved.current = false
        if (!enabled || drag.current) return
        const button = event.currentTarget
        button.setPointerCapture(event.pointerId)
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, button }
      },
      onPointerMove(event: VideoPointer) {
        const start = drag.current
        if (!enabled || !start || start.id !== event.pointerId || !camera.current) return
        const dx = event.clientX - start.x, dy = event.clientY - start.y
        if (!moved.current && Math.hypot(dx, dy) < 4) return
        if (!moved.current) cancelClick()
        moved.current = true
        start.x = event.clientX; start.y = event.clientY
        const { width, height } = start.button.getBoundingClientRect()
        const w = cpu ? Math.min(width, height * 16 / 9) : width
        camera.current = panVrView(camera.current, dx, dy, w, cpu ? w * 9 / 16 : height)
        if (frame.current === null) frame.current = requestAnimationFrame(flush)
      },
      onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish
    }
  }
}
