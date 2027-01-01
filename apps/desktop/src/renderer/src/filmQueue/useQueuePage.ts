import { useEffect, useRef } from 'react'
import type { FilmQueueState } from '@shared/desktop/filmQueue'
import { api } from '../api'
import { useContinuousPage } from '../hooks/useContinuousPage'

export function useQueuePage(state: FilmQueueState | null, initialOffset: number, search = '') {
  const catalogId = state?.catalogId ?? ''
  const key = JSON.stringify(['filmQueue', catalogId, search])
  const page = useContinuousPage(key, 60,
    offset => api.filmQueue.page({ catalogId, search, offset, limit: 60 }), Boolean(state?.total), initialOffset)
  const previous = useRef(state?.revision)
  const reload = page.reload
  useEffect(() => {
    if (previous.current != null && previous.current !== state?.revision && state?.total) reload()
    previous.current = state?.revision
  }, [state?.revision, state?.total, reload])
  return page
}
