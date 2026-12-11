import { useEffect } from 'react'
import { useWindowedCatalog, type CatalogWindow } from './useWindowedCatalog'
import { actressKeys } from './queryKeys'
import type { ActressListQuery, ActressListStatusCounts } from '@shared/actressTypes'
import { toActressCardPage, type ActressCard, type ActressCardPage } from '@shared/cardProjection'
import { api } from '../api'

const EMPTY_STATUS_COUNTS: ActressListStatusCounts = {
  all: 0,
  success: 0,
  unscraped: 0,
  failed: 0
}

export interface InfiniteActressListResult {
  window: CatalogWindow<ActressCard>
  items: ActressCard[]
  total: number
  knownTotal: number | undefined
  statusCounts: ActressListStatusCounts
  error: unknown
  retry: () => void
  loading: boolean
  loadingMore: boolean
  hasMore: boolean
  nextPageError: boolean
  loadMore: () => void
  retryLoadMore: () => void
  isFetching: boolean
  refetchSilent: () => void
}

export function useInfiniteActressList(
  query: ActressListQuery,
  queryHash: string,
  onError: (error: unknown) => void
): InfiniteActressListResult {
  const result = useWindowedCatalog<ActressCard, ActressCardPage>(
    actressKeys.list(query, queryHash), 200,
    async offset => toActressCardPage(await api.actresses.listPage({ ...query, limit: 200, offset }))
  )
  // The initial failure has a persistent, retryable page state of its own.
  useEffect(() => {
    if (result.error && result.total > 0) onError(result.error)
  }, [result.error, result.total, onError])
  return { ...result, statusCounts: result.page?.statusCounts ?? EMPTY_STATUS_COUNTS,
    loadingMore: result.isFetching && !result.loading, nextPageError: Boolean(result.error), retryLoadMore: result.retry }
}
