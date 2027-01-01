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
