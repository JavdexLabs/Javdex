import { createNetworkMotionPreview } from './networkSeekPreview'
import type { PreviewPreferences } from './notePreview'
import type { NoteMotionCommand, NoteMotionFrame } from '@shared/desktop/playback'
import type { CatalogBackend } from '../application/catalogBackend'
import { createPlaybackSourceResolver } from './playbackSource'
import { validPreviewSource, type PreviewDecoder } from './seekPreview'

type Start = Extract<NoteMotionCommand, { action: 'start' }>
interface Session {
  command: Start
  decoder?: PreviewDecoder
  release?: () => void
  frames: NoteMotionFrame[]
  startMs: number
  endMs: number
  cursor: number
  reading: boolean
  network: boolean
  timeout?: NodeJS.Timeout
}

/** Only the first pass needs the media. Replay the short silent loop from memory. */
export function createMovingNotePreview(backend: CatalogBackend, settings: () => Promise<PreviewPreferences>,
  open: (file: string, mode?: 'streamPicker') => PreviewDecoder) {
  const resolver = createPlaybackSourceResolver(backend)
  let active: Session | undefined
  let busy = false
  let failure: { id: string; time: number; pause: boolean } | undefined

  function release(session: Session) {
    session.decoder?.close()
    session.decoder = undefined
    session.release?.()
    session.release = undefined
  }

  function stop() {
    clearTimeout(active?.timeout)
    if (active) release(active)
    active = undefined
  }

  function failed(session: Session) {
    if (session !== active) return
    const id = session.command.ref.id, time = Date.now()
    failure = { id, time, pause: failure?.id === id && time - failure.time < 10000 }
    stop()
  }

  function deadline(session: Session, ms: number) {
    clearTimeout(session.timeout)
    session.timeout = setTimeout(() => {
      if (session !== active) return
      if (session.reading) failed(session)
      else stop()
    }, ms)
    session.timeout.unref()
  }

  async function allowed(session: Session) {
    const prefs = await settings()
    return !busy && active === session && backend.identity.catalogId === session.command.catalogId &&
      prefs.noteMotion !== false && !prefs.privacyModeEnabled &&
      (!session.network || (prefs.networkSeekPreview !== false && (session.command.manual || prefs.noteNetworkHover !== false)))
  }

  async function prepare(session: Session) {
    const { ref } = session.command
    const note = await backend.notes.get({ id: ref.id })
    if (session !== active || !note || note.deletedAt || note.revision !== ref.revision || note.generation !== ref.generation ||
      note.status !== 'available' || note.startMs == null || !note.resourceId || !note.videoId || !note.libraryId) return false
    const target = { resourceId: note.resourceId, videoId: note.videoId, libraryId: note.libraryId }
    const source = await resolver.resolve(target)
    if (session !== active) { resolver.release(source); return false }
    session.release = () => resolver.release(source)
    session.network = source.mode !== 'local'
    if (!validPreviewSource(source) || !await allowed(session)) return false
    await resolver.validate(source)
    if (session !== active) return false
    session.startMs = note.startMs
    session.endMs = note.endMs == null ? note.startMs + 5000 : Math.min(note.endMs, note.startMs + 6000)
    session.decoder = session.network
      ? createNetworkMotionPreview(source.locator, input => open(input, 'streamPicker'))
      : open(source.locator)
    return true
  }

  async function frame(session: Session) {
    const { decoder, frames, startMs } = session
    if (decoder) {
      const command = !frames.length ? 'precise ' + startMs / 1000 : frames.length === 1 ? 'play' : 'read'
      const { bytes, seconds, duration } = await decoder.read(command, true)
      if (active !== session || seconds == null || duration == null) return null
      session.endMs = Math.min(session.endMs, Math.round(duration * 1000))
      const positionMs = Math.max(startMs, Math.round(seconds * 1000))
      if (positionMs < session.endMs && frames.length < 100) {
        const value = { image: 'data:image/jpeg;base64,' + bytes.toString('base64'), positionMs, startMs, endMs: session.endMs }
        frames.push(value)
        return value
      }
      release(session)
    }
    return frames[session.cursor++ % frames.length] ?? null
  }

  async function run(command: NoteMotionCommand): Promise<NoteMotionFrame | null> {
    if (command.action === 'start') {
      stop()
      if (failure?.pause && failure.id === command.ref.id && Date.now() - failure.time < 10000) return null
      active = { command, frames: [], cursor: 0, startMs: 0, endMs: 0, reading: false, network: backend.mode === 'remote' }
    }
    const session = active
    if (!session || session.command.requestId !== command.requestId) return null
    if (command.action === 'stop') { stop(); return null }
    if (session.reading) return null
    session.reading = true
    deadline(session, command.action === 'start' ? 4000 : 1500)
    try {
      if (await allowed(session) && (command.action !== 'start' || await prepare(session))) {
        const result = await frame(session)
        if (result && await allowed(session)) {
          if (session.frames.length > 1) failure = undefined
          deadline(session, 1500)
          return result
        }
      }
    } catch { failed(session) }
    finally { session.reading = false }
    if (session === active) stop()
    return null
  }

  function pressure(value: boolean) {
    busy = value
    if (busy) stop()
  }

  return { run, stop, pressure }
}
