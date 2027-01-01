import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import { isVrProjection } from '@shared/videoTypes'
import type { PlaybackSource } from './playbackSource'
import { isCoverPlaybackHandle } from './personalCoverSource'
import { isDecoderStream } from './strmPlayback'
import { createNetworkSeekPreview } from './networkSeekPreview'

export interface PreviewDecoder {
  read(command: string, thumbnail: boolean, signal?: AbortSignal): Promise<{ bytes: Buffer; seconds?: number; duration?: number }>
  close(): void
}
interface Reader {
  sessionId: string
  network: boolean
  decoder?: PreviewDecoder
  running?: AbortController
  failures: number
  nextRead: number
  idle?: NodeJS.Timeout
}

function eligible(state: PlaybackSnapshot | null): state is PlaybackSnapshot & { duration: number } {
  return !!state && state.presentation !== 'docked' && state.seekable && !state.switchingDisc
    && (!state.vrView || state.vrView.mode === 'flat')
    && state.resumePosition == null && ['playing', 'paused', 'ended'].includes(state.phase) && !!state.duration
    && (state.source === 'local' || state.networkSeekPreview === true && !state.seeking)
}

export function validPreviewSource(source: PlaybackSource): boolean {
  if (isVrProjection(source.projection)) return false
  if (source.mode === 'local') return path.isAbsolute(source.locator)
  if (source.mode === 'remote') return isCoverPlaybackHandle(source.locator)
  return isDecoderStream(source.locator)
}

/** The playback session owns the source and any remote grant. Never release the player's grant here. */
export function createSeekPreview(
  session: { snapshot(): PlaybackSnapshot | null; currentSource(id: string): PlaybackSource },
  validate: (source: PlaybackSource, signal: AbortSignal) => Promise<void>,
  open: (file: string, mode?: 'streamPicker') => PreviewDecoder
) {
  let reader: Reader | undefined

  function stop(current: Reader): void {
    clearTimeout(current.idle)
    current.running?.abort()
    current.running = undefined
    current.decoder?.close()
    current.decoder = undefined
  }

  function dispose(): void {
    if (reader) stop(reader)
    reader = undefined
  }

  function update(state: PlaybackSnapshot | null): void {
    if (!reader) return
    if (!state || reader.sessionId !== state.sessionId || (state.vrView && state.vrView.mode !== 'flat')) return dispose()
    if (!reader.network) return
    if (!state.networkSeekPreview || state.presentation === 'docked') dispose()
    else if (!eligible(state) && reader.running) stop(reader)
  }

  function cancel(sessionId: string): void {
    if (reader?.sessionId === sessionId && reader.network && reader.running) stop(reader)
  }

  async function read(sessionId: string, seconds: number | null, exact: boolean): Promise<string | null> {
    if (seconds == null) {
      cancel(sessionId)
      return null
    }
    const state = session.snapshot()
    if (!eligible(state) || state.sessionId !== sessionId || !Number.isFinite(seconds) || seconds < 0 || seconds > state.duration) return null
    const network = state.source !== 'local'
    if (network && !exact) return null
    if (reader?.sessionId !== sessionId) dispose()
    reader ??= { sessionId, network, failures: 0, nextRead: 0 }
    const current = reader
    if (current.running || current.nextRead === Infinity || (current.failures > 0 && current.nextRead > Date.now())) return null
    clearTimeout(current.idle)
    const task = new AbortController()
    current.running = task
    const active = (): boolean => {
      const latest = session.snapshot()
      return !task.signal.aborted && reader === current && eligible(latest) && latest.sessionId === sessionId
    }
    try {
      if (network && current.nextRead > Date.now()) await delay(current.nextRead - Date.now(), undefined, { signal: task.signal })
      if (!active()) return null
      if (network) current.nextRead = Date.now() + 2000
      const signal = network ? AbortSignal.any([task.signal, AbortSignal.timeout(4000)]) : task.signal
      if (!current.decoder) {
        const source = session.currentSource(sessionId)
        if (source.mode !== state.source || !validPreviewSource(source)) {
          current.nextRead = Infinity
          return null
        }
        await validate(source, signal)
        signal.throwIfAborted()
        if (!active()) return null
        current.decoder = network
          ? createNetworkSeekPreview(source.locator, input => open(input, 'streamPicker'))
          : open(source.locator)
      }
      const { bytes } = await current.decoder.read((exact ? 'precise ' : 'preview ') + seconds, true, signal)
      signal.throwIfAborted()
      if (!active()) return null
      current.failures = 0
      return 'data:image/jpeg;base64,' + bytes.toString('base64')
    } catch {
      if (task.signal.aborted) return null
      // Network failures cool down independently from playback and the gateway's own backoff.
      current.nextRead = network && ++current.failures < 3 ? Date.now() + 15000 * current.failures : Infinity
      current.decoder?.close()
      current.decoder = undefined
      return null
    } finally {
      if (current.running === task) {
        current.running = undefined
        if (current.decoder) current.idle = setTimeout(dispose, 15000).unref()
      }
    }
  }
  return { read, update, cancel, dispose }
}
