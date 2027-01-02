import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { actressKeys, mediaLibraryKeys } from '../query/queryKeys'
import { pendingInboxBadgeValue } from '../pendingInboxState'
import { subtitleNeedsAttention } from './taskCenterState'
import { TRANSLATION_TASKS_KEY } from './translationTaskState'

export const SUBTITLE_TASKS_KEY = ['subtitle-tasks'] as const

/** Shared lightweight queries for the navigation badge and the task workspace. */
export function useTaskCenterData() {
  const { session, catalogReadsEnabled } = useDesktopSession()
  const local = session.mode === 'local'
  const libraries = useQuery({ queryKey: mediaLibraryKeys.activeList(), queryFn: () => api.mediaLibraries.list(),
    staleTime: 2000, refetchInterval: local ? 3000 : false, enabled: catalogReadsEnabled })
  const video = useQuery({ queryKey: ['pending-video-scrapes', 'count'], queryFn: () => api.scrape.countPending(),
    refetchInterval: 3000, enabled: catalogReadsEnabled })
  const actress = useQuery({ queryKey: actressKeys.conflictSummary(), queryFn: () => api.actressScrape.conflictSummary(),
    refetchInterval: 3000, enabled: catalogReadsEnabled })
  const subtitles = useQuery({ queryKey: SUBTITLE_TASKS_KEY, queryFn: async () => {
    const snapshot = await api.playback.subtitleTasks()
    if (snapshot.error) throw new Error(snapshot.error)
    return snapshot
  }, staleTime: 1500, refetchInterval: 3000 })
  const translations = useQuery({
    queryKey: [...TRANSLATION_TASKS_KEY, session.catalogId, session.serverId, session.generation, 'overview'],
    queryFn: () => api.metadataTranslation.list(),
    staleTime: 1500, refetchInterval: 2200, enabled: catalogReadsEnabled
  })
  const notesEnabled = catalogReadsEnabled && !!session.catalogId
  const noteIssues = useQuery({
    queryKey: ['videoNotes', session.catalogId, session.generation, 'attention-count'],
    queryFn: async () => (await api.notes.list({ section: 'attention', limit: 1 })).total,
    enabled: notesEnabled, gcTime: 0, retry: false
  })
  const pending = pendingInboxBadgeValue({ libraries: libraries.data, pendingVideoCount: video.data,
    actressConflictGroupCount: actress.data?.groupCount, isError: libraries.isError || video.isError || actress.isError })
  const subtitleAttention = (subtitles.data?.tasks ?? []).filter(subtitleNeedsAttention).length
  const translationAttention = translations.data?.attention ?? 0
  const failed = subtitles.isError || (catalogReadsEnabled && translations.isError) || (notesEnabled && noteIssues.isError)
  const loading = !subtitles.data || (catalogReadsEnabled && !translations.data) || (notesEnabled && noteIssues.isPending)
  const attention = failed ? 'error' : typeof pending !== 'number' ? pending : loading ? 'loading'
    : pending + subtitleAttention + translationAttention + (noteIssues.data ?? 0)
  return { libraries, video, actress, subtitles, pending, attention, subtitleAttention, translations, translationAttention, noteIssues,
    refresh: async () => { await Promise.allSettled([libraries.refetch(), video.refetch(), actress.refetch(), subtitles.refetch(),
      ...(catalogReadsEnabled ? [translations.refetch()] : [])]) } }
}
