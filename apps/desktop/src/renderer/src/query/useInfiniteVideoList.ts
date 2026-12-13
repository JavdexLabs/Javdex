import { useWindowedCatalog, type CatalogWindow } from './useWindowedCatalog'
import { useEffect } from 'react'
import { toScopedVideoCardPage, type ScopedVideoCard, type ScopedVideoCardPage } from '@shared/cardProjection'
import type { CatalogScope } from '@shared/mediaLibraryTypes'
import { VIDEO_LIST_PAGE_LIMIT_MAX, type VideoQuery } from '@shared/videoTypes'
import { api } from '../api'
import { videoKeys } from './queryKeys'

export interface InfiniteVideoListResult {
  window: CatalogWindow<ScopedVideoCard>
  videos: ScopedVideoCard[]
  total: number
  knownTotal: number | undefined
  loading: boolean
  loadingMore: boolean
  hasMore: boolean
  loadMore: () => void
  isFetching: boolean
  refetchSilent: () => void
}

export function useInfiniteVideoList(
  scope: CatalogScope,
  query: VideoQuery,
  queryHash: string,
  onError: (error: unknown) => void,
  enabled = true
): InfiniteVideoListResult {
  const result = useWindowedCatalog<ScopedVideoCard, ScopedVideoCardPage>(
    videoKeys.list(scope, query, queryHash), VIDEO_LIST_PAGE_LIMIT_MAX,
    async offset => toScopedVideoCardPage(await api.videos.list(scope, { ...query, limit: VIDEO_LIST_PAGE_LIMIT_MAX, offset })), enabled
  )
  // The initial failure has a persistent, retryable page state of its own.
  useEffect(() => {
    if (result.error && result.total > 0) onError(result.error)
  }, [result.error, result.total, onError])
  return { ...result, videos: result.items, loadingMore: result.isFetching && !result.loading }
}
