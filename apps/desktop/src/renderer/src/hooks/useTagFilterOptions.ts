import { api } from '../api'
import { useContinuousPage } from './useContinuousPage'
export function useTagFilterOptions(open: boolean, search: string, libraryId?: number) {
  const result = useContinuousPage(JSON.stringify([libraryId, search]), 100,
    offset => api.tags.filterOptions({ ...(libraryId == null ? {} : { libraryId }), search, offset, limit: 100 }), open)
  return { ...result, hasMore: Boolean(result.page?.hasMore) }
}
