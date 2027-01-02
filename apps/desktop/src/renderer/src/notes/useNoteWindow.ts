import { useQueries } from '@tanstack/react-query'
import { useLayoutEffect, useRef, useState, type RefObject, type UIEvent } from 'react'
import type { VideoNoteQuery } from '@shared/videoNotes'
import { api } from '../api'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { notePageSize } from './NotePager'

// Keep complete grid rows mounted. Pages are aligned to row boundaries at every width.
export function useNoteWindow(catalogId: string, criteria: VideoNoteQuery, ref: RefObject<HTMLDivElement>,
  grid: boolean, size: string, restoreTop: number) {
  const { session, catalogReadsEnabled } = useDesktopSession()
  const key = JSON.stringify([catalogId, session.generation, criteria])
  const [viewport, setViewport] = useState({ key, top: 0, width: 0 })
  const pending = useRef<ReturnType<typeof setTimeout>>()
  useLayoutEffect(() => () => clearTimeout(pending.current), [key, grid, size])
  const memory = useRef({ key, total: 0, restored: false })
  if (memory.current.key !== key) memory.current = { key, total: 0, restored: false }
  const minimum = size === 'small' ? 180 : size === 'large' ? 300 : size === 'xlarge' ? 380 : 240
  const columns = grid ? Math.max(1, Math.floor((viewport.width + 12) / (minimum + 12))) : 1
  const step = grid ? (viewport.width || minimum) / columns * 9 / 16 + 108 : 104
  const limit = Math.ceil(notePageSize / columns) * columns
  const pageHeight = limit / columns * step
  const top = viewport.key === key ? viewport.top : 0
  const page = Math.max(0, Math.min(Math.floor(top / pageHeight), Math.ceil(memory.current.total / limit) - 1))
  const offsets = [page - 1, page, page + 1].filter(i => i >= 0 && (i <= page || i * limit < memory.current.total)).map(i => i * limit)
  const results = useQueries({ queries: offsets.map(offset => ({
    queryKey: ['videoNotes', catalogId, session.generation, { ...criteria, offset, limit }],
    queryFn: () => api.notes.list({ ...criteria, offset, limit }),
    enabled: catalogReadsEnabled, gcTime: 0, retry: false
  })) })
  const result = results.find(row => row.data)?.data
  const total = result?.total ?? memory.current.total
  memory.current.total = total
  const loaded = results.findIndex(row => row.data)
  const offset = offsets[loaded] ?? 0
  // Selection uses offset + rendered index. Never splice a later response
  // across a pending or failed page, even when both neighbours are cached.
  const items = []
  for (let i = loaded; i >= 0 && i < results.length; i++) {
    const rows = results[i].data?.items
    if (!rows) break
    items.push(...rows)
  }
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      setViewport(previous => ({ ...previous, width: entry.contentRect.width }))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  useLayoutEffect(() => {
    if (!ref.current || !result || memory.current.restored) return
    memory.current.restored = true
    ref.current.scrollTop = restoreTop
  }, [key, ref, result, restoreTop])
  return {
    key, offset, data: result && { items, total }, error: results.find(row => row.error)?.error,
    isLoading: !result && results.some(row => row.isLoading),
    refetch: () => Promise.all(results.map(row => row.refetch())),
    onScroll: (event: UIEvent<HTMLDivElement>) => {
      const top = event.currentTarget.scrollTop
      clearTimeout(pending.current)
      const next = Math.floor(top / pageHeight)
      if (next === page && viewport.key === key) return
      const move = () => setViewport(previous => ({ ...previous, key, top }))
      // Adjacent windows are prefetched. A scrollbar drag can cross hundreds
      // of windows, so only dispatch the final distant read after it settles.
      if (Math.abs(next - page) <= 1) move()
      else pending.current = setTimeout(move, 70)
    },
    spacing: { paddingTop: offset / columns * step, paddingBottom: Math.max(0, Math.ceil((total - offset - items.length) / columns)) * step }
  }
}
