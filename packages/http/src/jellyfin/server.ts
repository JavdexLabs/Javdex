import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import type Database from 'better-sqlite3'
import type { ImageThumbnailSize } from '@shared/imageVariants'
import { MediaLibraryRepoError } from '@library/db/mediaLibraryRepo'
import {
  MediaLibraryRootFileAccessError, MediaLibraryRootFileMissingError, MediaLibraryRootFileUnavailableError
} from '@library/scan/mediaLibraryRootFileGuard'
import type { WebCatalogReader } from '../catalog'
import { LoginLimiter, verifyPassword, WebSessions } from '../auth'
import { isWebError, json, readJson, sendFile, VIDEO_MIMES, WebError } from '../http'
import {
  makeJellyfinId, readJellyfinMovie, readJellyfinSource, type JellyfinCatalogRead,
  type JellyfinMembership, type JellyfinMovie, type JellyfinPage, type JellyfinSort, type JellyfinView
} from './catalogQuery'
import { JellyfinPosterTags, posterRevision } from './posterTag'
import { probeJellyfinMedia } from './probe'
import { jellyfinId, type JellyfinRoute } from './routes'

export interface JellyfinCatalogAccess {
  database(): Database.Database
  namespace(): string
  read: JellyfinCatalogRead
  sessions: WebSessions
  canRead?(): boolean
}
const API_VERSION = '12.4.0'
const ticks = (seconds: number | null | undefined): number | undefined =>
  typeof seconds === 'number' && seconds > 0 && Number.isSafeInteger(Math.round(seconds * 1e7))
    ? Math.round(seconds * 1e7) : undefined
function normalizedDate(value: string | null): string | undefined {
  if (!value) return undefined
  const parsed = Date.parse(value.replace(' ', 'T') + (/^\d{4}-\d\d-\d\d [\d:]+$/.test(value) ? 'Z' : ''))
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
}

function int(value: string | null, fallback: number, maximum: number): number {
  if (value === null) return fallback
  if (!/^\d+$/.test(value) || Number(value) > maximum) throw new WebError(400, '参数超出允许范围')
  return Number(value)
}
function lowerKeys(params: URLSearchParams): URLSearchParams {
  return new URLSearchParams([...params].map(([key, value]) => [key.toLowerCase(), value] as [string, string]))
}
function csv(value: string | null): string[] {
  if (value && value.length > 4096) throw new WebError(400, '参数过长')
  return value?.toLowerCase().split(',').map(part => part.trim()).filter(Boolean) ?? []
}
function checkedId(value: string): string {
  const id = jellyfinId(value)
  if (!id) throw new WebError(400, '标识无效')
  return id
}
const SORTS: Record<string, JellyfinSort> = {
  default: 'name', sortname: 'name', name: 'name', datecreated: 'added',
  datelastcontentadded: 'added', premieredate: 'released',
  communityrating: 'rating', runtime: 'runtime', productionyear: 'year'
}
function pageQuery(params: URLSearchParams) {
  const parentId = params.get('parentid')
  const sorts = csv(params.get('sortby'))
  const orders = csv(params.get('sortorder'))
  const included = csv(params.get('includeitemtypes'))
  const excluded = csv(params.get('excludeitemtypes'))
  const media = csv(params.get('mediatypes'))
  const years = [...new Set(csv(params.getAll('years').join(',')))]
  if (years.some(year => !/^\d{4}$/.test(year) || year === '0000')) throw new WebError(400, '年份参数无效')
  const search = params.get('searchterm')?.trim() ?? ''
  if (search.length > 200 || sorts.length > 6 || orders.length > 6 ||
      sorts.some(value => !Object.hasOwn(SORTS, value)) || orders.some(value => value !== 'ascending' && value !== 'descending')) {
    throw new WebError(400, '搜索或排序参数无效')
  }
  return {
    parentId: parentId ? checkedId(parentId) : undefined,
    limit: int(params.get('limit'), 100, 1000),
    offset: int(params.get('startindex'), 0, 2_147_483_647),
    search,
    years,
    sorts: (sorts.length ? sorts : ['sortname']).map((value, index) => ({
      by: SORTS[value], descending: (orders[index] ?? orders[0]) === 'descending'
    })),
    includeMovies: (!included.length || included.includes('movie')) && !excluded.includes('movie') &&
      (!media.length || media.includes('video')) && params.get('ismovie')?.toLowerCase() !== 'false'
  }
}

function deviceHeader(value: string | undefined): Map<string, string> {
  const data = new Map<string, string>()
  if (!value || !/^MediaBrowser /i.test(value)) return data
  for (const field of value.slice(13).matchAll(/(?:^|,)\s*([a-z][a-z0-9]*)="([^"]*)"\s*(?=,|$)/gi)) {
    const name = field[1].toLowerCase()
    if (data.has(name)) return new Map()
    try { data.set(name, decodeURIComponent(field[2])) } catch { return new Map() }
  }
  return data
}
function imageSize(params: URLSearchParams): ImageThumbnailSize | undefined {
  const sizes = ['width', 'height', 'maxwidth', 'maxheight'].map(key => int(params.get(key), 0, 16384))
  const extent = Math.max(...sizes)
  return extent === 0 ? undefined : extent <= 320 ? 320 : extent <= 640 ? 640 : 1280
}

function mediaFailure(error: unknown): unknown {
  if (error instanceof MediaLibraryRootFileMissingError) return new WebError(404, '原片文件不存在')
  if (error instanceof MediaLibraryRootFileAccessError) return new WebError(404, '原片文件无法读取')
  if (error instanceof MediaLibraryRootFileUnavailableError ||
      (error instanceof MediaLibraryRepoError && error.code === 'ROOT_NOT_FOUND')) {
    return new WebError(404, '原片所在媒体库目录暂不可用')
  }
  return error
}
// Jellyfin exposes camelCase public discovery and PascalCase for the authenticated API.
function viewDto(view: JellyfinView, serverId: string) {
  return { Id: view.id, ServerId: serverId, Name: view.name, Type: 'CollectionFolder',
    CollectionType: 'movies', IsFolder: true }
}
function movieName(movie: JellyfinMovie): string {
  const code = movie.code.trim()
  const title = movie.title.trim()
  const rest = title.slice(code.length)
  if (title.slice(0, code.length).toUpperCase() === code.toUpperCase() && !/^[a-z0-9]/i.test(rest)) {
    return code + rest
  }
  return [code, title].filter(Boolean).join(' ')
}
function movieDto(item: JellyfinMovie, namespace: string, serverId: string, fields: Set<string> | null,
  issuePosterTag: (itemId: string, cover: string) => string) {
  const release = normalizedDate(item.released)
  const itemId = makeJellyfinId(namespace, 'movie', item.libraryId, item.videoId)
  const primary = item.cover ? issuePosterTag(itemId, item.cover) : undefined
  const wants = (name: string): boolean => fields === null || fields.has(name)
  return {
    Id: itemId, ServerId: serverId,
    ParentId: makeJellyfinId(namespace, 'library', item.libraryId),
    Name: movieName(item), Type: 'Movie', MediaType: 'Video', VideoType: 'VideoFile', IsFolder: false, CanDelete: false,
    OriginalTitle: wants('originaltitle') ? item.originalTitle ?? undefined : undefined,
    Overview: wants('overview') ? item.summary ?? undefined : undefined,
    SortName: wants('sortname') ? item.title : undefined,
    DateCreated: wants('datecreated') ? normalizedDate(item.added) : undefined,
    PremiereDate: release, ProductionYear: release ? Number(release.slice(0, 4)) : undefined,
    CommunityRating: item.rating ?? undefined, RunTimeTicks: ticks(item.duration),
    MediaSourceCount: wants('mediasourcecount') ? 1 : undefined,
    ImageTags: primary ? { Primary: primary } : {}
  }
}

export class JellyfinServer {
  private readonly active = new Map<string, Set<ServerResponse>>()
  private readonly posterTags = new JellyfinPosterTags()
  private generation = 0
  private restoreRevocationPending = false
  constructor(private readonly catalog: JellyfinCatalogAccess, private readonly media: WebCatalogReader,
    private readonly username: string,
    private readonly passwordHash: string, private readonly limiter: LoginLimiter) {}

  players() { return this.catalog.sessions.list() }
  revokeAll(reason: 'disable' | 'restore'): void {
    // A restore can already be committed when the device file cannot be updated.
    if (reason === 'restore') {
      this.restoreRevocationPending = true
      this.suspend()
    }
    this.catalog.sessions.clear()
    this.restoreRevocationPending = false
    if (reason === 'disable') this.suspend()
  }
  remove(id: string): void {
    this.catalog.sessions.remove(id)
    this.close(id)
  }
  suspend(): void {
    this.generation++
    for (const id of this.active.keys()) this.close(id)
  }
  private close(id: string): void {
    for (const response of this.active.get(id) ?? []) response.destroy()
    this.active.delete(id)
  }

  async handle(route: JellyfinRoute, request: IncomingMessage, response: ServerResponse,
    url: URL, origin: string, peer: string, ensureActive: () => void): Promise<void> {
    if (this.restoreRevocationPending) throw new WebError(503, '资料库恢复后正在等待撤销播放器授权')
    const namespace = this.catalog.namespace()
    const serverId = makeJellyfinId(namespace, 'server')
    const params = lowerKeys(url.searchParams)
    const credentials = deviceHeader(request.headers.authorization)
    const generation = this.generation
    const stillCurrent = (): void => {
      ensureActive()
      if (generation !== this.generation || namespace !== this.catalog.namespace()) throw new WebError(401, '播放器授权已失效')
    }
    const user = {
      Id: makeJellyfinId(namespace, 'user', this.username), Name: this.username, ServerId: serverId,
      HasPassword: true, HasConfiguredPassword: true,
      Policy: { IsAdministrator: false, IsDisabled: false, EnableMediaPlayback: true, EnableAllFolders: true,
        EnableAudioPlaybackTranscoding: false, EnableVideoPlaybackTranscoding: false, EnablePlaybackRemuxing: false,
        EnableContentDeletion: false, EnableContentDownloading: false }
    }
    if (route.kind === 'system') {
      json(response, 200, { id: serverId, serverName: 'Javdex', productName: 'Jellyfin Server',
        version: API_VERSION, startupWizardCompleted: true, localAddress: origin })
      return
    }
    if (route.kind === 'login') {
      const release = this.limiter.enter(peer)
      if (!release) {
        response.setHeader('Retry-After', '900')
        throw new WebError(429, '尝试过于频繁，请 15 分钟后重试')
      }
      try {
        const body = new Map(Object.entries(await readJson(request)).map(([key, value]) => [key.toLowerCase(), value]))
        const name = body.get('username')
        const password = body.get('pw')
        if (typeof name !== 'string' || name.length > 64 || typeof password !== 'string' || password.length > 128) {
          throw new WebError(400, '请填写账号和密码')
        }
        if (!await verifyPassword(password, this.passwordHash) || name !== this.username) throw new WebError(401, '账号或密码错误')
        stillCurrent()
        if (response.destroyed) return
        const client = credentials.get('client')?.trim().slice(0, 40) || 'Jellyfin'
        const device = credentials.get('device')?.trim().slice(0, 38) || '播放器'
        const access = this.catalog.sessions.create(true, `${device} · ${client}`)
        json(response, 200, { User: user, ServerId: serverId, AccessToken: access,
          SessionInfo: { Id: this.catalog.sessions.idFor(access), UserId: user.Id, UserName: user.Name, ServerId: serverId,
            Client: client, DeviceName: device, DeviceId: credentials.get('deviceid')?.slice(0, 128),
            ApplicationVersion: credentials.get('version')?.slice(0, 48), IsActive: true, PlayableMediaTypes: ['Video'] } })
      } finally {
        release()
      }
      return
    }
    let token = credentials.get('token')
    if (token === undefined && route.kind === 'stream') {
      const streamTokens = params.getAll('x-emby-token')
      if (streamTokens.length > 1 || streamTokens[0] === '') throw new WebError(401, '请先登录播放器')
      token = streamTokens[0]
    }
    const sessions = this.catalog.sessions
    const posterGrant = !token && route.kind === 'image' ? this.posterTags.verify(route.id, params.get('tag')) : null
    const currentSessionId = (): string | undefined => {
      if (posterGrant) {
        return posterGrant.expiresAt > Date.now() &&
          sessions.list().some(device => device.id === posterGrant.sessionId) ? posterGrant.sessionId : undefined
      }
      return token ? sessions.idFor(token) : undefined
    }
    if (token && (!/^[a-zA-Z0-9_-]{43}$/.test(token) || !sessions.check(token))) throw new WebError(401, '请先登录播放器')
    const id = currentSessionId()
    if (!id) throw new WebError(401, '请先登录播放器')
    const queryUserId = params.get('userid')
    if (('userId' in route && route.userId && route.userId !== user.Id) ||
        (queryUserId !== null && checkedId(queryUserId) !== user.Id)) throw new WebError(403, '用户不匹配')
    if (route.kind === 'logout') {
      this.remove(id)
      response.writeHead(204)
      response.end()
      return
    }
    if (route.kind === 'user') {
      json(response, 200, user)
      return
    }
    const authorize = (): void => {
      stillCurrent()
      if (currentSessionId() !== id) throw new WebError(401, '播放器授权已撤销')
      if (this.catalog.canRead?.() === false) throw new WebError(503, '资料库暂不可浏览')
    }
    authorize()
    const controller = new AbortController()
    const pending = this.active.get(id) ?? new Set()
    pending.add(response)
    this.active.set(id, pending)
    const abort = (): void => controller.abort()
    response.once('close', abort)
    try {
      const signal = controller.signal
      if (route.kind === 'playstate') {
        await readJson(request, 64 * 1024)
        authorize()
        // Playback can be tracked by the client while this surface stays read-only.
        response.writeHead(204).end()
        return
      }
      const read = async (query: Parameters<JellyfinCatalogRead>[0]) => {
        const result = await this.catalog.read(query, signal)
        authorize()
        return result
      }
      if (route.kind === 'views') {
        const views = await read({ action: 'views', namespace }) as JellyfinView[]
        json(response, 200, { Items: views.map(view => viewDto(view, serverId)), TotalRecordCount: views.length, StartIndex: 0 })
        return
      }
      if (route.kind === 'resume') {
        // The read-only surface has no server-side playback history.
        const startIndex = int(params.get('startindex'), 0, 2_147_483_647)
        json(response, 200, { Items: [], TotalRecordCount: 0, StartIndex: startIndex })
        return
      }
      const fields = new Set(csv(params.get('fields')))
      const issuePosterTag = (itemId: string, cover: string) => this.posterTags.issue(itemId, cover, id)
      if (route.kind === 'items') {
        const page = pageQuery(params)
        const result = await read({ action: 'page', namespace, page }) as JellyfinPage
        json(response, 200, { Items: result.items.map(item => movieDto(item, namespace, serverId, fields, issuePosterTag)),
          TotalRecordCount: result.total, StartIndex: page.offset })
        return
      }
      if (!('id' in route)) return
      const item = await read({ action: 'lookup', namespace, id: route.id })
      if (!item || typeof item !== 'object') throw new WebError(404, '影片不存在或未开放浏览')
      if ('name' in item) {
        if (route.kind !== 'item') throw new WebError(404, '媒体库没有该资源')
        json(response, 200, viewDto(item, serverId))
        return
      }
      if (!('libraryId' in item)) throw new WebError(404, '影片不存在或未开放浏览')
      const currentMovie = (): JellyfinMovie => {
        authorize()
        const movie = readJellyfinMovie(this.catalog.database(), item)
        if (!movie) throw new WebError(404, '影片不存在或未开放浏览')
        return movie
      }
      const movie = currentMovie()
      if (route.kind === 'image') {
        if (int(params.get('imageindex'), 0, 1) !== 0) throw new WebError(404, '图片不存在')
        if (posterGrant && (!movie.cover || posterRevision(movie.cover) !== posterGrant.revision)) {
          throw new WebError(404, '图片已更新，请重试')
        }
        const image = await this.media.image(item.videoId, 'cover-poster', signal, imageSize(params))
        if (currentMovie().cover !== movie.cover) throw new WebError(404, '图片已更新，请重试')
        response.setHeader('Content-Type', image.mime)
        response.setHeader('Content-Length', image.body.length)
        response.end(request.method === 'HEAD' ? undefined : image.body)
        return
      }

      // The single-item Jellyfin API always returns detail fields, even if clients send list query parameters.
      const detail = route.kind === 'item' ? {
        ...movieDto(movie, namespace, serverId, null, issuePosterTag),
        UserData: { Key: route.id, ItemId: route.id, PlaybackPositionTicks: 0, PlayCount: 0,
          IsFavorite: false, Played: false }
      } : undefined
      const hasBody = Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding'] !== undefined
      const body = route.kind === 'playback' && request.method === 'POST' && hasBody
        ? new Map(Object.entries(await readJson(request, 64 * 1024)).map(([key, value]) => [key.toLowerCase(), value]))
        : new Map<string, unknown>()
      try {
        const requestedSource = detail ? undefined : params.get('mediasourceid') ?? body.get('mediasourceid')
        const source = this.mediaSource(namespace, item, requestedSource, currentMovie)
        const recheckSource = (): void => {
          const activeSource = this.mediaSource(namespace, item, source.id, currentMovie)
          if (activeSource.file !== source.file || activeSource.stat.dev !== source.stat.dev ||
              activeSource.stat.ino !== source.stat.ino || activeSource.stat.mtimeMs !== source.stat.mtimeMs ||
              activeSource.stat.size !== source.stat.size) throw new WebError(404, '资源已变化或不可用')
        }
        if (route.kind === 'stream') {
          if (params.has('static') && params.get('static')?.toLowerCase() !== 'true') throw new WebError(400, '仅支持原片播放')
          const extension = route.extension ?? params.get('container')?.toLowerCase()
          if (extension && extension !== source.extension) throw new WebError(404, '播放格式与原片不匹配')
          await sendFile(request, response, source.file, source.mime, source.stat, recheckSource)
          return
        }
        // A detail request can describe the source immediately. Only playback info needs to read container metadata.
        const probed = detail ? undefined : await probeJellyfinMedia(source.file, source.stat, signal)
        if (!detail) recheckSource()
        const mediaSource = {
          Id: source.id, Name: movieName(movie), Type: 'Default', Protocol: 'File', VideoType: 'VideoFile',
          Container: source.extension, Size: source.stat.size, IsRemote: false,
          Path: `/Videos/${route.id}/stream.${source.extension}?Static=true&MediaSourceId=${source.id}`,
          RunTimeTicks: ticks(probed?.duration ?? source.duration), MediaStreams: probed?.streams ?? [],
          SupportsProbing: true, SupportsDirectPlay: true, SupportsDirectStream: false, SupportsTranscoding: false
        }
        if (detail) {
          json(response, 200, { ...detail, MediaSources: [mediaSource], MediaStreams: mediaSource.MediaStreams,
            Container: mediaSource.Container, Path: mediaSource.Path, RunTimeTicks: mediaSource.RunTimeTicks ?? detail.RunTimeTicks })
        } else {
          json(response, 200, { PlaySessionId: randomUUID().replaceAll('-', ''), MediaSources: [mediaSource] })
        }
      } catch (error) {
        const failure = mediaFailure(error)
        if (!detail || !isWebError(failure) || (failure.status !== 404 && failure.status !== 415)) throw failure
        currentMovie()
        json(response, 200, { ...detail, MediaSourceCount: 0, MediaSources: [], MediaStreams: [] })
      }
    } finally {
      response.off('close', abort)
      pending.delete(response)
      if (!pending.size && this.active.get(id) === pending) this.active.delete(id)
    }
  }

  private mediaSource(namespace: string, membership: JellyfinMembership, requested: unknown, current: () => JellyfinMovie) {
    current()
    const resource = readJellyfinSource(this.catalog.database(), membership)
    if (!resource) throw new WebError(404, '原片资源暂不可用')
    const id = makeJellyfinId(namespace, 'source', membership.libraryId, membership.videoId, resource.id)
    if (requested !== null && requested !== undefined && (typeof requested !== 'string' || checkedId(requested) !== id)) {
      throw new WebError(404, '播放资源不属于此影片')
    }
    const result = this.media.media(membership.videoId, resource.id, true)
    if ('redirect' in result) throw new WebError(404, '原片资源暂不可用')
    const extension = path.extname(result.file).slice(1).toLowerCase()
    if (!/^[a-z0-9]{2,8}$/.test(extension)) throw new WebError(415, '原片格式不可识别')
    return { ...result, id, extension, duration: resource.duration, mime: VIDEO_MIMES[`.${extension}`] ?? 'application/octet-stream' }
  }
}
