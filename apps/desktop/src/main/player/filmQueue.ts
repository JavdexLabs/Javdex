import type { FilmListSource, FilmQueueEntry, FilmRepeat } from '@shared/desktop/filmQueue'

function distinct(items: readonly FilmQueueEntry[]) {
  const unique = new Map<number, FilmQueueEntry>()
  for (const item of items) if (!unique.has(item.videoId)) unique.set(item.videoId, item)
  return Array.from(unique.values())
}

function sameFilm(a: FilmQueueEntry, b: FilmQueueEntry) {
  return a.videoId === b.videoId && a.libraryId === b.libraryId && a.resourceId === b.resourceId
}

export interface SavedFilmQueue {
  entries: FilmQueueEntry[]
  round?: number[]
  currentId: number | null
  source?: FilmListSource
  ended: boolean
  nextTail: number | null
}

export class FilmQueue {
  private order: FilmQueueEntry[] = []
  private currentId: number | null = null
  private nextTail: number | null = null
  private loop: FilmRepeat = 'off'
  private completed = false
  private arranged: FilmQueueEntry[] | null = null
  private nextRound: { entries: FilmQueueEntry[]; index: number } | null = null
  private origin?: FilmListSource
  private retained: number | null = null

  constructor(private readonly random: () => number = Math.random) {}

  get entries(): readonly FilmQueueEntry[] { return this.order }
  get current() { return this.order[this.index] }
  get index() { return this.order.findIndex(item => item.videoId === this.currentId) }
  get repeat() { return this.loop }
  get ended() { return this.completed }
  get shuffle() { return this.arranged !== null }
  get source() { return this.origin }

  snapshot(): SavedFilmQueue {
    return {
      entries: this.arranged ?? this.order, currentId: this.currentId, source: this.origin,
      round: this.shuffle ? this.order.map(item => item.videoId) : undefined,
      nextTail: this.nextTail, ended: this.ended
    }
  }

  restore(saved: SavedFilmQueue) {
    const entries = new Map(saved.entries.map(item => [item.videoId, item]))
    this.replace(saved.entries, saved.currentId && entries.has(saved.currentId) ? saved.currentId : null, saved.source)
    if (saved.round?.length === entries.size && new Set(saved.round).size === entries.size
      && saved.round.every(id => entries.has(id))) {
      this.arranged = this.order
      this.order = saved.round.map(id => entries.get(id)!)
    }
    this.currentId ??= this.order[0]?.videoId ?? null
    this.completed = saved.ended
    this.nextTail = saved.nextTail && entries.has(saved.nextTail) ? saved.nextTail : null
  }

  private freeze() {
    this.origin = undefined
    this.retained = null
  }

  private shuffled(items: readonly FilmQueueEntry[]) {
    const result = items.slice()
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1))
      const item = result[i]
      result[i] = result[j]
      result[j] = item
    }
    return result
  }

  setShuffle(enabled: boolean) {
    if (enabled === this.shuffle) return
    this.nextRound = null
    if (enabled) {
      const current = this.current
      this.arranged = this.order
      this.order = current
        ? [current, ...this.shuffled(this.order.filter(item => item !== current))]
        : this.shuffled(this.order)
    } else {
      this.order = this.arranged!
      this.arranged = null
    }
    this.nextTail = null
  }

  saveIds(selection?: readonly number[]) {
    const ids = selection && new Set(selection)
    return (this.arranged ?? this.order).filter(item => !ids || ids.has(item.videoId)).map(item => item.videoId)
  }

  move(videoIds: readonly number[], beforeId: number | null | 'start') {
    const selected = new Set(videoIds)
    const moving = this.order.filter(item => selected.has(item.videoId))
    const remaining = this.order.filter(item => !selected.has(item.videoId))
    const index = beforeId === 'start' ? 0 : beforeId === null ? remaining.length : remaining.findIndex(item => item.videoId === beforeId)
    if (index === -1 || !moving.length) return
    const next = [...remaining.slice(0, index), ...moving, ...remaining.slice(index)]
    if (next.every((item, i) => item === this.order[i])) return
    this.freeze()
    this.order = next
    this.nextRound = null
    this.arranged = null
    this.nextTail = null
  }

  finish() {
    this.completed = true
    this.nextTail = null
    this.releaseRetained()
  }

  releaseRetained() {
    if (this.retained === null) return false
    const index = this.index
    const keep = (item: FilmQueueEntry) => item.videoId !== this.retained
    this.order = this.order.filter(keep)
    if (this.arranged) this.arranged = this.arranged.filter(keep)
    if (this.currentId === this.retained) this.currentId = (this.order[index] ?? this.order.at(-1))?.videoId ?? null
    this.retained = null
    this.nextRound = null
    return true
  }

  remove(videoIds: readonly number[]) {
    const ids = new Set(videoIds)
    const removedCurrent = this.currentId !== null && ids.has(this.currentId)
    const following = removedCurrent
      ? this.order.slice(this.index + 1).find(item => !ids.has(item.videoId))
      : undefined
    const keep = (item: FilmQueueEntry) => !ids.has(item.videoId)
    const retained = this.order.filter(keep)
    if (retained.length === this.order.length) return
    this.freeze()
    this.order = retained
    if (this.arranged) this.arranged = this.arranged.filter(keep)
    this.nextRound = null
    if (this.nextTail && ids.has(this.nextTail)) this.nextTail = null
    if (removedCurrent) {
      this.currentId = following?.videoId ?? retained.at(-1)?.videoId ?? null
      this.completed = false
      this.nextTail = null
    }
    return following
  }

  clear() {
    this.freeze()
    this.order = []
    if (this.arranged) this.arranged = []
    this.currentId = this.nextTail = this.nextRound = null
    this.completed = false
  }

  setVersion(replacement: FilmQueueEntry) {
    const existing = this.order.find(item => item.videoId === replacement.videoId)
    if (!existing || sameFilm(existing, replacement)) return
    this.freeze()
    const update = (item: FilmQueueEntry) => item.videoId === replacement.videoId ? replacement : item
    this.order = this.order.map(update)
    if (this.arranged) this.arranged = this.arranged.map(update)
    if (this.nextRound) this.nextRound.entries = this.nextRound.entries.map(update)
  }

  setRepeat(repeat: FilmRepeat) {
    this.loop = repeat
    if (repeat !== 'all') this.nextRound = null
  }

  previous() {
    const index = this.index
    return index > 0 ? this.order[index - 1] : this.loop === 'all' ? this.order.at(-1) : undefined
  }

  previewNext() {
    return this.upcoming('manual', 0, true)
  }

  next(reason: 'manual' | 'ended' = 'manual', skip = 0) {
    return this.upcoming(reason, skip, false)
  }

  private upcoming(reason: 'manual' | 'ended', skip: number, preview: boolean) {
    if (reason === 'ended' && this.loop === 'one') return skip === 0 ? this.current : undefined
    if (skip >= this.order.length) return
    const index = this.index + 1 + skip
    const upcoming = this.order[index]
    if (upcoming || this.loop !== 'all') return upcoming
    if (!this.arranged || this.order.length < 2) return this.order[index % this.order.length]
    if (!this.nextRound) {
      const entries = this.shuffled(this.arranged)
      if (entries[0].videoId === this.currentId) entries.push(entries.shift()!)
      // Only a requested handoff can commit the prepared round.
      this.nextRound = { entries, index: -1 }
    }
    const at = index - this.order.length
    if (!preview) this.nextRound.index = at
    return this.nextRound.entries[at]
  }

  select(videoId: number, automatic = false) {
    if (!this.order.some(item => item.videoId === videoId)) return
    if (!automatic || this.nextTail === videoId || this.order[this.index + 1]?.videoId !== videoId) this.nextTail = null
    if (this.nextRound?.entries[this.nextRound.index]?.videoId === videoId) this.order = this.nextRound.entries
    this.nextRound = null
    this.currentId = videoId
    this.completed = false
    if (this.retained !== videoId) this.releaseRetained()
  }

  replace(source: readonly FilmQueueEntry[], currentId: number | null, origin?: FilmListSource) {
    this.origin = origin
    this.retained = null
    const shuffle = this.shuffle
    this.arranged = null
    this.nextRound = null
    this.order = distinct(source)
    this.currentId = currentId
    this.completed = false
    this.nextTail = null
    this.setShuffle(shuffle)
  }

  refresh(entries: readonly FilmQueueEntry[] | null, playingId?: number) {
    if (!this.origin) return
    if (entries === null) return this.freeze()
    const current = this.current
    const existing = new Map(this.order.map(item => [item.videoId, item]))
    const next = distinct(entries).map(item => {
      const prior = existing.get(item.videoId)
      return prior?.libraryId != null ? prior : item
    })
    this.retained = null
    if (current && !next.some(item => item.videoId === current.videoId)) {
      if (current.videoId === playingId) {
        this.retained = playingId
        const previous = this.arranged ?? this.order
        next.splice(previous.findIndex(item => item.videoId === playingId), 0, current)
      } else {
        const ids = new Set(next.map(item => item.videoId))
        const survives = (item: FilmQueueEntry) => ids.has(item.videoId)
        this.currentId = (this.order.slice(this.index + 1).find(survives)
          ?? this.order.slice(0, this.index).reverse().find(survives))?.videoId ?? null
      }
    }
    this.currentId ??= next[0]?.videoId ?? null
    const base = this.arranged ?? this.order
    if (base.length === next.length && base.every((item, i) => sameFilm(item, next[i]))) return
    if (this.arranged) {
      const incoming = new Map(next.map(item => [item.videoId, item]))
      const round: FilmQueueEntry[] = []
      for (const item of this.order) {
        const kept = incoming.get(item.videoId)
        if (kept) round.push(kept)
        incoming.delete(item.videoId)
      }
      const first = round.findIndex(item => item.videoId === this.currentId) + 1
      const additions = this.shuffled(Array.from(incoming.values()))
      const merged = round.slice(0, first)
      let cursor = first
      while (additions.length && cursor < round.length) {
        const add = this.random() * (additions.length + round.length - cursor) < additions.length
        merged.push(add ? additions.pop()! : round[cursor++])
      }
      this.order = [...merged, ...round.slice(cursor), ...additions]
      this.arranged = next
    } else this.order = next
    this.nextTail = null
    this.nextRound = null
  }

  playNext(items: readonly FilmQueueEntry[]) {
    const existing = new Map(this.order.map(item => [item.videoId, item]))
    const requested = distinct(items).filter(item => item.videoId !== this.currentId)
      .map(item => item.resourceId == null ? existing.get(item.videoId) ?? item : item)
    if (!requested.length) return
    this.nextRound = null
    if (this.loop === 'one') this.loop = 'off'
    const ids = new Set(requested.map(item => item.videoId))
    const insert = (order: FilmQueueEntry[]) => {
      const end = order.findIndex(item => item.videoId === (this.nextTail ?? this.currentId)) + 1
      return [
        ...order.slice(0, end).filter(item => !ids.has(item.videoId)),
        ...requested,
        ...order.slice(end).filter(item => !ids.has(item.videoId))
      ]
    }
    const next = insert(this.order)
    if (next.length !== this.order.length || next.some((item, i) => !sameFilm(item, this.order[i]))) {
      this.freeze()
      this.order = next
      if (this.arranged) this.arranged = insert(this.arranged)
    }
    this.nextTail = requested.at(-1)!.videoId
    if (this.completed || this.currentId == null) {
      this.currentId = requested[0].videoId
      this.completed = false
    }
  }
}
