import { randomUUID } from 'node:crypto'
import type { ClipQueueMode, NotePlaybackCommand, PlaybackClip, PlaybackTarget } from '@shared/desktop/playback'
import type { VideoNote } from '@shared/videoNotes'
import { PlaybackFailure, playbackFailure } from './playbackFailure'

export function notePosition(note: VideoNote | null | undefined, ref: NotePlaybackCommand['notes'][number]) {
  if (!note) throw new PlaybackFailure('noteDeleted')
  if (note.status === 'detached') throw new PlaybackFailure('noteDetached')
  if (note.status === 'review') throw new PlaybackFailure('noteReview')
  if (note.status === 'missing') throw new PlaybackFailure('noteMissing')
  if (note.id !== ref.id || note.generation !== ref.generation) throw new PlaybackFailure('noteChanged')
  if ('startMs' in ref) {
    if (note.videoId !== ref.videoId || note.resourceId !== ref.resourceId || note.libraryId !== ref.libraryId) {
      throw new PlaybackFailure('clipSourceChanged')
    }
    if (note.startMs !== ref.startMs || note.endMs !== ref.endMs) throw new PlaybackFailure('clipTimeChanged')
  } else if (note.revision !== ref.revision) throw new PlaybackFailure('noteChanged')
  const { videoId, libraryId, resourceId, startMs } = note
  if (!videoId || !libraryId || !resourceId || startMs == null) throw new PlaybackFailure('resource')
  return { target: { videoId, libraryId, resourceId }, startMs, endMs: note.endMs }
}

export class NoteQueue {
  id = randomUUID()
  private original: NotePlaybackCommand['notes']
  readonly command: NotePlaybackCommand
  readonly start: number
  private remainingMs: number[] = []
  private failures = new Map<number, string>()
  constructor(command: NotePlaybackCommand) {
    this.command = structuredClone(command)
    const rows = this.command.notes
    this.original = rows.slice()
    this.start = command.startId ? rows.findIndex(note => note.id === command.startId) : 0
    if (this.start < 0) throw new PlaybackFailure('clipRemoved')
    if (command.queueMode === 'shuffle') {
      const fixed = command.startId ? 1 : 0
      if (fixed) rows.unshift(...rows.splice(this.start, 1))
      this.shuffle(fixed)
      this.start = 0
    }
    this.measure()
  }

  snapshot() {
    return { ...structuredClone(this.command), originalIds: this.original.map(row => row.id) }
  }

  restart() {
    return new NoteQueue({ ...this.command, notes: this.original, startId: undefined })
  }

  setMode(mode: ClipQueueMode, clip: PlaybackClip) {
    if (clip.index == null || mode === this.command.queueMode) return
    const failures = new Map(this.skipped().map(item => [this.command.notes[item.index].id, item.reason]))
    if (mode === 'shuffle') this.shuffle(clip.index + 1)
    else if (this.command.queueMode === 'shuffle') this.command.notes = this.original.slice()
    this.command.queueMode = mode
    this.update(clip, failures)
  }

  private update(clip: PlaybackClip, failures: Map<string, string>) {
    this.failures.clear()
    this.command.notes.forEach((row, index) => {
      const reason = failures.get(row.id)
      if (reason) this.failures.set(index, reason)
    })
    this.measure()
    clip.index = this.command.notes.findIndex(row => row.id === clip.noteId)
    clip.queueId = this.id = randomUUID()
    clip.queueMode = this.command.queueMode
    clip.total = this.command.notes.length
    clip.remainingMs = this.remainingMs[clip.index]
    clip.nextTitle = this.nextTitle(clip.index)
    clip.failures = this.skipped()
  }

  edit(clip: PlaybackClip, noteId: string, beforeId?: string | null) {
    const rows = this.command.notes
    const entry = rows.find(row => row.id === noteId)
    if (!entry || beforeId === noteId) return false
    const updated = rows.filter(row => row !== entry)
    if (beforeId !== undefined) {
      const target = beforeId === null ? updated.length : updated.findIndex(row => row.id === beforeId)
      if (target < 0 || rows[target] === entry) return false
      updated.splice(target, 0, entry)
      if (this.command.queueMode === 'shuffle') this.command.queueMode = 'sequential'
      this.original = updated.slice()
    } else {
      this.original = this.original.filter(row => row.id !== noteId)
      if (this.command.startId === noteId) delete this.command.startId
    }
    const failures = new Map(this.skipped().map(item => [rows[item.index].id, item.reason]))
    this.command.notes = updated
    this.update(clip, failures)
    return true
  }

  private shuffle(fixed: number) {
    const rows = this.command.notes
    for (let i = rows.length - 1; i > fixed; i--) {
      const j = fixed + Math.floor(Math.random() * (i + 1 - fixed))
      const saved = rows[i]
      rows[i] = rows[j]
      rows[j] = saved
    }
  }

  private nextTitle(index: number) {
    const { notes, queueMode } = this.command
    const next = notes[index + 1] ?? (queueMode === 'all' ? notes[0] : undefined)
    return next && 'title' in next ? next.title || next.videoTitle || undefined : undefined
  }

  private measure() {
    const rows = this.command.notes
    let duration = 0
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]
      if (!('startMs' in row)) continue
      this.remainingMs[i] = duration
      if (row.startMs != null && row.endMs != null) duration += row.endMs - row.startMs
    }
  }

  failed(index: number, reason: string) {
    this.failures.set(index, reason)
  }

  skipped() {
    return Array.from(this.failures, ([index, reason]) => ({ index, reason }))
  }

  unavailable() {
    const error = new PlaybackFailure('noteQueue')
    const reasons = this.skipped().map(item => '第 ' + (item.index + 1) + ' 段 ' + item.reason)
    error.message += '，已跳过 ' + reasons.length + ' 段 · ' + reasons.join('，')
    return error
  }

  async play(from: number, step: 1 | -1, canReturn: boolean, current: () => boolean,
    read: (catalogId: string, id: string) => Promise<VideoNote | null>,
    open: (target: PlaybackTarget, clip: PlaybackClip) => Promise<boolean>) {
    const { notes, catalogId } = this.command
    for (let count = 0; current() && count < notes.length; count++) {
      let index = from + count * step
      if (this.command.queueMode === 'all') index = (index + notes.length) % notes.length
      else if (index < 0 || index >= notes.length) break
      const ref = notes[index]
      try {
        const note = await read(catalogId, ref.id)
        if (!current()) return false
        const { target, startMs, endMs } = notePosition(note, ref)
        if (endMs == null || endMs <= startMs) throw new PlaybackFailure('noteRange')
        this.failures.delete(index)
        return await open(target, {
          queueId: this.id, queueMode: this.command.queueMode,
          playlistId: this.command.playlistId, noteId: ref.id, remainingMs: this.remainingMs[index], nextTitle: this.nextTitle(index),
          mode: 'queue', index, total: notes.length, startMs, endMs, ended: false, canReturn, failures: this.skipped()
        })
      } catch (error) {
        if (!current()) return false
        this.failures.set(index, playbackFailure(error).message)
      }
    }
    return false
  }
}
