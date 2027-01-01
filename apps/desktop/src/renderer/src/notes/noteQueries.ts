import type { ClipPlaylistQuery } from '@shared/clipPlaylists'
import { useQueryClient, useQuery } from '@tanstack/react-query'
import type { VideoNoteQuery, VideoNoteVersion } from '@shared/videoNotes'
import { api } from '../api'
import { useDesktopSession } from '../desktop/DesktopSessionContext'

export function useNotePage(catalogId: string, query: VideoNoteQuery) {
  const { catalogReadsEnabled, session } = useDesktopSession()
  return useQuery({
    queryKey: ['videoNotes', catalogId, session.generation, query],
    queryFn: () => api.notes.list(query),
    enabled: !!catalogId && catalogReadsEnabled,
    staleTime: 0, gcTime: 0, retry: false
  })
}

export function noteVersion({ id, revision, generation }: VideoNoteVersion) {
  return { id, revision, generation }
}

export function useNoteRefresh() {
  const client = useQueryClient()
  return () => {
    for (const key of ['videoNotes', 'videos', 'home']) void client.invalidateQueries({ queryKey: [key] })
  }
}

export function useClipPlaylists(ids?: string[], enabled = true, range?: ClipPlaylistQuery['range']) {
  const { session, catalogReadsEnabled } = useDesktopSession()
  return useQuery({
    queryKey: ['videoNotes', session.catalogId, session.generation, 'playlists', ids, range],
    queryFn: () => api.notes.playlists({ ids: ids?.length ? ids : undefined, range }),
    enabled: enabled && catalogReadsEnabled, retry: false, gcTime: 0,
    refetchOnWindowFocus: false
  })
}
