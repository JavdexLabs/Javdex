import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CatalogIdentity } from '@shared/protocol/identity'
import type { FilmRepeat } from '@shared/desktop/filmQueue'
import { recentPlaybackCatalogKey } from './recentPlayback'
import { FilmQueue, type SavedFilmQueue } from './filmQueue'
import { filmStoreSchema, storedQueue } from './filmQueueSchemas'

interface StoreData {
  mode: { repeat: FilmRepeat; shuffle: boolean }
  catalogs: Record<string, SavedFilmQueue>
}

export class FilmQueueStore {
  private readonly loaded = new Map<string, FilmQueue>()
  private enabled = true
  private data: StoreData = { mode: { repeat: 'off', shuffle: false }, catalogs: {} }

  constructor(private readonly filename: string) {
    try {
      if (fs.existsSync(filename)) this.data = filmStoreSchema.parse(JSON.parse(fs.readFileSync(filename, 'utf8')))
    } catch { /* A damaged device cache must not block playback. */ }
  }

  get(identity: CatalogIdentity) {
    const key = recentPlaybackCatalogKey(identity)
    let films = this.loaded.get(key)
    if (!films) {
      films = new FilmQueue()
      const saved = this.data.catalogs[key]
      if (saved) films.restore(saved)
      this.loaded.set(key, films)
    }
    films.setRepeat(this.data.mode.repeat)
    films.setShuffle(this.data.mode.shuffle)
    return films
  }

  remember(enabled: boolean) {
    if (enabled === this.enabled) return
    this.enabled = enabled
    this.data.catalogs = {}
    if (enabled) {
      for (const [key, queue] of this.loaded) {
        if (queue.entries.length || queue.source) this.data.catalogs[key] = storedQueue(queue.snapshot())
      }
    }
    this.write()
  }

  forget(identity: CatalogIdentity) {
    const key = recentPlaybackCatalogKey(identity)
    this.loaded.get(key)?.clear()
    this.loaded.delete(key)
    delete this.data.catalogs[key]
    this.write()
  }

  save(identity: CatalogIdentity) {
    const key = recentPlaybackCatalogKey(identity)
    const films = this.loaded.get(key)
    if (!films) return
    this.data.mode = { repeat: films.repeat, shuffle: films.shuffle }
    if (this.enabled && (films.entries.length || films.source)) this.data.catalogs[key] = storedQueue(films.snapshot())
    else delete this.data.catalogs[key]
    this.write()
  }

  private write() {
    fs.mkdirSync(path.dirname(this.filename), { recursive: true })
    const temp = this.filename + '.tmp-' + randomUUID()
    try {
      fs.writeFileSync(temp, JSON.stringify(this.data), { mode: 0o600 })
      fs.renameSync(temp, this.filename)
    } finally { fs.rmSync(temp, { force: true }) }
  }
}
