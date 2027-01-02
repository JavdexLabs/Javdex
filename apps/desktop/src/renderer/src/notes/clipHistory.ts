import { useEffect, useSyncExternalStore } from 'react'
import type { ClipQueueMode, PlaybackClip } from '@shared/desktop/playback'

export const clipModes = { sequential: '顺序播放', all: '队列循环', one: '单片段循环', shuffle: '随机播放' }
const changed = 'clip-history-changed'

function key(catalogId: string, playlistId: string) {
  return 'clip-history:' + catalogId + ':' + playlistId
}

function subscribe(update: () => void) {
  window.addEventListener(changed, update)
  return () => window.removeEventListener(changed, update)
}

function read(id: string) {
  try { return localStorage.getItem(id) } catch { return null }
}

function save(id: string, mode: ClipQueueMode, noteId?: string) {
  try {
    localStorage.setItem(id, JSON.stringify({ mode, noteId }))
    window.dispatchEvent(new Event(changed))
  } catch { /* Playback also works without local preferences. */ }
}

export function useClipHistory(catalogId: string, playlistId: string) {
  const id = key(catalogId, playlistId)
  const raw = useSyncExternalStore(subscribe, () => read(id))
  let mode: ClipQueueMode = 'sequential'
  let noteId: string | undefined
  try {
    const item = raw && JSON.parse(raw)
    if (item && Object.hasOwn(clipModes, item.mode)) mode = item.mode
    if (typeof item?.noteId === 'string') noteId = item.noteId
  } catch { /* Discard malformed local state. */ }
  return { mode, noteId, setMode: (next: ClipQueueMode) => save(id, next, noteId) }
}

export function useRememberClip(catalogId: string | null | undefined, clip?: PlaybackClip) {
  const { playlistId, noteId, queueMode, ended, index, total } = clip ?? {}
  useEffect(() => {
    if (!catalogId || !noteId || clip?.mode !== 'queue') return
    if (!playlistId) {
      save(key(catalogId, 'temporary'), queueMode ?? 'sequential')
      return
    }
    const completed = ended && index !== undefined && index + 1 === total && queueMode !== 'all'
    save(key(catalogId, playlistId), queueMode ?? 'sequential', completed ? undefined : noteId)
  }, [catalogId, playlistId, noteId, queueMode, ended, index, total, clip?.mode])
}
