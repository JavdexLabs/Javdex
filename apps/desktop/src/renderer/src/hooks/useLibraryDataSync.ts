import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useBatchScrapeActivity } from '../contexts/BatchScrapeContext'
import { api } from '../api'
import { useBatchProgressRefresh } from './useOverviewStatsBatchRefresh'
import { shouldRefetchLibraryOnRouteChange } from '../lib/librarySurfacePaths'
import { publishBuiltinPlaylistMembership } from '../query/updateBuiltinPlaylistMembership'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { homeKeys, mediaLibraryKeys, scanKeys, videoKeys } from '../query/queryKeys'
import {
  invalidateAllLibraryQueries,
  invalidateActressLibraryQueries,
  invalidateVideoLibraryQueries,
  refetchStaleLibraryQueries
} from '../query/invalidateLibraryQueries'

const BATCH_INVALIDATE_DEBOUNCE_MS = 1000

function useDebouncedLibraryInvalidation(
  invalidate: () => void,
  delayMs: number
): (phase: 'advance' | 'finish') => void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const invalidateRef = useRef(invalidate)
  invalidateRef.current = invalidate

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  return useCallback(
    (phase: 'advance' | 'finish') => {
      if (phase === 'finish') {
        if (timerRef.current) {
          clearTimeout(timerRef.current)
          timerRef.current = null
        }
        invalidateRef.current()
        return
      }

      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        invalidateRef.current()
      }, delayMs)
    },
    [delayMs]
  )
}

/**
 * Root-level sync: batch scrape IPC → invalidate library queries, and refetch stale
 * data when entering a list root from outside (Settings → Library, detail close → `/`).
 */
export function useLibraryDataSync(): void {
  const queryClient = useQueryClient()
  const location = useLocation()
  const previousPathnameRef = useRef<string | null>(null)
  const { videoBatch, actressBatch } = useBatchScrapeActivity()
  const { session, catalogReadsEnabled } = useDesktopSession()
  const observedScans = useRef<{ catalog: string | null; revisions: Map<number, number> } | null>(null)
  const remoteLibraries = useQuery({ queryKey: mediaLibraryKeys.activeList(), queryFn: () => api.mediaLibraries.list(),
    enabled: session.mode === 'remote' && catalogReadsEnabled, refetchInterval: 3000, staleTime: 2000 })

  const refreshScans = useCallback((libraryIds: readonly number[]): void => {
    invalidateAllLibraryQueries(queryClient)
    void queryClient.invalidateQueries({ queryKey: scanKeys.active })
    for (const libraryId of libraryIds) {
      void queryClient.invalidateQueries({ queryKey: scanKeys.latest(libraryId) })
      void queryClient.invalidateQueries({ queryKey: scanKeys.taskResult(libraryId) })
    }
  }, [queryClient])

  const syncVideoLibrary = useCallback(() => {
    invalidateVideoLibraryQueries(queryClient)
  }, [queryClient])

  const syncActressLibrary = useCallback(() => {
    void invalidateActressLibraryQueries(queryClient)
  }, [queryClient])

  const handleVideoBatch = useDebouncedLibraryInvalidation(
    syncVideoLibrary,
    BATCH_INVALIDATE_DEBOUNCE_MS
  )
  const handleActressBatch = useDebouncedLibraryInvalidation(
    syncActressLibrary,
    BATCH_INVALIDATE_DEBOUNCE_MS
  )

  useBatchProgressRefresh(videoBatch, actressBatch, {
    onVideoBatch: handleVideoBatch,
    onActressBatch: handleActressBatch
  })

  useEffect(() => api.playback.onQualityChanged(videoId => {
    void queryClient.invalidateQueries({
      queryKey: videoKeys.all,
      predicate: ({ queryKey, state }) => {
        if (queryKey[1] === 'detail') return queryKey[3] === videoId
        if (queryKey[1] !== 'list') return false
        const page = state.data as { items?: { id: number }[] } | undefined
        return !page || !!page.items?.some(item => item.id === videoId)
      }
    })
    void queryClient.invalidateQueries({ queryKey: homeKeys.all })
  }), [queryClient])

  useEffect(() => {
    return api.mediaLibraries.onPersonalCoversChanged(syncVideoLibrary)
  }, [syncVideoLibrary])

  useEffect(
    () =>
      api.scan.onStateChanged((event) => {
        if (session.mode === 'remote') return
        if (event.phase === 'started') void queryClient.invalidateQueries({ queryKey: scanKeys.active })
        else if (event.phase === 'completed' || event.phase === 'failed') {
          refreshScans([event.libraryId])
        }
      }),
    [queryClient, refreshScans, session.mode]
  )

  useEffect(() => {
    if (session.mode !== 'remote' || !catalogReadsEnabled || !remoteLibraries.data) return
    const revisions = new Map(remoteLibraries.data.map(library => [library.id, library.completedScanRevision ?? 0]))
    const previous = observedScans.current
    observedScans.current = { catalog: session.catalogId, revisions }
    if (previous?.catalog !== session.catalogId) return
    const changed = [...revisions].filter(([id, revision]) => revision > (previous.revisions.get(id) ?? 0))
    if (changed.length) refreshScans(changed.map(([id]) => id))
  }, [catalogReadsEnabled, refreshScans, remoteLibraries.data, session.catalogId, session.mode])

  useEffect(() => api.playlists?.onWatchLaterRemoved?.(({ playlistId, videoId }) => {
    void publishBuiltinPlaylistMembership(queryClient, videoId, 'watch_later', false, playlistId)
  }), [queryClient])

  useEffect(() => {
    const previousPathname = previousPathnameRef.current
    previousPathnameRef.current = location.pathname

    if (previousPathname === null) return
    if (!shouldRefetchLibraryOnRouteChange(previousPathname, location.pathname)) return

    refetchStaleLibraryQueries(queryClient)
  }, [location.pathname, queryClient])
}
