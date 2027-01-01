import { useCallback } from 'react'
import type { FilmQueueAction, FilmQueueEntry, FilmSelection } from '@shared/desktop/filmQueue'
import { api } from '../api'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { useToast } from '../components/Toast'

export const selectedFilms = (entries: FilmQueueEntry[]): FilmSelection => ({ source: { kind: 'snapshot', entries } })

export function useFilmCommand() {
  const { session } = useDesktopSession()
  const toast = useToast()
  return useCallback(async (command: FilmQueueAction) => {
    try {
      const catalogId = session.catalogId ?? (await api.filmQueue.state()).catalogId
      const result = await api.filmQueue.command({ ...command, catalogId })
      if (!result.ok && result.error !== '播放请求已更新或取消') toast.show(result.error ?? '播放队列操作失败', 'error')
      return result.ok
    } catch (error) {
      toast.show(error instanceof Error ? error.message : '播放队列操作失败', 'error')
      return false
    }
  }, [session.catalogId, toast])
}

export function usePlayNext() {
  const command = useFilmCommand()
  return useCallback((videoId: number, libraryId?: number | null, resourceId?: number) =>
    command({ action: 'schedule', selection: selectedFilms([{ videoId, libraryId: libraryId ?? null,
      ...(resourceId && { resourceId }) }]) }), [command])
}
