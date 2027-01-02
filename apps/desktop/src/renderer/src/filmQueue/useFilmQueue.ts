import { useSyncExternalStore } from 'react'
import type { FilmQueueState } from '@shared/desktop/filmQueue'
import { api } from '../api'
import { observeFilmSources } from '../query/filmSourceChanges'
import { useDesktopSession } from '../desktop/DesktopSessionContext'

let current: FilmQueueState | null = null
let unsubscribe: (() => void) | undefined
let generation = 0
const listeners = new Set<() => void>()
const snapshot = () => current

function publish(state: FilmQueueState) {
  generation++
  current = state
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1 && api.filmQueue) {
    const disconnect = api.filmQueue.onChanged(publish)
    const stop = observeFilmSources(() => {
      if (!current?.catalogId) return
      void api.filmQueue.command({ catalogId: current.catalogId, action: 'refresh' }).catch(() => {})
    })
    unsubscribe = () => { disconnect(); stop() }
    const read = ++generation
    void api.filmQueue.state().then(value => {
      if (read === generation) publish(value)
    }).catch(() => {})
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      generation++
      unsubscribe?.()
      unsubscribe = undefined
      current = null
    }
  }
}

/** All mounted surfaces share one subscription. The decoder clock is a separate channel. */
export function useFilmQueue() {
  const { session } = useDesktopSession()
  const state = useSyncExternalStore(subscribe, snapshot)
  if (session.state === 'authInvalid' || session.catalogId && state?.catalogId !== session.catalogId) return null
  if (session.serverId && session.serverId !== state?.serverId) return null
  return state
}
