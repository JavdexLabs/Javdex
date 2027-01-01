import { useEffect, useRef, useState } from 'react'
import type { FilmQueueSource } from '@shared/desktop/filmQueue'
import { api } from '../api'
import { useToast } from '../components/Toast'
import { useDesktopSession } from '../desktop/DesktopSessionContext'

export function useFilmSelection(scope: string, source?: FilmQueueSource) {
  const { session } = useDesktopSession()
  const toast = useToast()
  const [values, setValues] = useState(new Set<number>())
  const [reading, setReading] = useState(false)
  const anchor = useRef<number | null>(null)
  const request = useRef<symbol | null>(null)
  function clear() {
    request.current = null
    anchor.current = null
    setReading(false)
    setValues(new Set())
  }
  useEffect(() => {
    clear()
    return () => { request.current = null }
  }, [scope, session.catalogId])

  async function toggle(video: { id: number }, event?: { shiftKey: boolean }) {
    const current = Symbol()
    request.current = current
    const first = anchor.current
    if (event?.shiftKey && first != null) {
      setReading(true)
      try {
        const catalogId = session.catalogId ?? (await api.filmQueue.state()).catalogId
        const span = await api.filmQueue.range({ catalogId, source, anchor: first, end: video.id })
        if (current === request.current) setValues(previous => new Set([...previous, ...span]))
      } catch (error) {
        if (current === request.current) toast.show(error instanceof Error ? error.message : '读取选片范围失败', 'error')
      } finally {
        if (current === request.current) setReading(false)
      }
      return
    }
    setReading(false)
    anchor.current = video.id
    setValues(previous => {
      const next = new Set(previous)
      if (!next.delete(video.id)) next.add(video.id)
      return next
    })
  }
  return { values, reading, toggle, clear }
}
