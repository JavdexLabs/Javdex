import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { canPlayBuiltinResource } from '@shared/videoResourceLinks'
import type { VideoResourceDetail } from '@shared/videoTypes'
import { api } from '../api'

// Freeze the position when a picker opens. Playback may continue underneath the dialog.
export function useNotePosition(catalogId: string, videoId: number) {
  return useQuery({
    queryKey: ['note-position', catalogId, videoId],
    queryFn: async () => {
      const state = await api.playback.snapshot()
      if (!state || state.target.videoId !== videoId || state.position == null || state.seeking ||
        state.switchingDisc || state.resumePosition != null || !['paused', 'playing'].includes(state.phase)) return null
      return { ...state.target, sessionId: state.sessionId, timeMs: Math.round(state.position * 1000) }
    },
    gcTime: 0, retry: false, staleTime: Infinity
  })
}

export function useFramePreview({ catalogId, videoId, resourceId }: {
  catalogId: string; videoId: number; resourceId?: number
}, timeMs?: number) {
  const [result, setResult] = useState<{ resourceId: number; timeMs: number; image: string | null }>()
  useEffect(() => {
    setResult(undefined)
    if (!resourceId || timeMs == null) return
    let active = true
    let loading = false
    const requestId = crypto.randomUUID()
    const loadFrame = async () => {
      loading = true
      const frame = await api.playback.notePreview({ action: 'cover', requestId, catalogId, videoId, resourceId, timeMs }).catch(() => null)
      loading = false
      if (active) setResult({ resourceId, timeMs, image: frame })
    }
    const timer = setTimeout(() => { void loadFrame() }, 180)
    return () => {
      clearTimeout(timer)
      if (loading) void api.playback.notePreview({ action: 'cancel', requestId }).catch(() => {})
      active = false
    }
  }, [catalogId, videoId, resourceId, timeMs])
  return result && result.resourceId === resourceId && result.timeMs === timeMs ? result.image : undefined
}

export function useNoteVideo(catalogId: string, videoId: number, library: number | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['videos', 'note-reference', catalogId, videoId, library],
    queryFn: () => api.videos.get(library ? { kind: 'library', libraryId: library } : { kind: 'all' }, videoId),
    enabled, gcTime: 0, retry: false
  })
}

export function noteDiscs(resources: VideoResourceDetail[]) {
  return groupPlayback(resources).flatMap((version, index) => version.map(row => ({
    id: row.id,
    disabled: !!row.is_missing || !canPlayBuiltinResource(row),
    label: [playbackTitle(version, index), row.part_number && 'CD' + row.part_number, row.quality,
      row.is_missing && '缺失'].filter(Boolean).join(' · ')
  })))
}
