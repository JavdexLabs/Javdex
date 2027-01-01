import { canPlayBuiltinResource, type PlaybackTarget } from '@shared/desktop/playback'
import { PlaybackFailure } from './playbackFailure'
import type { FilmQueueEntry, FilmListSource, FilmSelection } from '@shared/desktop/filmQueue'
import { DIRECT_ID_BATCH_MAX, PAGE_SIZE_MAX } from '@shared/protocol/limits'
import type { createRecentPlayback } from './recentPlayback'
import type { CatalogBackend } from '../application/catalogBackend'

/** Resolve at the point of use. Never fall back to another version or library. */
export async function filmPlaybackTarget(backend: CatalogBackend, item: FilmQueueEntry): Promise<PlaybackTarget> {
  const { libraryId, videoId, resourceId } = item
  if (libraryId == null) throw new PlaybackFailure('library')
  const video = await backend.queries.getVideo({ scope: { kind: 'library', libraryId }, videoId })
  if (!video) throw new PlaybackFailure('library')
  const resources = video.resources.filter(row => row.video_id === videoId && row.library_id === libraryId)
  const resource = resources.find(row => resourceId == null ? row.is_primary === 1 : row.id === resourceId)
  if (!resource) throw new PlaybackFailure(resourceId == null ? 'resource' : 'pinnedVersion')
  const first = resource.version_key && resource.part_number
    ? resources.find(row => row.version_key === resource.version_key && row.part_number === 1) : resource
  if (!first) throw new PlaybackFailure('firstDisc')
  if (first.is_missing) throw new PlaybackFailure('missing')
  if (!canPlayBuiltinResource(first)) throw new PlaybackFailure('unsupported')
  return { libraryId, videoId, resourceId: first.id }
}

export interface FilmQueueList {
  entries: FilmQueueEntry[]
  source?: FilmListSource
}

export function followsSource(source: FilmListSource): boolean {
  if (source.kind === 'actress' || source.kind === 'recentAdded') return true
  if (source.kind === 'playlist') return !source.resourceKinds?.length
  if (source.scope.kind === 'all' && !source.works) return false
  const structural = new Set(['makerOrganizationId', 'publisherOrganizationId', 'seriesId', 'directorId'])
  return Object.entries(source.query).every(([key, value]) =>
    ['sortBy', 'sortDir', 'limit', 'offset'].includes(key) || (source.works && structural.has(key))
    || value == null || (Array.isArray(value) && value.length === 0)
    || (value === 'all' && ['scrapedStatus', 'pendingScrape', 'year'].includes(key))
    || (key === 'minRating' && value === 0) || (typeof value === 'string' && !value.trim()))
}

type ReadOptions = {
  signal?: AbortSignal
  recent?: ReturnType<typeof createRecentPlayback>
  progress?: (done: number, total: number) => void
}

export async function readFilmIds(backend: CatalogBackend, ids: readonly number[], options: ReadOptions & { withLabels?: boolean }) {
  const generation = backend.generation
  const catalogId = backend.identity.catalogId
  const items: import('@shared/catalogTypes').VideoSelectionPage['items'] = []
  let revision: string | undefined
  for (let i = 0; i < ids.length; i += DIRECT_ID_BATCH_MAX) {
    options.signal?.throwIfAborted()
    const videoIds = ids.slice(i, i + DIRECT_ID_BATCH_MAX)
    const page = await backend.queries.videoSelectionPage({
      source: { kind: 'ids', videoIds, withLabels: options.withLabels }, limit: DIRECT_ID_BATCH_MAX, offset: 0
    }, { signal: options.signal })
    options.signal?.throwIfAborted()
    if (backend.generation !== generation || backend.identity.catalogId !== catalogId) throw new Error('资料库已切换')
    if (!page || (revision && page.readRevision !== revision) || page.total !== page.items.length) throw new Error('列表已变化，请重新选择')
    revision = page.readRevision
    items.push(...page.items)
    options.progress?.(i + videoIds.length, ids.length)
    if (i + videoIds.length < ids.length) await new Promise<void>(resolve => setImmediate(resolve))
  }
  options.signal?.throwIfAborted()
  return items
}

export async function readFilmSelection(backend: CatalogBackend, { source, selection }: FilmSelection,
  options: ReadOptions = {}): Promise<FilmQueueList | null> {
  const selected = selection && new Set(selection)
  options.signal?.throwIfAborted()
  if (source.kind === 'snapshot') {
    const entries = source.entries.filter(item => !selected || selected.has(item.videoId))
    const missing = entries.filter(item => item.libraryId === null).map(item => item.videoId)
    if (!missing.length) return { entries }
    const rows = await readFilmIds(backend, missing, options)
    const preferred = new Map(rows.map(row => [row.videoId, row.libraryId]))
    return { entries: entries.map(item => item.libraryId != null ? item
      : { ...item, libraryId: preferred.get(item.videoId) ?? null }) }
  }
  const entries: FilmQueueEntry[] = []
  const generation = backend.generation
  const catalogId = backend.identity.catalogId
  const check = () => {
    options.signal?.throwIfAborted()
    if (backend.generation !== generation || backend.identity.catalogId !== catalogId) throw new Error('资料库已切换')
  }
  if (source.kind === 'recentAdded') {
    const home = await backend.queries.homeLoad({ seed: 'recent', recentLimit: source.limit, discoveryLimit: 1 }, { signal: options.signal })
    check()
    return { entries: home.recent.filter(item => !selected || selected.has(item.id))
      .map(item => ({ videoId: item.id, libraryId: item.preferredLibraryId })), source: selected ? undefined : source }
  }
  if (source.kind === 'recent') {
    if (!options.recent) throw new Error('最近播放不可用')
    const ids = (await options.recent.snapshot(source.resourceKinds)).filter(id => !selected || selected.has(id))
    check()
    return { entries: await readFilmIds(backend, ids, options) }
  }
  let revision: string | undefined
  let total: number | undefined
  for (let offset = 0;; offset += PAGE_SIZE_MAX) {
    options.signal?.throwIfAborted()
    const page = await backend.queries.videoSelectionPage({ source, limit: PAGE_SIZE_MAX, offset }, { signal: options.signal })
    check()
    if (!page) return null
    if ((offset && (revision !== page.readRevision || total !== page.total))
      || page.items.length !== Math.min(PAGE_SIZE_MAX, page.total - offset)) {
      throw new Error('列表已变化，请重新选择')
    }
    revision = page.readRevision
    total = page.total
    for (const item of page.items) {
      if (!selected || selected.has(item.videoId)) entries.push(item)
    }
    const done = offset + page.items.length
    options.progress?.(done, page.total)
    options.signal?.throwIfAborted()
    if (done >= page.total) break
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  return { entries, source: selected || !followsSource(source) ? undefined : source }
}
