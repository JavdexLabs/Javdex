import { createMovingNotePreview } from './movingNotePreview'
import type { NotePreviewCommand } from '@shared/desktop/playback'
import type { CatalogBackend } from '../application/catalogBackend'
import { setTimeout as delay } from 'node:timers/promises'
import { createNetworkSeekPreview } from './networkSeekPreview'
import { validPreviewSource, type PreviewDecoder } from './seekPreview'
import { createPlaybackSourceResolver } from './playbackSource'

export type PreviewPreferences = { noteMotion?: boolean; noteNetworkHover?: boolean; networkSeekPreview?: boolean; privacyModeEnabled: boolean }

export function createNotePreview(backend: CatalogBackend, settings: () => Promise<PreviewPreferences>,
  open: (file: string, mode?: 'streamPicker') => PreviewDecoder) {
  const resolver = createPlaybackSourceResolver(backend)
  const moving = createMovingNotePreview(backend, settings, open)
  const cache = new Map<string, string>()
  let idle = Promise.resolve()
  let nextNetworkRead = 0
  const requests = new Map<string, AbortController>()
  function dispose() {
    moving.stop()
    for (const job of requests.values()) job.abort()
    requests.clear()
    cache.clear()
  }

  async function run(command: NotePreviewCommand): Promise<string | null> {
    if (command.action === 'clear') { dispose(); return null }
    const { requestId } = command
    if (command.action === 'cancel') { requests.get(requestId)?.abort(); return null }
    if (requests.has(requestId)) return null
    const controller = new AbortController()
    requests.set(requestId, controller)
    const result = idle.then(() => controller.signal.aborted ? null : read(command, controller.signal))
    idle = result.then(() => {}, () => {})
    try { return await result }
    catch { return null }
    finally { if (requests.get(requestId) === controller) requests.delete(requestId) }
  }

  async function read(command: Extract<NotePreviewCommand, { action: 'read' | 'cover' }>, signal: AbortSignal) {
    const { catalogId } = command
    const allowed = async (network: boolean) => {
      const prefs = await settings()
      return !signal.aborted && backend.identity.catalogId === catalogId &&
        !prefs.privacyModeEnabled && (!network || prefs.networkSeekPreview === true)
    }
    if (!await allowed(backend.mode === 'remote')) return null
    let target: { resourceId: number; videoId: number; libraryId: number }
    let timeMs: number
    if (command.action === 'cover') {
      const { videoId, resourceId } = command
      const origin = await backend.notes.source({ videoId, resourceId })
      if (!origin || origin.durationMs != null && command.timeMs >= origin.durationMs) return null
      target = { videoId, resourceId, libraryId: origin.libraryId }
      timeMs = command.timeMs
    } else {
      const { ref } = command
      const note = await backend.notes.get({ id: ref.id })
      if (!note || note.deletedAt || note.revision !== ref.revision || note.generation !== ref.generation ||
        note.status !== 'available' || note.startMs == null || !note.resourceId || !note.videoId || !note.libraryId) return null
      target = { resourceId: note.resourceId, videoId: note.videoId, libraryId: note.libraryId }
      timeMs = note.coverMs ?? note.startMs
    }
    if (signal.aborted || backend.identity.catalogId !== catalogId) return null
    const source = await resolver.resolve(target)
    try {
      const network = source.mode !== 'local'
      if (!validPreviewSource(source) || !await allowed(network)) return null
      const key = source.resumeKey + ':' + timeMs
      if ((command.action === 'cover' || !command.regenerate) && cache.has(key)) return cache.get(key)!
      if (network) {
        await delay(Math.max(600, nextNetworkRead - Date.now()), undefined, { signal })
        if (!await allowed(true)) return null
        nextNetworkRead = Date.now() + 2000
        signal = AbortSignal.any([signal, AbortSignal.timeout(4000)])
      }
      await resolver.validate(source, 'media', signal)
      signal.throwIfAborted()
      const decoder = network ? createNetworkSeekPreview(source.locator, input => open(input, 'streamPicker')) : open(source.locator)
      const stop = () => decoder.close()
      signal.addEventListener('abort', stop, { once: true })
      try {
        const { bytes } = await decoder.read('precise ' + timeMs / 1000, true, signal)
        await resolver.validate(source, 'media', signal)
        if (!await allowed(network)) return null
        const image = 'data:image/jpeg;base64,' + bytes.toString('base64')
        cache.set(key, image)
        if (cache.size > 256) cache.delete(cache.keys().next().value!)
        return image
      } finally {
        signal.removeEventListener('abort', stop)
        if (!signal.aborted) stop()
      }
    } finally { resolver.release(source) }
  }
  return { run, dispose, motion: moving.run, pressure: moving.pressure }
}
