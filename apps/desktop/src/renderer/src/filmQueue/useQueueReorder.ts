import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { useFilmCommand } from './useFilmCommand'
import type { useFilmSelection } from './useFilmSelection'

interface Drag {
  pointerId: number
  from: number
  y: number
  frame?: number
  beforeId?: number | null
}

/** Capture on the scrolling list so the handle can leave the virtual window during a drag. */
export function useQueueReorder(selection: ReturnType<typeof useFilmSelection>, scope: string) {
  const command = useFilmCommand()
  return useQueueDrag(scope, selection.reading, (id, beforeId) => {
    const videoIds = selection.values.has(id) ? [...selection.values] : [id]
    void command({ action: 'move', videoIds, beforeId }).then(moved => { if (moved) selection.clear() })
  })
}

export function useQueueDrag(scope: string, disabled: boolean, move: (id: number, beforeId: number | null) => void) {
  const scroll = useRef<HTMLDivElement>(null)
  const active = useRef<Drag>()
  const [marker, setMarker] = useState<number | null>()
  function reset() {
    const drag = active.current
    if (!drag) return
    active.current = undefined
    if (drag.frame != null) cancelAnimationFrame(drag.frame)
    if (scroll.current?.hasPointerCapture(drag.pointerId)) scroll.current.releasePointerCapture(drag.pointerId)
    setMarker(undefined)
  }
  useEffect(() => reset, [scope])
  function measure() {
    const element = scroll.current
    const drag = active.current
    if (!drag || !element) return
    drag.frame = undefined
    const bounds = element.getBoundingClientRect()
    const edge = Math.min(44, bounds.height / 4)
    if (!edge) return
    const above = Math.min(0, drag.y - bounds.top - edge)
    const below = Math.max(0, drag.y - bounds.bottom + edge)
    const speed = Math.max(-1, Math.min(1, (above + below) / edge))
    if (speed) element.scrollTop += Math.round(speed * 12)
    const candidates = Array.from(element.querySelectorAll<HTMLElement>('[data-film-row]'))
    const next = candidates.find(row => {
      const box = row.getBoundingClientRect()
      return drag.y < box.top + box.height / 2
    })
    drag.beforeId = next ? Number(next.dataset.filmRow)
      : candidates.at(-1)?.dataset.last ? null : undefined
    setMarker(drag.beforeId)
    if (speed) drag.frame = requestAnimationFrame(measure)
  }
  function begin(event: PointerEvent, id: number) {
    if (!scroll.current || event.button !== 0 || disabled) return
    event.preventDefault()
    scroll.current.setPointerCapture(event.pointerId)
    active.current = { pointerId: event.pointerId, from: id, y: event.clientY }
  }
  return { scroll, begin, marker, handlers: {
    onPointerMove(event: PointerEvent) {
      const drag = active.current
      if (!drag || drag.pointerId !== event.pointerId) return
      drag.y = event.clientY
      drag.frame ??= requestAnimationFrame(measure)
    },
    onPointerUp(event: PointerEvent) {
      const drag = active.current
      if (!drag || drag.pointerId !== event.pointerId) return
      reset()
      if (drag.beforeId === undefined) return
      move(drag.from, drag.beforeId)
    },
    onLostPointerCapture: reset,
    onPointerCancel: reset
  } }
}
