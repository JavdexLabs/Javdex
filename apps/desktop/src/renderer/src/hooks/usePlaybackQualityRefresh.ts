import { useEffect } from 'react'
import { api } from '../api'

/** Related videos and playlists keep their own page windows outside the query cache. */
export function usePlaybackQualityRefresh(items: readonly { id: number }[], reload: () => void): void {
  useEffect(() => api.playback?.onQualityChanged?.(videoId => {
    if (items.some(item => item.id === videoId)) reload()
  }), [items, reload])
}
