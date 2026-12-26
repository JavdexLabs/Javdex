import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { parseCode } from '@library/scan/codeParser'
import { discMarker } from '@library/scan/playbackClassification'
import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { subtitleProviders, type OnlineCandidate, type OnlineSaveAction, type OnlineSaveResult, type OnlineSubtitleContext,
  type OnlineSubtitlePlayback, type SubtitleProvider, type SubtitleVariant } from '@shared/desktop/onlineSubtitles'
import type { PlaybackTarget } from '@shared/desktop/playback'
import type { CatalogBackend } from '../../application/catalogBackend'
import type { DesktopSettingsStore } from '../../application/desktopPorts'
import { playbackCatalogKey, type PlaybackSource } from '../playbackSource'
import type { createSubtitleStorage } from '../aiSubtitles/subtitleStorage'
import { validateSubtitle } from './content'
import type { createSubtitleProviders, FileOffer } from './providers'
import { destination, saveBesideMedia, subtitleName, type Destination } from './saving'

interface Dependencies {
  backend: CatalogBackend
  settings: DesktopSettingsStore
  storage: ReturnType<typeof createSubtitleStorage>
  providers: ReturnType<typeof createSubtitleProviders>
  resolve(target: PlaybackTarget): Promise<PlaybackSource>
  validate(source: PlaybackSource): Promise<void>
  exportFile(name: string, bytes: Buffer, validate: () => Promise<void>): Promise<boolean>
  refresh(source: PlaybackSource): Promise<void>
  playback(source: PlaybackSource, media?: string): OnlineSubtitlePlayback | null
  use(selection: { source: PlaybackSource; name: string; session: string; media?: string; validate(): Promise<void> }): Promise<void>
}

interface Offer {
  file: FileOffer
  provider: SubtitleProvider
  busy?: boolean
  pending?: { bytes?: Buffer; digest: string; name: string; status: 'conflict' | 'uncertain' | 'unavailable' }
  saved?: string
}
interface Search {
  controller: AbortController
  details: Map<string, string>
  files: Map<string, Offer>
  expires: number
}
interface Scope {
  source: PlaybackSource
  target: Destination
  context: OnlineSubtitleContext
  searches: Map<SubtitleProvider, Search>
}
const expired = () => new Error('搜索结果已失效，请重新搜索')
const changed = () => new Error('影片资源或资料库已变化，请重新打开字幕管理')

export function candidateMatch(name: string, code: string) {
  const normalized = name.normalize('NFKC').replace(/[()[\]【】]/g, ' ')
  const marker = discMarker(normalized)
  const disc = marker ? Number(marker[1]) : null
  const clean = (s: string) => s.toUpperCase().replace(/[\s._-]+/g, '')
  if (!code) return { disc, codeMatch: null }
  const title = marker ? normalized.replace(marker[0], ' ') : normalized
  const parsed = parseCode(title)
  const expected = clean(parseCode(code) ?? code)
  const match = parsed ? expected === clean(parsed) : title.split(/[^a-z\d]+/i).some(part => clean(part) === expected)
  return { disc, codeMatch: match ? true : parsed ? false : null }
}

export function createOnlineSubtitles(deps: Dependencies) {
  const scopes = new Map<string, Scope>()
  const downloads = new Set<AbortController>()
  let generation = 0
  function close(id: string) {
    const scope = scopes.get(id)
    scopes.delete(id)
    scope?.searches.forEach(search => search.controller.abort())
  }
  function ensure(source: PlaybackSource) {
    if (source.identityKey !== playbackCatalogKey(deps.backend)) throw changed()
  }
  function lookup(id: string) {
    const scope = scopes.get(id)
    if (!scope) throw expired()
    ensure(scope.source)
    return scope
  }
  // Export and playback do not go through sidecar publication, so check their
  // original physical anchor as well as the catalog locator.
  async function validateTarget({ source, target }: Scope) {
    ensure(source)
    await deps.validate(source)
    if (target.mode === 'remote' || source.mode === 'strm') {
      const current = await destination(deps.storage, source, target.mode === 'remote')
      if (current.revision !== target.revision ||
        (target.mode === 'local' && (current.mode !== 'local' || current.file !== target.file))) throw changed()
    }
    ensure(source)
  }
  async function enabled(provider: SubtitleProvider) {
    if ((await deps.settings.read()).onlineSubtitleSources?.[provider] === false) throw new Error('此字幕来源已停用')
  }
  function register(search: Search, provider: SubtitleProvider, file: FileOffer): SubtitleVariant {
    const id = randomUUID()
    search.files.set(id, { file, provider })
    return { id, languages: file.languages, label: file.label, format: file.format }
  }
  function offer(scope: Scope, id: string) {
    for (const search of scope.searches.values()) {
      const item = search.files.get(id)
      if (item && search.expires > Date.now()) return item
    }
    throw expired()
  }
  return {
    close,
    dispose() {
      generation++
      for (const id of scopes.keys()) close(id)
      for (const controller of downloads) controller.abort()
    },
    async open(target: PlaybackTarget) {
      const epoch = generation
      const source = await deps.resolve(target)
      const { libraryId, resourceId, videoId } = target
      const [detail, library, prefs, anchor] = await Promise.all([
        deps.backend.queries.getVideo({ scope: { kind: 'library', libraryId }, videoId }),
        deps.backend.libraries.get({ libraryId }), deps.settings.read(),
        destination(deps.storage, source, deps.backend.mode === 'remote')
      ])
      const groups = groupPlayback(detail?.resources ?? [])
      const index = groups.findIndex(group => group.some(row => row.id === resourceId))
      const resource = groups[index]?.find(row => row.id === resourceId)
      const name = anchor.mode === 'local' ? path.basename(anchor.file) : source.mediaName
      if (!library || !detail || detail.activeLibraryId !== libraryId || !resource || !name || epoch !== generation) throw changed()
      ensure(source)
      const context: OnlineSubtitleContext = { id: randomUUID(), name, version: playbackTitle(groups[index], index),
        disc: resource.part_number ?? null, duration: resource.duration_seconds,
        code: library.productionType === 'personal' || detail.personal ? '' : detail.code.trim().slice(0, 160),
        providers: subtitleProviders.filter(key => prefs.onlineSubtitleSources?.[key] !== false) }
      if (scopes.size >= 4) close(scopes.keys().next().value!)
      scopes.set(context.id, { source, context, target: anchor, searches: new Map() })
      return context
    },
    async search(id: string, provider: SubtitleProvider, keyword: string): Promise<OnlineCandidate[]> {
      const scope = lookup(id)
      scope.searches.get(provider)?.controller.abort()
      const search: Search = { controller: new AbortController(), files: new Map(), details: new Map(), expires: Date.now() + 30 * 60_000 }
      scope.searches.set(provider, search)
      const { signal } = search.controller
      await enabled(provider)
      signal.throwIfAborted()
      const hits = await deps.providers.search(provider, keyword, signal)
      signal.throwIfAborted()
      ensure(scope.source)
      return hits.map(hit => {
        const key = randomUUID()
        if (hit.detail) search.details.set(key, hit.detail)
        return { id: key, provider, name: hit.name, duration: hit.duration, ...candidateMatch(hit.name, scope.context.code),
          variants: hit.file ? [register(search, provider, hit.file)] : null }
      })
    },
    async languages(id: string, key: string) {
      const scope = lookup(id)
      const search = scope.searches.get('subtitlecat')
      const detail = search?.details.get(key)
      if (!detail || !search || search.expires < Date.now()) throw expired()
      await enabled('subtitlecat')
      const { signal } = search.controller
      signal.throwIfAborted()
      const files = await deps.providers.languages(detail, signal)
      signal.throwIfAborted()
      ensure(scope.source)
      search.details.delete(key)
      return files.map(file => register(search, 'subtitlecat', file))
    },
    async save(id: string, key: string, action: OnlineSaveAction): Promise<OnlineSaveResult> {
      const scope = lookup(id)
      const { source, context, target } = scope
      const item = offer(scope, key)
      if (item.busy || downloads.size >= 4) throw new Error('正在下载字幕，请稍后重试')
      const controller = new AbortController()
      const { signal } = controller
      item.busy = true
      downloads.add(controller)
      const validate = async () => {
        signal.throwIfAborted()
        await deps.validate(source)
        signal.throwIfAborted()
        ensure(source)
      }
      try {
        const pending = item.pending
        if (action === 'save-as' && pending?.status !== 'unavailable'
          || action === 'keep-both' && pending?.status !== 'conflict'
          || action === 'verify' && pending?.status !== 'uncertain') throw expired()
        const { provider, file } = item
        if (!pending?.bytes) await enabled(provider)
        signal.throwIfAborted()
        const bytes = pending?.bytes ?? await deps.providers.download(provider, file, signal)
        const name = action === 'keep-both' ? subtitleName(context.name, file, bytes) : pending?.name ?? subtitleName(context.name, file)
        validateSubtitle(bytes, file.format, name)
        const digest = createHash('sha256').update(bytes).digest('hex')
        if (pending && pending.digest !== digest) throw new Error('来源文件已变化，请重新搜索')
        if (action === 'save-as') {
          const check = async () => {
            signal.throwIfAborted()
            await validateTarget(scope)
            signal.throwIfAborted()
          }
          await check()
          const saved = await deps.exportFile(name, bytes, check)
          if (saved) item.pending = undefined
          return { status: saved ? 'exported' : 'cancelled' }
        }
        const result = await saveBesideMedia(deps.storage, source, target, name, bytes, validate)
        if (result.status === 'saved') {
          item.saved = result.name
          item.pending = undefined
          await deps.refresh(source).catch(() => {})
        } else if (result.status === 'conflict' || result.status === 'uncertain' || result.status === 'unavailable') {
          if (result.status === 'conflict' && name !== subtitleName(context.name, file)) throw new Error('同名副本已存在且内容不同，未写入文件')
          // Keep retries byte-identical without retaining every failed 4 MiB response.
          const waiting = [...scope.searches.values()].flatMap(search => [...search.files.values()])
            .filter(other => other !== item && other.pending?.bytes && !other.busy)
          if (waiting.length >= 4) waiting[0].pending!.bytes = undefined
          item.pending = { bytes, digest, name, status: result.status }
        }
        return result
      } finally {
        item.busy = false
        downloads.delete(controller)
      }
    },
    playback(id: string) {
      const { source, target } = lookup(id)
      return deps.playback(source, target.mode === 'local' ? target.file : undefined)
    },
    async use(id: string, key: string, session: string) {
      const scope = lookup(id)
      const name = offer(scope, key).saved
      if (!name) throw expired()
      await deps.use({ source: scope.source, name, session, media: scope.target.mode === 'local' ? scope.target.file : undefined,
        validate: async () => {
          await validateTarget(scope)
          if (lookup(id) !== scope) throw expired()
        }
      })
    }
  }
}
