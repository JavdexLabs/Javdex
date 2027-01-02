import type { PlaybackSnapshot, PlaybackTarget } from '@shared/desktop/playback'
import type { FilmAutomaticStart, FilmQueueEntry, FilmQueueSource, FilmSelection } from '@shared/desktop/filmQueue'
import type { FilmQueuePage, FilmQueuePageQuery, FilmQueueRow, FilmQueueState } from '@shared/desktop/filmQueue'
import type { CatalogBackend } from '../application/catalogBackend'
import type { CatalogIdentity } from '@shared/protocol/identity'
import { DIRECT_ID_BATCH_MAX } from '@shared/protocol/limits'
import type { DesktopSessionState } from '@shared/desktop/session'
import type { FilmQueueStore } from './filmQueueStore'
import type { createRecentPlayback } from './recentPlayback'
import { FilmQueue } from './filmQueue'
import { saveFilmQueue } from './saveFilmQueue'
import { PlaybackFailure, playbackFailure } from './playbackFailure'
import { filmPlaybackTarget, readFilmIds, readFilmSelection, type FilmQueueList } from './filmQueueSources'

export interface FilmOpenOptions {
  explicitVersion?: boolean
  list?: FilmQueueList
  source?: FilmQueueSource
  shuffle?: boolean
  waitForStart?: boolean
}
export interface FilmPlaybackCatalog {
  backend: CatalogBackend
  recent?: ReturnType<typeof createRecentPlayback>
  changed?(state: FilmQueueState): void
}

export interface FilmHandoff { start: FilmAutomaticStart; paused?: boolean; presentation?: 'docked' | 'expanded' }

interface PlaybackPort {
  open(target: PlaybackTarget, valid: () => boolean, handoff?: FilmHandoff): Promise<boolean>
  current(): PlaybackSnapshot | null
  started(): boolean
  now(): number
  resume(): void
  stop(): void
}

/** A loaded file may still fail or be cancelled while awaiting a resume choice. */
export class FilmPlayback {
  private activeQueue = new FilmQueue()
  private device?: { store: FilmQueueStore; identity: CatalogIdentity }
  get queue() { return this.activeQueue }
  private pending?: { sessionId: string; automatic?: boolean; commit: () => void; settle?: (started: boolean) => void }
  private showCountdown = true
  private autoQueue = false
  private automaticStart: FilmAutomaticStart = 'start'
  private announcement?: { target: FilmQueueEntry; deadline: number; displayed: number }
  private building?: AbortController
  private scheduling?: Promise<boolean>
  private progress?: FilmQueueState['build']
  private refreshing?: AbortController
  private labels?: { entries: readonly FilmQueueEntry[]; task: AbortController; result: Promise<Map<number, string>> }
  private offline = false
  private request = 0
  private advancing?: number
  private revision = 0
  failures: Array<{ videoId: number; reason: string }> = []
  blocked = false
  private blockedReason?: string
  audio?: FilmQueueState['audio']
  private manualFailure?: FilmQueueState['manualFailure']
  private readonly unavailable = new Set<number>()

  constructor(private readonly port: PlaybackPort, private readonly catalog?: FilmPlaybackCatalog) {}

  connect(store: FilmQueueStore, identity: CatalogIdentity, state: DesktopSessionState) {
    this.cancel()
    this.failures = []
    this.blocked = false
    this.resetFailures()
    this.dropLabels()
    this.device = undefined
    this.activeQueue = new FilmQueue()
    if (state === 'authInvalid' && identity.mode === 'remote') store.forget(identity)
    this.offline = state === 'disconnected' && identity.mode === 'remote'
    if (state === 'available' || this.offline) {
      this.device = { store, identity: { ...identity } }
      this.activeQueue = store.get(identity)
    }
    this.invalidatePages()
  }

  state(): FilmQueueState {
    const queue = this.queue
    return {
      catalogId: this.device?.identity.catalogId ?? this.catalog?.backend.identity.catalogId ?? '',
      revision: this.revision, total: queue.entries.length, index: queue.index, current: queue.current ?? null,
      shuffle: queue.shuffle, repeat: queue.repeat, ended: queue.ended, countdown: this.countdown,
      failures: this.failures.slice(), blocked: this.blocked, blockedReason: this.blocked ? this.blockedReason : undefined,
      offline: this.offline, serverId: this.device?.identity.serverId ?? undefined,
      audio: this.audio, manualFailure: this.manualFailure,
      allUnavailable: !!queue.entries.length && this.unavailable.size === queue.entries.length,
      build: this.progress
    }
  }

  private resetFailures() {
    this.unavailable.clear()
    this.manualFailure = undefined
  }

  private recordFailure(videoId: number, reason: string) {
    if (!this.queue.entries.some(entry => entry.videoId === videoId)) return
    this.manualFailure = { videoId, reason }
    this.unavailable.add(videoId)
    this.publish()
  }

  async recheck() {
    const revision = this.revision
    const missing = new Set<number>()
    for (let offset = 0; offset < this.queue.entries.length; offset += DIRECT_ID_BATCH_MAX) {
      const page = await this.page({ offset, limit: DIRECT_ID_BATCH_MAX })
      if (revision !== this.revision) return
      for (const row of page.items) if (row.unavailable) missing.add(row.videoId)
    }
    this.resetFailures()
    for (const id of missing) this.unavailable.add(id)
    this.invalidatePages()
  }

  private publish() {
    this.catalog?.changed?.(this.state())
  }

  private invalidatePages() {
    this.revision++
    this.publish()
  }

  private save() {
    if (this.labels && this.labels.entries !== this.queue.entries) this.dropLabels()
    this.invalidatePages()
    if (!this.device) return
    try { this.device.store.save(this.device.identity) }
    catch { console.warn('[playback] 无法保存本机播放队列') }
  }

  configure(options: { autoQueue?: boolean; countdown?: boolean; automaticStart?: FilmAutomaticStart }) {
    this.autoQueue = options.autoQueue ?? false
    this.showCountdown = options.countdown ?? true
    this.automaticStart = options.automaticStart ?? 'start'
  }

  get countdown() {
    if (!this.announcement) return
    return { target: this.announcement.target, seconds: Math.max(0, Math.ceil((this.announcement.deadline - this.port.now()) / 1000)) }
  }

  cancelCountdown() {
    // A user can replay the last frame while the next film is still resolving.
    if (this.advancing === this.request) this.request++
    if (!this.announcement) return
    this.announcement = undefined
    this.publish()
  }

  tick() {
    if (!this.announcement) return
    const seconds = this.countdown!.seconds
    if (!seconds) void this.playNow()
    else if (this.announcement.displayed !== seconds) {
      this.announcement.displayed = seconds
      this.publish()
    }
  }

  async playNow() {
    if (!this.announcement) return
    this.cancelCountdown()
    await this.advance()
  }

  cancel() {
    this.request++
    this.scheduling = undefined
    this.cancelBuild()
    this.refreshing?.abort()
    this.pending?.settle?.(false)
    this.pending = undefined
    this.cancelCountdown()
  }

  setAudio(volume: number, muted: boolean) {
    this.audio = { volume, muted }
    this.publish()
  }

  stopped() {
    this.cancel()
    const state = this.port.current()
    if (state) this.setAudio(state.volume, state.muted)
    if (this.queue.releaseRetained()) this.save()
  }

  cancelBuild() {
    this.building?.abort()
    this.building = undefined
    if (this.progress) { this.progress = undefined; this.publish() }
  }

  private buildOptions(task: AbortController) {
    return { recent: this.catalog?.recent, signal: task.signal, progress: (done: number, total: number) => {
      if (task.signal.aborted || done === total) return
      this.progress = { done, total }
      this.publish()
    } }
  }

  private dropLabels() {
    this.labels?.task.abort()
    this.labels = undefined
  }

  // Share the minimal code/title index across keystrokes and result windows.
  // It is never written to the device store or sent with playback ticks.
  private searchLabels(backend: CatalogBackend, entries: readonly FilmQueueEntry[]) {
    if (this.labels?.entries === entries) return this.labels.result
    this.dropLabels()
    const task = new AbortController()
    const result = readFilmIds(backend, entries.map(e => e.videoId), { withLabels: true, signal: task.signal })
      .then(rows => new Map(rows.map(row => [row.videoId, row.label?.toLocaleLowerCase() ?? ''])))
      .catch(error => {
        if (this.labels?.task === task) this.labels = undefined
        throw error
      })
    this.labels = { entries, task, result }
    return result
  }

  async page({ offset = 0, limit = 60, search = '', videoId, next }: FilmQueuePageQuery): Promise<FilmQueuePage> {
    if (!this.catalog) throw new PlaybackFailure('connection')
    const entries = this.queue.entries
    const term = search.trim().toLocaleLowerCase()
    const items: FilmQueueRow[] = []
    let total = entries.length
    let positions: number[]
    if (next) {
      videoId = this.queue.previewNext()?.videoId
      if (!videoId) return { items, total: 0, offset }
    }
    if (videoId != null) {
      const index = entries.findIndex(item => item.videoId === videoId)
      if (index < 0) return { items, total: 0, offset }
      positions = [index]
    } else if (term) {
      const labels = await this.searchLabels(this.catalog.backend, entries)
      total = 0
      positions = []
      for (const [index, entry] of entries.entries()) {
        if (!labels.get(entry.videoId)?.includes(term)) continue
        if (total >= offset && positions.length < limit) positions.push(index)
        total++
      }
    } else {
      const count = Math.min(entries.length - offset, limit)
      positions = Array.from({ length: Math.max(0, count) }, (_, index) => offset + index)
    }
    for (let start = 0; start < positions.length; start += DIRECT_ID_BATCH_MAX) {
      const window = positions.slice(start, start + DIRECT_ID_BATCH_MAX)
      const rows = await this.catalog.backend.queries.videoSelectionCards({ entries: window.map(index => entries[index]) })
      if (this.queue.entries !== entries) throw new PlaybackFailure('identity')
      const cards = new Map(rows.map(row => [row.id, row]))
      for (const index of window) {
        const entry = entries[index]
        const card = cards.get(entry.videoId)
        if (card) items.push({ ...card, ...entry, position: index + 1 })
      }
    }
    // Learn from the cards already read for the dock and visible rows. A manual
    // decoder failure requires an explicit recheck even when its metadata is valid.
    const wasUnavailable = this.unavailable.size === entries.length
    for (const row of items) {
      if (row.unavailable) this.unavailable.add(row.videoId)
      else if (this.manualFailure?.videoId !== row.videoId) this.unavailable.delete(row.videoId)
    }
    if (wasUnavailable !== (this.unavailable.size === entries.length)) this.publish()
    return { items, total, offset }
  }

  async range(source: FilmQueueSource | undefined, anchor: number, end: number) {
    if (!this.catalog) throw new PlaybackFailure('connection')
    const items = source
      ? (await readFilmSelection(this.catalog.backend, { source }, { recent: this.catalog.recent }))?.entries ?? []
      : this.queue.entries
    const a = items.findIndex(item => item.videoId === anchor)
    const b = items.findIndex(item => item.videoId === end)
    if (a < 0 || b < 0) throw new Error('列表已变化，请重新选择')
    return items.slice(Math.min(a, b), Math.max(a, b) + 1).map(item => item.videoId)
  }

  async saveSelection(destination: import('@shared/desktop/filmQueue').FilmQueueDestination, ids?: number[]) {
    if (!this.catalog) throw new PlaybackFailure('connection')
    return saveFilmQueue(this.catalog.backend, this.queue.saveIds(ids), destination)
  }

  async refresh() {
    const source = this.queue.source
    if (!this.catalog) return
    this.refreshing?.abort()
    const task = this.refreshing = new AbortController()
    try {
      if (!source) {
        const entries = this.queue.entries
        const ids = entries.map(item => item.videoId)
        const rows = await readFilmIds(this.catalog.backend, ids, { signal: task.signal })
        if (task.signal.aborted || this.queue.entries !== entries) return
        const present = new Set(rows.map(item => item.videoId))
        const missing = ids.filter(id => !present.has(id))
        this.dropLabels()
        if (missing.length) await this.remove(missing)
        else if (ids.length) this.invalidatePages()
        return
      }
      const list = await readFilmSelection(this.catalog.backend, { source }, { signal: task.signal })
      if (task.signal.aborted || this.queue.source !== source) return
      const state = this.port.current()
      this.dropLabels()
      const entries = this.queue.entries
      this.queue.refresh(list?.entries ?? null, state && !state.clip ? state.target.videoId : undefined)
      if (this.queue.entries !== entries || this.queue.source !== source) {
        this.resetFailures()
        this.save()
      }
      else this.invalidatePages()
      this.retarget()
    } catch {
      // A temporary read error keeps both the last list and its live source.
    } finally { if (this.refreshing === task) this.refreshing = undefined }
  }

  async start(selection: FilmSelection, shuffle = this.queue.shuffle, waitForStart = false) {
    if (!this.catalog) throw new PlaybackFailure('connection')
    this.cancel()
    const task = this.building = new AbortController()
    try {
      const list = await readFilmSelection(this.catalog.backend, selection, this.buildOptions(task))
      if (!list?.entries.length) throw new PlaybackFailure('resource')
      const index = shuffle ? Math.floor(Math.random() * list.entries.length) : 0
      const target = await filmPlaybackTarget(this.catalog.backend, list.entries[index])
      if (task.signal.aborted) return false
      return this.play(target, { list, shuffle, waitForStart })
    } catch (error) {
      if (task.signal.aborted) return false
      throw error
    } finally { if (this.building === task) this.cancelBuild() }
  }

  async schedule(selection: FilmSelection) {
    // A later Next request joins earlier ones. A replacement play or catalog
    // switch invalidates the whole chain, including still-waiting requests.
    const request = this.request
    const previous = this.scheduling
    const run = async () => {
      if (previous) await previous.catch(() => false)
      return request === this.request && this.scheduleSelection(selection)
    }
    const task = this.scheduling = run()
    try { return await task }
    finally { if (this.scheduling === task) this.scheduling = undefined }
  }

  private async scheduleSelection(selection: FilmSelection) {
    if (!this.catalog) throw new PlaybackFailure('connection')
    this.cancelBuild()
    const task = this.building = new AbortController()
    try {
      const list = await readFilmSelection(this.catalog.backend, selection, this.buildOptions(task))
      if (!list?.entries.length || task.signal.aborted) return false
      this.playNext(list.entries)
      return true
    } catch (error) {
      if (task.signal.aborted) return false
      throw error
    } finally { if (this.building === task) this.cancelBuild() }
  }

  playNext(items: readonly FilmQueueEntry[]) {
    this.cancelBuild()
    this.queue.playNext(items)
    this.save()
    this.retarget()
  }

  scheduleMembers(ids: readonly number[]) {
    const selected = new Set(ids)
    this.playNext(this.queue.entries.filter(item => selected.has(item.videoId)))
  }

  move(ids: readonly number[], beforeId: number | null | 'start') {
    this.cancelBuild()
    this.queue.move(ids, beforeId)
    this.save()
    this.retarget()
  }

  mode(options: { shuffle?: boolean; repeat?: import('@shared/desktop/filmQueue').FilmRepeat }) {
    if (options.shuffle != null) this.queue.setShuffle(options.shuffle)
    if (options.repeat) this.queue.setRepeat(options.repeat)
    this.save()
    this.retarget()
  }

  async version(entry: FilmQueueEntry) {
    this.cancelBuild()
    const state = this.port.current()
    if (state && !state.clip && state.target.videoId === entry.videoId && this.queue.current?.videoId === entry.videoId
      && state.phase !== 'ended' && (state.target.resourceId !== entry.resourceId || state.phase === 'error')) {
      return this.switchTo(entry, { start: 'ask', paused: state.phase === 'paused' }, false, () => this.queue.setVersion(entry))
    }
    this.unavailable.delete(entry.videoId)
    if (this.manualFailure?.videoId === entry.videoId) this.manualFailure = undefined
    this.queue.setVersion(entry)
    this.save()
    this.retarget()
    return true
  }

  async remove(videoIds: readonly number[]) {
    this.cancelBuild()
    const state = this.port.current()
    const removingActive = state && !state.clip && videoIds.includes(state.target.videoId)
      && state.target.videoId === this.queue.current?.videoId
    const next = this.queue.remove(videoIds)
    for (const id of videoIds) this.unavailable.delete(id)
    if (this.manualFailure && videoIds.includes(this.manualFailure.videoId)) this.manualFailure = undefined
    this.save()
    if (removingActive) {
      if (next) {
        const switching = this.switchTo(next, { start: 'start', paused: state.phase === 'paused' })
        const request = this.request
        try { return await switching }
        catch (error) {
          // Resolution can fail before the new decoder replaces the removed film.
          if (request === this.request && this.port.current()?.sessionId === state.sessionId) this.port.stop()
          throw error
        }
      }
      this.port.stop()
    } else this.retarget()
    return true
  }

  clear() {
    this.port.stop()
    this.failures = []
    this.blocked = false
    this.resetFailures()
    this.queue.clear()
    this.save()
  }

  private retarget() {
    if (!this.announcement) return
    const old = this.announcement.target
    const skipped = this.failures.every((failure, index) => this.queue.next('ended', index)?.videoId === failure.videoId)
    const next = this.queue.next('ended', skipped ? this.failures.length : 0)
    if (next && next.videoId === old.videoId && next.resourceId === old.resourceId && next.libraryId === old.libraryId) return
    this.cancelCountdown()
    void this.ended()
  }

  ended() {
    return this.advance(true)
  }

  private async advance(fromEnd = false) {
    const request = this.request
    this.advancing = request
    try {
      if (fromEnd) {
        if (this.queue.source) await this.refresh()
        if (request !== this.request) return
        this.failures = []
        this.blocked = false
        this.blockedReason = undefined
      }
      await this.tryNext(fromEnd && this.showCountdown)
    } finally {
      if (this.advancing === request) this.advancing = undefined
    }
  }

  private async tryNext(preview: boolean): Promise<void> {
    const request = this.request
    const revision = this.revision
    while (this.failures.length < 5) {
      const next = this.queue.next('ended', this.failures.length)
      if (!next || this.failures.some(item => item.videoId === next.videoId)
        || (this.failures.length && this.queue.current?.videoId === next.videoId)) {
        this.queue.finish()
        this.save()
        if (this.port.current()?.presentation === 'docked') this.port.stop()
        return
      }
      const start = this.queue.current?.videoId === next.videoId ? 'start' : this.automaticStart
      try {
        if (preview && next.videoId !== this.queue.current?.videoId) {
          // Resolve catalog metadata only. Grants and decoders wait for the handoff.
          if (this.catalog) await filmPlaybackTarget(this.catalog.backend, next)
          if (request !== this.request) return
          if (revision !== this.revision) return this.ended()
          this.announcement = { target: next, deadline: this.port.now() + 5000, displayed: 5 }
          this.publish()
          return
        }
        await this.switchTo(next, { start }, true)
        return
      } catch (error) {
        if (request !== this.request) return
        if (preview && revision !== this.revision) return this.ended()
        const failure = playbackFailure(error)
        if (['authorization', 'connection', 'version', 'identity'].includes(failure.code)) {
          this.blocked = true
          this.blockedReason = failure.message
          this.publish()
          return
        }
        this.failures.push({ videoId: next.videoId, reason: failure.message })
      }
    }
    this.blocked = true
    this.publish()
  }

  async pick(videoId: number, presentation: FilmHandoff['presentation'] = 'docked') {
    const entry = this.queue.entries.find(item => item.videoId === videoId)
    const state = this.port.current()
    if (state && !state.clip && state.target.videoId === videoId && state.phase !== 'error' && state.phase !== 'ended') {
      if (state.phase === 'paused' && state.resumePosition == null) this.port.resume()
      return true
    }
    return entry ? this.switchTo(entry, { start: 'ask', presentation }) : false
  }

  async step(direction: 1 | -1) {
    const request = this.request
    if (direction === 1 && this.queue.source) await this.refresh()
    if (request !== this.request) return false
    const entry = direction === 1 ? this.queue.next() : this.queue.previous()
    if (entry && !this.port.current()) {
      this.cancel()
      this.manualFailure = undefined
      this.queue.select(entry.videoId)
      this.save()
      return true
    }
    return entry ? this.switchTo(entry, { start: 'ask' }) : false
  }

  async restart(presentation: FilmHandoff['presentation'] = 'docked') {
    const shuffle = this.queue.shuffle
    const entries = this.queue.snapshot().entries
    const entry = entries[shuffle ? Math.floor(Math.random() * entries.length) : 0]
    if (!entry) return false
    return this.switchTo(entry, { start: 'ask', presentation }, false, () => {
      this.queue.setShuffle(false)
      this.queue.select(entry.videoId)
      this.queue.setShuffle(shuffle)
    })
  }

  private async switchTo(entry: FilmQueueEntry, handoff: FilmHandoff, automatic = false, commit?: () => void) {
    if (!automatic) this.cancel()
    const request = this.request
    try {
      const { libraryId, videoId, resourceId } = this.catalog ? await filmPlaybackTarget(this.catalog.backend, entry) : entry
      if (request !== this.request) return false
      if (!libraryId || !resourceId) throw new PlaybackFailure('resource')
      if (!await this.port.open({ libraryId, videoId, resourceId }, () => request === this.request, handoff) || request !== this.request) return false
      const state = this.port.current()
      if (!state) return false
      this.pending = { sessionId: state.sessionId, automatic, commit: commit ?? (() => this.queue.select(videoId, automatic)) }
      if (this.port.started()) this.started(state)
      return true
    } catch (error) {
      if (request !== this.request) return false
      const failure = playbackFailure(error)
      if (!automatic && !['connection', 'identity', 'authorization', 'version'].includes(failure.code)) {
        this.recordFailure(entry.videoId, failure.message)
      }
      throw error
    }
  }

  async play(target: PlaybackTarget, options: FilmOpenOptions = {}) {
    this.cancel()
    const task = this.building = new AbortController()
    const valid = () => !task.signal.aborted
    let selection: FilmQueueList | null | undefined = options.list
    try {
      if (this.catalog && this.autoQueue && options.source) {
        selection = await readFilmSelection(this.catalog.backend, { source: options.source }, this.buildOptions(task))
      }
      if (!valid() || !await this.port.open(target, valid) || !valid()) return false
    } catch (error) {
      if (!valid()) return false
      throw error
    } finally { if (this.building === task) this.cancelBuild() }
    const state = this.port.current()
    if (!state) return false
    const entry = options.explicitVersion ? target : { libraryId: target.libraryId, videoId: target.videoId }
    const list = selection?.entries.some(item => item.videoId === entry.videoId) ? selection : undefined
    this.pending = { sessionId: state.sessionId, commit: () => {
      const entries = list?.entries.map(item => item.videoId === entry.videoId ? { ...item, ...entry } : item)
      this.queue.replace(entries ?? [entry], entry.videoId, list?.source)
      if (options.shuffle != null) this.queue.setShuffle(options.shuffle)
    } }
    if (this.port.started()) this.started(state)
    else if (options.waitForStart) {
      const pending = this.pending
      return new Promise<boolean>(settle => { pending.settle = settle })
    }
    return true
  }

  normalViewing(state: PlaybackSnapshot) {
    this.cancel()
    const { target } = state
    this.pending = { sessionId: state.sessionId, commit: () => this.queue.replace([target], target.videoId) }
    if (this.port.started()) this.started(state)
  }

  failed(state: PlaybackSnapshot, reason: string) {
    if (this.pending?.sessionId !== state.sessionId) return false
    const { automatic } = this.pending
    this.pending.settle?.(false)
    this.pending = undefined
    if (!automatic) {
      this.recordFailure(state.target.videoId, reason)
      return false
    }
    this.failures.push({ videoId: state.target.videoId, reason })
    void this.advance()
    return true
  }

  resumed(state: PlaybackSnapshot) {
    if ((!this.queue.ended && !this.blocked) || this.queue.current?.videoId !== state.target.videoId) return
    this.failures = []
    this.blocked = false
    this.queue.select(state.target.videoId)
    this.save()
  }

  started(state: PlaybackSnapshot) {
    if (this.pending?.sessionId !== state.sessionId) return
    const { commit, automatic, settle } = this.pending
    this.pending = undefined
    if (!automatic) {
      this.failures = []
      this.blocked = false
    }
    commit()
    this.resetFailures()
    this.save()
    settle?.(true)
  }
}
