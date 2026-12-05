import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import type Database from 'better-sqlite3'
import type { ImageThumbnailSize } from '@shared/imageVariants'
import { MediaLibraryRepoError } from '@library/db/mediaLibraryRepo'
import { getVideoResourceInLibrary } from '@library/db/videoRepo'
import { inspectManagedSubtitleAnchor } from '@library/scan/subtitleAnchor'
import { assertUniqueSubtitleStem } from '@library/sidecarSubtitles'
import {
  MediaLibraryRootFileAccessError, MediaLibraryRootFileMissingError, MediaLibraryRootFileUnavailableError
} from '@library/scan/mediaLibraryRootFileGuard'
import type { WebCatalogReader } from '../catalog'
import { LoginLimiter, verifyPassword, WebSessions } from '../auth'
import { isWebError, json, readJson, sendFile, VIDEO_MIMES, WebError } from '../http'
import {
  makeJellyfinId, readJellyfinImages, readJellyfinMetadata, readJellyfinMovie, readJellyfinSource, jellyfinSourceExtension,
  type JellyfinCatalogRead, type JellyfinFacets, type JellyfinImage, type JellyfinNamesPage, type JellyfinPageQuery,
  type JellyfinMembership, type JellyfinMovie, type JellyfinName, type JellyfinNamedItem, type JellyfinPage, type JellyfinPersonAvatar,
  type JellyfinSort, type JellyfinView
} from './catalogQuery'
import { JellyfinAssetTags, assetRevision } from './assetTag'
import { probeJellyfinMedia } from './probe'
import { jellyfinId, type JellyfinImageType, type JellyfinRoute } from './routes'
import { readJellyfinSubtitles, subtitleAssetId, subtitleDto, subtitleMime } from './subtitles'

export interface JellyfinCatalogAccess {
  database(): Database.Database
  namespace(): string
  read: JellyfinCatalogRead
  sessions: WebSessions
  canRead?(): boolean
}
const API_VERSION = '12.4.0'
const METADATA_FIELDS = ['tags', 'studios', 'people']
const IMAGE_NAMES: Record<JellyfinImageType, string> = { primary: 'Primary', backdrop: 'Backdrop', screenshot: 'Screenshot' }
const JSON_DICTIONARIES = new Set(['ImageTags', 'ProviderIds', 'CustomPrefs'])
const DEVICE_METADATA_HEADER = /^MediaBrowser (?:\s*(?:Client|Device|DeviceId|Version)="[^"]*"\s*,)*\s*(?:Client|Device|DeviceId|Version)="[^"]*"\s*$/i
const LEGACY_PLAYER_AUTH_HEADER = /^x-(?:emby|jellyfin|mediabrowser)-(?:authorization|token)$/
const LEGACY_PLAYER_AUTH_QUERY = ['x-emby-token', 'x-jellyfin-token', 'x-mediabrowser-token', 'access_token', 'token', 'tag']

function camelCaseDto(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelCaseDto)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [
    key[0].toLowerCase() + key.slice(1), JSON_DICTIONARIES.has(key) ? field : camelCaseDto(field)
  ]))
}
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
function csv(value: string | null, lowerCase = true): string[] {
  if (value && value.length > 4096) throw new WebError(400, '参数过长')
  return (lowerCase ? value?.toLowerCase() : value)?.split(',').map(part => part.trim()).filter(Boolean) ?? []
}
function queryList(params: URLSearchParams, key: string, lowerCase = true): string[] {
  return csv(params.getAll(key).join(','), lowerCase)
}
function queryText(params: URLSearchParams, key: string): string | undefined {
  const value = params.get(key)?.trim()
  if (value && value.length > 200) throw new WebError(400, '参数过长')
  return value || undefined
}
function queryDate(params: URLSearchParams, key: string): string | undefined {
  const value = queryText(params, key)
  if (!value) return undefined
  const date = /^\d{4}-\d{2}-\d{2}(?:T|$)/i.test(value) ? normalizedDate(value)?.slice(0, 10) : undefined
  if (!date || (value.length === 10 && value !== date)) throw new WebError(400, '日期参数无效')
  return date
}
function queryBoolean(params: URLSearchParams, key: string): boolean | undefined {
  const value = params.get(key)?.trim().toLowerCase()
  if (!value) return undefined
  if (value !== 'true' && value !== 'false') throw new WebError(400, '参数无效')
  return value === 'true'
}
function minimumRating(params: URLSearchParams, key: string): number | undefined {
  const value = params.get(key)?.trim()
  if (!value) return undefined
  const rating = Number(value)
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(rating)) {
    throw new WebError(400, '评分参数无效')
  }
  return rating
}
function checkedId(value: string): string {
  const id = jellyfinId(value)
  if (!id) throw new WebError(400, '标识无效')
  return id
}
const SORTS: Record<string, JellyfinSort | null> = {
  default: 'name', sortname: 'name', name: 'name', datecreated: 'added',
  datelastcontentadded: 'added', premieredate: 'released',
  communityrating: 'rating', runtime: 'runtime', productionyear: 'year', random: 'random', studio: 'studio',
  // These Jellyfin 12.4 keys have no distinct ordering in the read-only movie catalog.
  airedepisodeorder: null, album: null, albumartist: null, artist: null,
  officialrating: null, dateplayed: null, startdate: null, playcount: null, criticrating: null,
  isfolder: null, isunplayed: null, isplayed: null, seriessortname: null, videobitrate: null,
  airtime: null, isfavoriteorliked: null, seriesdateplayed: null,
  parentindexnumber: null, indexnumber: null
}
const FILTER_MATCHES_READ_ONLY_MOVIES: Record<string, boolean> = {
  isfolder: false, isnotfolder: true, isunplayed: true, isplayed: false, isfavorite: false,
  isresumable: false, likes: false, dislikes: false, isfavoriteorlikes: false
}
function pageQuery(params: URLSearchParams, latest: boolean, fields: Set<string>, sessionId: string): JellyfinPageQuery {
  const parentId = params.get('parentid')
  const sorts = latest ? ['datecreated'] : queryList(params, 'sortby')
  const orders = latest ? ['descending'] : queryList(params, 'sortorder')
  const included = queryList(params, 'includeitemtypes')
  const excluded = queryList(params, 'excludeitemtypes')
  const media = queryList(params, 'mediatypes')
  const years = [...new Set(queryList(params, 'years'))]
  const filters = queryList(params, 'filters')
  const minCriticRating = minimumRating(params, 'mincriticrating')
  if (years.some(year => !/^\d{4}$/.test(year) || year === '0000')) throw new WebError(400, '年份参数无效')
  if (filters.some(filter => !Object.hasOwn(FILTER_MATCHES_READ_ONLY_MOVIES, filter))) throw new WebError(400, '筛选参数无效')
  const search = queryText(params, 'searchterm') ?? ''
  if (sorts.length > 6 || orders.length > 6 ||
      sorts.some(value => !Object.hasOwn(SORTS, value)) || orders.some(value => value !== 'ascending' && value !== 'descending')) {
    throw new WebError(400, '搜索或排序参数无效')
  }
  // Keys with equal values across the catalog leave the remaining order unchanged.
  const supportedSorts = (sorts.length ? sorts : ['sortname']).flatMap((value, index) => {
    const by = SORTS[value]
    return by ? [{ by, descending: (orders[index] ?? orders[0]) === 'descending' }] : []
  })
  return {
    parentId: parentId ? checkedId(parentId) : undefined,
    limit: int(params.get('limit'), latest ? 20 : 100, 1000),
    offset: int(params.get('startindex'), 0, 2_147_483_647),
    search,
    years,
    ids: queryList(params, 'ids').map(checkedId),
    excludeIds: queryList(params, 'excludeitemids').map(checkedId),
    minCommunityRating: minimumRating(params, 'mincommunityrating'),
    tags: queryList(params, 'tags', false),
    studios: queryList(params, 'studios', false),
    studioIds: queryList(params, 'studioids').map(checkedId),
    person: queryText(params, 'person'),
    personIds: queryList(params, 'personids').map(checkedId),
    personTypes: queryList(params, 'persontypes'),
    imageTypes: queryList(params, 'imagetypes'),
    minPremiereDate: queryDate(params, 'minpremieredate'),
    maxPremiereDate: queryDate(params, 'maxpremieredate'),
    hasOverview: queryBoolean(params, 'hasoverview'),
    nameStartsWith: queryText(params, 'namestartswith'),
    nameStartsWithOrGreater: queryText(params, 'namestartswithorgreater'),
    nameLessThan: queryText(params, 'namelessthan'),
    includeSources: fields.has('path') || fields.has('mediasources'),
    includeTotal: !latest && queryBoolean(params, 'enabletotalrecordcount') !== false,
    includeArtwork: queryBoolean(params, 'enableimages') !== false,
    metadata: METADATA_FIELDS.filter(field => fields.has(field)),
    sorts: supportedSorts.length ? supportedSorts : [{ by: 'name', descending: false }],
    randomSeed: Number.parseInt(sessionId.slice(0, 8), 16),
    includeMovies: (!included.length || included.includes('movie')) && !excluded.includes('movie') &&
      (!media.length || media.includes('video')) && params.get('ismovie')?.toLowerCase() !== 'false' &&
      !['isseries', 'isairing', 'isnews', 'iskids', 'issports'].some(key => params.get(key)?.toLowerCase() === 'true') &&
      params.get('isplayed')?.toLowerCase() !== 'true' && params.get('isfavorite')?.toLowerCase() !== 'true' &&
      minCriticRating === undefined && filters.every(filter => FILTER_MATCHES_READ_ONLY_MOVIES[filter]) &&
      !queryList(params, 'genres').length && !queryList(params, 'genreids').length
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
function originalStreamPath(itemId: string, sourceId: string, extension: string): string {
  return `/Videos/${itemId}/stream.${extension}?Static=true&MediaSourceId=${sourceId}`
}
function itemUserData(itemId: string) {
  return { Key: itemId, ItemId: itemId, PlayedPercentage: 0, PlaybackPositionTicks: 0, PlayCount: 0, IsFavorite: false, Played: false }
}
function imageTagId(itemId: string, type: JellyfinImageType, index: number): string {
  return type === 'primary' && index === 0 ? itemId : `${itemId}:${type}:${index}`
}
function imageRevisionAsset(image: JellyfinImage): string {
  return image.type === 'primary' ? image.asset : JSON.stringify([image.key, image.asset])
}
function imagePath(itemId: string, image: JellyfinImage): string {
  return `/Items/${itemId}/Images/${IMAGE_NAMES[image.type]}/${image.index}`
}
function artworkOptions(params: URLSearchParams) {
  return { enabled: queryBoolean(params, 'enableimages') !== false,
    types: new Set(queryList(params, 'enableimagetypes')), limit: int(params.get('imagetypelimit'), 100, 10_000) }
}
function artworkDto(item: JellyfinMovie, issueTag: (image: JellyfinImage) => string, options: ReturnType<typeof artworkOptions>) {
  if (!options.enabled) return {}
  const images = (item.images ?? []).filter(image => image.index < options.limit && (!options.types.size || options.types.has(image.type)))
  const primary = images.find(image => image.type === 'primary')
  return {
    ImageTags: primary ? { Primary: issueTag(primary) } : {},
    BackdropImageTags: images.filter(image => image.type === 'backdrop').map(issueTag),
    ScreenshotImageTags: images.filter(image => image.type === 'screenshot').map(issueTag)
  }
}
function personPrimaryTag(person: JellyfinName, issueTag: (itemId: string, image: JellyfinImage) => string, options: ReturnType<typeof artworkOptions>) {
  if (person.avatar && options.enabled && options.limit > 0 && (!options.types.size || options.types.has('primary'))) {
    return issueTag(person.id, { type: 'primary', index: 0, key: 'actor-avatar', asset: person.avatar })
  }
  return undefined
}
function movieDto(item: JellyfinMovie, namespace: string, serverId: string, fields: Set<string> | null,
  issueImageTag: (itemId: string, image: JellyfinImage) => string, images: ReturnType<typeof artworkOptions>, includeUserData = true) {
  const release = normalizedDate(item.released)
  const itemId = makeJellyfinId(namespace, 'movie', item.libraryId, item.videoId)
  const name = movieName(item)
  const wants = (name: string): boolean => fields === null || fields.has(name)
  const source = item.source
  const sourceId = source ? makeJellyfinId(namespace, 'source', item.libraryId, item.videoId, source.id) : undefined
  const streamPath = source && sourceId ? originalStreamPath(itemId, sourceId, source.extension) : undefined
  return {
    Id: itemId, ServerId: serverId,
    ParentId: makeJellyfinId(namespace, 'library', item.libraryId),
    Name: name, Type: 'Movie', MediaType: 'Video', VideoType: 'VideoFile',
    LocationType: 'FileSystem', IsFolder: false, CanDelete: false,
    Etag: wants('etag') ? makeJellyfinId(namespace, 'item-revision', JSON.stringify(item)) : undefined,
    OriginalTitle: wants('originaltitle') ? item.originalTitle ?? undefined : undefined,
    Overview: wants('overview') ? item.summary ?? undefined : undefined,
    SortName: wants('sortname') ? item.title : undefined,
    DateCreated: wants('datecreated') ? normalizedDate(item.added) : undefined,
    Genres: wants('genres') ? [] : undefined,
    Tags: item.tags,
    Studios: item.studios?.map(({ id, name }) => ({ Id: id, Name: name })),
    People: item.people?.map(person => ({ Id: person.id, Name: person.name, Type: person.type,
      PrimaryImageTag: personPrimaryTag(person, issueImageTag, images) })),
    ProviderIds: wants('providerids') ? {} : undefined,
    PremiereDate: release, ProductionYear: release ? Number(release.slice(0, 4)) : undefined,
    CommunityRating: item.rating ?? undefined, RunTimeTicks: ticks(item.duration),
    UserData: includeUserData ? itemUserData(itemId) : undefined,
    Path: wants('path') ? streamPath : undefined,
    Container: source?.extension,
    MediaSources: wants('mediasources') && source && sourceId && streamPath ? [{
      Id: sourceId, Path: streamPath, Protocol: source.strm ? 'Http' : 'File', Type: 'Default', Container: source.extension,
      Name: name, Size: source.size ?? undefined, RunTimeTicks: ticks(source.duration ?? item.duration),
      VideoType: 'VideoFile', IsRemote: Boolean(source.strm), MediaStreams: [], SupportsProbing: !source.strm,
      SupportsDirectPlay: true, SupportsDirectStream: false, SupportsTranscoding: false
    }] : undefined,
    MediaSourceCount: wants('mediasourcecount') ? 1 : undefined,
    ...artworkDto(item, image => issueImageTag(itemId, image), images)
  }
}

export class JellyfinServer {
  private readonly active = new Map<string, Set<ServerResponse>>()
  private readonly assetTags = new JellyfinAssetTags()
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
    const camelCase = request.headers.accept?.split(',').some(media =>
      /^\s*application\/json\b/i.test(media) && /;\s*profile\s*=\s*(?:"camelcase"|camelcase)\s*(?:;|$)/i.test(media))
    const reply = (body: unknown): void => {
      response.setHeader('Vary', 'Accept')
      json(response, 200, camelCase ? camelCaseDto(body) : body)
    }
    const authorization = request.headers.authorization
    const credentials = deviceHeader(authorization)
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
    const publicSystem = { LocalAddress: origin, ServerName: 'Javdex', Version: API_VERSION,
      ProductName: 'Jellyfin Server', OperatingSystem: '', Id: serverId, StartupWizardCompleted: true }
    if (route.kind === 'system' || route.kind === 'ping' || route.kind === 'publicUsers') {
      reply(route.kind === 'ping' ? publicSystem.ProductName : route.kind === 'publicUsers' ? [] : publicSystem)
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
        const reportedId = credentials.get('deviceid')?.trim()
        const deviceId = reportedId && reportedId.length <= 128 ? reportedId : undefined
        const { token: access, replaced } = this.catalog.sessions.createPlayer(`${device} · ${client}`, client, deviceId)
        for (const sessionId of replaced) this.close(sessionId)
        reply({ User: user, ServerId: serverId, AccessToken: access,
          SessionInfo: { Id: this.catalog.sessions.idFor(access), UserId: user.Id, UserName: user.Name, ServerId: serverId,
            Client: client, DeviceName: device, DeviceId: deviceId,
            ApplicationVersion: credentials.get('version')?.slice(0, 48), IsActive: true, PlayableMediaTypes: ['Video'] } })
      } finally {
        release()
      }
      return
    }
    let token = credentials.get('token')
    if (token === undefined && (route.kind === 'stream' || route.kind === 'file')) {
      const streamTokens = params.getAll('x-emby-token')
      if (streamTokens.length > 1 || streamTokens[0] === '') throw new WebError(401, '请先登录播放器')
      token = streamTokens[0]
    }
    let subtitleGrant: ReturnType<JellyfinAssetTags['verify']> = null
    if (route.kind === 'subtitle') {
      if (token === '' || (authorization !== undefined && token === undefined && !DEVICE_METADATA_HEADER.test(authorization))) {
        throw new WebError(401, '请先登录播放器')
      }
      const subtitleKeys = [...params.getAll('apikey'), ...params.getAll('api_key')]
      if (subtitleKeys.length > 1 || subtitleKeys[0] === '') throw new WebError(401, '请先登录播放器')
      const key = subtitleKeys[0]
      subtitleGrant = this.assetTags.verify(subtitleAssetId(route.id, route.sourceId, route.index, route.format), key ?? null)
      // Jellyfin clients may also supply their session token directly for this subtitle download.
      if (key !== undefined && !subtitleGrant) {
        if (token !== undefined && token !== key) throw new WebError(401, '请先登录播放器')
        token = key
      }
    }
    const sessions = this.catalog.sessions
    const imageIndex = route.kind === 'image' ? route.index ?? int(params.get('imageindex'), 0, 9999) : 0
    const imageGrant = !token && route.kind === 'image'
      ? this.assetTags.verify(imageTagId(route.id, route.imageType, imageIndex), params.get('tag')) : null
    const assetGrant = imageGrant ?? subtitleGrant
    const currentSessionId = (): string | undefined => {
      const sessionId = token ? sessions.idFor(token) : undefined
      if (assetGrant) {
        return (!token || sessionId === assetGrant.sessionId) && assetGrant.expiresAt > Date.now() &&
          sessions.list().some(device => device.id === assetGrant.sessionId) ? assetGrant.sessionId : undefined
      }
      return sessionId
    }
    if (token && (!/^[a-zA-Z0-9_-]{43}$/.test(token) || !sessions.check(token))) throw new WebError(401, '请先登录播放器')
    const anonymousSubtitle = route.kind === 'subtitle' && token === undefined && !subtitleGrant &&
      !Object.keys(request.headers).some(name => LEGACY_PLAYER_AUTH_HEADER.test(name)) &&
      !LEGACY_PLAYER_AUTH_QUERY.some(key => params.has(key))
    // Credential-free subtitle responses use their own bucket and still close when the service suspends.
    const id = currentSessionId() ?? ''
    if (!id && !anonymousSubtitle) throw new WebError(401, '请先登录播放器')
    const queryUserId = params.get('userid')
    if (('userId' in route && route.userId && route.userId !== user.Id) ||
        (queryUserId !== null && checkedId(queryUserId) !== user.Id)) throw new WebError(403, '用户不匹配')
    if (route.kind === 'systemInfo') {
      reply({ ...publicSystem, HasPendingRestart: false, IsShuttingDown: false, SupportsLibraryMonitor: false,
        CanSelfRestart: false, CanLaunchWebBrowser: false, HasUpdateAvailable: false,
        CompletedInstallations: [], CastReceiverApplications: [] })
      return
    }
    if (route.kind === 'virtualFolders') {
      response.writeHead(403).end()
      return
    }
    if (route.kind === 'displayPreferences') {
      const client = params.get('client')
      if (!client?.trim()) throw new WebError(400, '缺少客户端类型')
      // Jellyfin derives this fixed display preferences ID from the literal "usersettings".
      reply({
        Id: '3ce5b65d-e116-d731-65d1-efc4a30ec35c', Client: client,
        SortBy: 'SortName', SortOrder: 'Ascending', ScrollDirection: 'Horizontal',
        RememberIndexing: false, RememberSorting: false, ShowBackdrop: true, ShowSidebar: false,
        PrimaryImageHeight: 250, PrimaryImageWidth: 250,
        CustomPrefs: { chromecastVersion: 'stable', skipForwardLength: '30000', skipBackLength: '10000',
          enableNextVideoInfoOverlay: 'False', tvhome: null, dashboardTheme: null }
      })
      return
    }
    if (route.kind === 'logout') {
      this.remove(id)
      response.writeHead(204)
      response.end()
      return
    }
    if (route.kind === 'user') {
      reply(user)
      return
    }
    const authorize = (): void => {
      stillCurrent()
      if (id && currentSessionId() !== id) throw new WebError(401, '播放器授权已撤销')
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
      const sendImage = (image: { body: Buffer; mime: string }): void => {
        response.setHeader('Content-Type', image.mime)
        response.setHeader('Content-Length', image.body.length)
        response.end(request.method === 'HEAD' ? undefined : image.body)
      }
      const servePersonAvatar = async (person: { id: string } | { name: string }): Promise<void> => {
        const query = { action: 'personAvatar' as const, namespace, person }
        const avatar = await read(query) as JellyfinPersonAvatar | null
        if (!avatar) throw new WebError(404, '演员头像不存在')
        if (imageGrant && assetRevision(avatar.asset) !== imageGrant.revision) throw new WebError(404, '图片已更新，请重试')
        const image = await this.media.image(avatar.videoId, `actress-${avatar.actorId}`, signal, imageSize(params))
        const active = await read(query) as JellyfinPersonAvatar | null
        if (!active || active.actorId !== avatar.actorId || active.asset !== avatar.asset) throw new WebError(404, '图片已更新，请重试')
        sendImage(image)
      }
      if (route.kind === 'personImage') {
        if (int(params.get('imageindex'), 0, 9999) !== 0) throw new WebError(404, '图片不存在')
        await servePersonAvatar({ name: route.name })
        return
      }
      if (route.kind === 'views' || route.kind === 'viewGrouping') {
        const views = await read({ action: 'views', namespace }) as JellyfinView[]
        if (route.kind === 'viewGrouping') {
          reply(views.map(view => ({ Name: view.name, Id: view.id }))
            .sort((first, second) => first.Name.localeCompare(second.Name)))
        } else {
          reply({ Items: views.map(view => viewDto(view, serverId)), TotalRecordCount: views.length, StartIndex: 0 })
        }
        return
      }
      if (route.kind === 'resume' || route.kind === 'nextUp') {
        // There is no server-side playback history or episode catalog.
        const startIndex = int(params.get('startindex'), 0, 2_147_483_647)
        reply({ Items: [], TotalRecordCount: 0, StartIndex: startIndex })
        return
      }
      const fields = new Set(queryList(params, 'fields'))
      const issueImageTag = (itemId: string, image: JellyfinImage) =>
        this.assetTags.issue(imageTagId(itemId, image.type, image.index), imageRevisionAsset(image), id)
      const listReply = (items: unknown[], total: number, offset: number) => reply({ Items: items, TotalRecordCount: total, StartIndex: offset })
      const namedDto = (entity: JellyfinNamedItem, images: ReturnType<typeof artworkOptions>) => {
        const primary = personPrimaryTag(entity, issueImageTag, images)
        return { Id: entity.id, Name: entity.name, ServerId: serverId, Type: entity.kind, IsFolder: false,
          Overview: entity.overview, ImageTags: primary ? { Primary: primary } : undefined }
      }
      const namedReply = async (selector: { id: string } | { name: string; kind: 'persons' | 'studios' }) => {
        const entity = await read({ action: 'namedItem', namespace, selector }) as JellyfinNamedItem | null
        if (!entity) throw new WebError(404, '人物或片商不存在或未开放浏览')
        reply(namedDto(entity, artworkOptions(params)))
      }
      if (route.kind === 'namedItem') {
        await namedReply({ name: route.name, kind: route.collection })
        return
      }
      if (route.kind === 'facets' || route.kind === 'legacyFacets') {
        const page = pageQuery(params, false, fields, id)
        const { years, tags } = await read({ action: 'facets', namespace, page }) as JellyfinFacets
        reply(route.kind === 'legacyFacets' ? { Genres: [], Tags: tags, OfficialRatings: [], Years: years }
          : { Genres: [], Tags: tags, AudioLanguages: [], SubtitleLanguages: [] })
        return
      }
      if (route.kind === 'counts') {
        const page = { ...pageQuery(params, false, fields, id), limit: 0, includeTotal: true }
        const { total } = await read({ action: 'page', namespace, page }) as JellyfinPage
        reply({ ItemCount: total, MovieCount: total, SeriesCount: 0, EpisodeCount: 0, ArtistCount: 0, ProgramCount: 0,
          TrailerCount: 0, SongCount: 0, AlbumCount: 0, MusicVideoCount: 0, BoxSetCount: 0, BookCount: 0 })
        return
      }
      if (route.kind === 'studios' || route.kind === 'persons' || route.kind === 'genres') {
        const page = pageQuery(params, false, fields, id)
        if (route.kind === 'genres') {
          listReply([], 0, page.offset)
          return
        }
        const type = route.kind === 'studios' ? 'Studio' : 'Person'
        if (route.kind === 'persons') {
          const appearsIn = params.get('appearsinitemid')
          if (appearsIn) page.ids = [checkedId(appearsIn)]
        }
        const result = await read({ action: 'names', namespace, page, kind: route.kind,
          excludePersonTypes: queryList(params, 'excludepersontypes') }) as JellyfinNamesPage
        const images = artworkOptions(params)
        listReply(result.items.map(entity => namedDto({ ...entity, kind: type }, images)), result.total, page.offset)
        return
      }
      if (route.kind === 'items' || route.kind === 'latest' || route.kind === 'search') {
        const search = route.kind === 'search'
        const page = pageQuery(params, route.kind === 'latest', fields, id)
        if (search) {
          if (!page.search) throw new WebError(400, '请填写搜索关键词')
          if (!params.has('limit')) page.limit = 20
          if (!queryList(params, 'includeitemtypes').length && queryBoolean(params, 'includemedia') === false) page.includeMovies = false
        }
        const images = artworkOptions(params)
        const result = await read({ action: 'page', namespace, page }) as JellyfinPage
        const includeUserData = params.get('enableuserdata')?.toLowerCase() !== 'false'
        const items = result.items.map(item => movieDto(item, namespace, serverId, fields, issueImageTag, images, includeUserData))
        if (search) {
          reply({ SearchHints: items.map(item => ({ ItemId: item.Id, Id: item.Id, Name: item.Name, MatchedTerm: page.search,
            ProductionYear: item.ProductionYear, Type: item.Type, IsFolder: item.IsFolder, MediaType: item.MediaType,
            RunTimeTicks: item.RunTimeTicks, PrimaryImageTag: item.ImageTags?.Primary,
            BackdropImageTag: item.BackdropImageTags?.[0], BackdropImageItemId: item.BackdropImageTags?.length ? item.Id : undefined })),
          TotalRecordCount: result.total })
        } else if (route.kind === 'latest') reply(items)
        else listReply(items, result.total, page.offset)
        return
      }
      if (!('id' in route)) return
      const item = await read({ action: 'lookup', namespace, id: route.id })
      if (!item && route.kind === 'item') {
        await namedReply({ id: route.id })
        return
      }
      if (!item && route.kind === 'image' && route.imageType === 'primary' && imageIndex === 0) {
        await servePersonAvatar({ id: route.id })
        return
      }
      if (!item || typeof item !== 'object') throw new WebError(404, '影片不存在或未开放浏览')
      if ('name' in item) {
        if (route.kind !== 'item') throw new WebError(404, '媒体库没有该资源')
        reply(viewDto(item, serverId))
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
      const findImage = (activeMovie: JellyfinMovie, type: JellyfinImageType, index: number): JellyfinImage | undefined =>
        readJellyfinImages(this.catalog.database(), activeMovie, type !== 'primary').find(image => image.type === type && image.index === index)
      if (route.kind === 'userData') {
        reply(itemUserData(route.id))
        return
      }
      if (route.kind === 'ancestors') {
        const parent = await read({ action: 'lookup', namespace, id: makeJellyfinId(namespace, 'library', item.libraryId) })
        currentMovie()
        reply(parent && 'name' in parent ? [viewDto(parent, serverId)] : [])
        return
      }
      if (route.kind === 'similar') {
        const page = pageQuery(params, false, fields, id)
        page.parentId = makeJellyfinId(namespace, 'library', movie.libraryId)
        page.relatedTo = movie.videoId
        if (!params.has('limit')) page.limit = 20
        const images = artworkOptions(params)
        const result = await read({ action: 'page', namespace, page }) as JellyfinPage
        currentMovie()
        listReply(result.items.map(other => movieDto(other, namespace, serverId, fields, issueImageTag, images)), result.total, page.offset)
        return
      }
      if (route.kind === 'imageList') {
        reply(readJellyfinImages(this.catalog.database(), movie).map(image => ({ ImageType: IMAGE_NAMES[image.type],
          ImageIndex: image.index, ImageTag: issueImageTag(route.id, image), Path: imagePath(route.id, image),
          Width: image.width, Height: image.height })))
        return
      }
      if (route.kind === 'image') {
        const asset = findImage(movie, route.imageType, imageIndex)
        if (!asset) throw new WebError(404, '图片不存在')
        const revision = imageRevisionAsset(asset)
        if (imageGrant && assetRevision(revision) !== imageGrant.revision) {
          throw new WebError(404, '图片已更新，请重试')
        }
        const image = await this.media.image(item.videoId, asset.key, signal, imageSize(params))
        const activeAsset = findImage(currentMovie(), route.imageType, imageIndex)
        if (!activeAsset || imageRevisionAsset(activeAsset) !== revision) throw new WebError(404, '图片已更新，请重试')
        sendImage(image)
        return
      }

      // The single-item Jellyfin API always returns detail fields, even if clients send list query parameters.
      const detail = route.kind === 'item' ? (() => {
        readJellyfinMetadata(this.catalog.database(), namespace, movie, METADATA_FIELDS)
        const images = artworkOptions(params)
        if (images.enabled) movie.images = readJellyfinImages(this.catalog.database(), movie)
        return movieDto(movie, namespace, serverId, null, issueImageTag, images, queryBoolean(params, 'enableuserdata') !== false)
      })() : undefined
      const hasBody = Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding'] !== undefined
      const body = route.kind === 'playback' && request.method === 'POST' && hasBody
        ? new Map(Object.entries(await readJson(request, 64 * 1024)).map(([key, value]) => [key.toLowerCase(), value]))
        : new Map<string, unknown>()
      try {
        const requestedSource = route.kind === 'subtitle' ? route.sourceId
          : detail ? undefined : params.get('mediasourceid') ?? body.get('mediasourceid')
        const source = this.mediaSource(namespace, item, requestedSource, currentMovie)
        const recheckSource = (): void => {
          const activeSource = this.mediaSource(namespace, item, source.id, currentMovie)
          if (activeSource.redirect !== source.redirect || activeSource.file !== source.file || activeSource.stat.dev !== source.stat.dev ||
              activeSource.stat.ino !== source.stat.ino || activeSource.stat.mtimeMs !== source.stat.mtimeMs ||
              activeSource.stat.size !== source.stat.size) throw new WebError(404, '资源已变化或不可用')
        }
        if (route.kind === 'stream' || route.kind === 'file') {
          if (params.has('static') && params.get('static')?.toLowerCase() !== 'true') throw new WebError(400, '仅支持原片播放')
          const extension = route.kind === 'stream' ? route.extension ?? params.get('container')?.toLowerCase() : undefined
          if (extension && extension !== source.extension) throw new WebError(404, '播放格式与原片不匹配')
          if (source.redirect) {
            recheckSource()
            response.writeHead(307, { Location: source.redirect, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end()
            return
          }
          await sendFile(request, response, source.file, source.mime, source.stat, recheckSource)
          return
        }
        const unambiguous = !source.redirect || await assertUniqueSubtitleStem(source.file).then(() => true, () => false)
        const subtitles = unambiguous ? await readJellyfinSubtitles(source.file, signal) : []
        recheckSource()
        if (route.kind === 'subtitle') {
          const subtitle = subtitles.find(track => track.index === route.index && track.format === route.format)
          if (!subtitle || (subtitleGrant && assetRevision(subtitle.revision) !== subtitleGrant.revision)) {
            throw new WebError(404, '字幕不存在或已更新')
          }
          try {
            await sendFile(request, response, subtitle.file, subtitleMime[subtitle.format], subtitle.stat, recheckSource)
          } catch (error) {
            if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) {
              throw new WebError(404, '字幕文件无法读取')
            }
            throw error
          }
          return
        }
        // A detail request can describe the source immediately. Only playback info needs to read container metadata.
        const probed = detail || source.redirect ? undefined : await probeJellyfinMedia(source.file, source.stat, signal)
        if (!detail) recheckSource()
        const subtitleStreams = subtitles.map(subtitle => subtitleDto(subtitle, route.id, source.id, this.assetTags.issue(
          subtitleAssetId(route.id, source.id, subtitle.index, subtitle.format), subtitle.revision, id)))
        const mediaSource = {
          Id: source.id, Name: movieName(movie), Type: 'Default', Protocol: source.redirect ? 'Http' : 'File', VideoType: 'VideoFile',
          Container: source.extension, Size: source.redirect ? undefined : source.stat.size, IsRemote: Boolean(source.redirect),
          Path: originalStreamPath(route.id, source.id, source.extension),
          RunTimeTicks: ticks(probed?.duration ?? source.duration), MediaStreams: [...(probed?.streams ?? []), ...subtitleStreams],
          SupportsProbing: !source.redirect, SupportsDirectPlay: true, SupportsDirectStream: false, SupportsTranscoding: false
        }
        if (detail) {
          reply({ ...detail, MediaSources: [mediaSource], MediaStreams: mediaSource.MediaStreams,
            Container: mediaSource.Container, Path: mediaSource.Path, RunTimeTicks: mediaSource.RunTimeTicks ?? detail.RunTimeTicks })
        } else {
          reply({ PlaySessionId: randomUUID().replaceAll('-', ''), MediaSources: [mediaSource] })
        }
      } catch (error) {
        const failure = mediaFailure(error)
        if (!detail || !isWebError(failure) || (failure.status !== 404 && failure.status !== 415)) throw failure
        currentMovie()
        reply({ ...detail, MediaSourceCount: 0, MediaSources: [], MediaStreams: [] })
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
    if (resource.strm) {
      const entry = getVideoResourceInLibrary(membership.libraryId, resource.id, this.catalog.database())
      if (!entry || entry.video_id !== membership.videoId) throw new WebError(404, '原片资源暂不可用')
      try {
        const url = new URL(entry.locator)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('无效的 STRM 直链')
        const { file } = inspectManagedSubtitleAnchor(entry)
        const extension = jellyfinSourceExtension(resource)
        return { file, stat: statSync(file), id, extension, duration: resource.duration, redirect: url.href,
          mime: VIDEO_MIMES[`.${extension}`] ?? 'application/octet-stream' }
      } catch { throw new WebError(404, 'STRM 资源暂不可用') }
    }
    const result = this.media.media(membership.videoId, resource.id, true)
    if ('redirect' in result) throw new WebError(404, '原片资源暂不可用')
    const extension = path.extname(result.file).slice(1).toLowerCase()
    if (!/^[a-z0-9]{2,8}$/.test(extension)) throw new WebError(415, '原片格式不可识别')
    return { ...result, id, extension, duration: resource.duration, redirect: undefined, mime: VIDEO_MIMES[`.${extension}`] ?? 'application/octet-stream' }
  }
}
