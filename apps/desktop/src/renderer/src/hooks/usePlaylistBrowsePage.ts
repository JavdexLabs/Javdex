import type { PlaylistListQuery } from '@shared/playlistTypes'
import { useEffect } from 'react'
import { api } from '../api'
import { useContinuousPage } from './useContinuousPage'
import { useRecentPlayback } from './useRecentPlayback'
import { NOW_PLAYING_ID, useFilmQueue } from '../filmQueue/useFilmQueue'

export function usePlaylistBrowsePage(query: PlaylistListQuery, enabled = true) {
  const scope = JSON.stringify([query.search ?? '', query.limit ?? 60, query.videoId, query.locale, query.kind])
  const result = useContinuousPage(scope, query.limit ?? 60,
    offset => api.playlists.listPage({ ...query, offset }), enabled, query.offset ?? 0)
  return { ...result, data: result.page ? { ...result.page, items: result.items, total: result.total } : undefined }
}

export function useBuiltinPlaylists(search = '') {
  const catalog = usePlaylistBrowsePage({ search, offset: 0, limit: 2, kind: 'builtin' })
  const recent = useRecentPlayback()
  const queue = useFilmQueue()
  const items = [...catalog.items]
  const includeQueue = !!api.filmQueue && '正在播放 仅此设备'.includes(search.trim())
  if (includeQueue) {
    const card = { id: NOW_PLAYING_ID, local_kind: 'now_playing', name: '正在播放', description: '仅此设备',
      cover_path: null, preview_cover_path: null, video_count: queue?.total ?? 0, contains_video: false }
    items.push(card)
  }
  const history = recent.metadata
  const recentLoading = Boolean(api.recentPlayback && !history && !recent.error)
  const filteredHistory = history && `${history.name} ${history.description}`.toLowerCase().includes(search.trim().toLowerCase()) ? history : null
  if (filteredHistory) items.push(filteredHistory)

  const reload = catalog.reload
  useEffect(() => {
    window.addEventListener('builtin-playlist-changed', reload)
    return () => window.removeEventListener('builtin-playlist-changed', reload)
  }, [reload])

  return {
    items,
    total: catalog.known && (!api.recentPlayback || history) ? catalog.total + Number(includeQueue) + (filteredHistory ? 1 : 0) : undefined,
    loading: catalog.loading || recentLoading,
    catalogLoading: catalog.loading,
    recentLoading,
    error: catalog.error,
    reload,
    recentError: recent.error,
    reloadRecent: recent.reload
  }
}
