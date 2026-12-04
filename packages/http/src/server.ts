import { AssetReadQueueFullError, AssetReadTooLargeError, AssetPixelLimitError } from '@library/mediaAssetStore'
import { parseImageThumbnailSize, type ImageThumbnailSize } from '@shared/imageVariants'
import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { WebCatalogReader } from './catalog'
import { LoginLimiter, verifyPassword, WebSessions, WebPairing } from './auth'
import { json, readJson, sendFile, isWebError, WebError } from './http'
import {
  BROWSER_HTTP_SURFACE,
  MANAGE_HTTP_SURFACE,
  createManageHttpServer,
  type HttpSurface
} from './surfaces'
import { handleManageHttpRequest, type ManageHttpSurface } from './manage'
import { handlePlayHttpRequest, closePlayStreams, type PlayHttpSurface } from './play'
import { gatewayContext, isLocalPeer, type GatewayConfig } from './gatewayPeer'
import { browserVideoRoute, isBrowserRequest } from './browserRoutes'
import { isJellyfinImageRoute, jellyfinRoute } from './jellyfin/routes'
import { JellyfinServer, type JellyfinCatalogAccess } from './jellyfin/server'
export { isLocalPeer } from './gatewayPeer'

const COOKIE = 'javdex_web_session'
export function localAddresses(): string[] {
  return [
    ...new Set([
      '127.0.0.1',
      ...Object.values(networkInterfaces()).flatMap((items) =>
        (items ?? [])
          .filter(
            (item) =>
              item.family === 'IPv4' &&
              !item.internal &&
              isLocalPeer(item.address)
          )
          .map((item) => item.address)
      )
    ])
  ]
}
function token(request: IncomingMessage): string {
  const match = request.headers.cookie
    ?.split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${COOKIE}=`))
  return match?.slice(COOKIE.length + 1) ?? ''
}
function cookie(value: string, expire = false, remember = false): string {
  // Both Web schemes share this cookie and session; HttpOnly and SameSite stay enforced.
  return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/${expire || remember ? `; Max-Age=${expire ? 0 : 365 * 86400}` : ''}`
}
const HEALTH_LIVE_KEYS = new Set(['status'])
const HEALTH_READY_KEYS = new Set(['ready', 'reason'])

export interface WebHealthProbes {
  live: () => { status: string }
  ready: () => { ready: boolean; reason?: string }
}

function assertHealthPayload(
  payload: Record<string, unknown>,
  allowed: Set<string>
): void {
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) {
      throw new Error('健康检查不得返回资料字段')
    }
  }
}

export class WebServer {
  private server: Server | null = null
  private epoch = 0
  private responses = new Map<string, Set<ServerResponse>>()
  // Brief delivery cache: retries receive the same session, never a second authorization.
  private deliveries = new Map<
    string,
    { token: string; remember: boolean; expires: number }
  >()
  private deliveryKey(secret: string): string {
    return createHash('sha256').update(secret).digest('hex')
  }
  private pruneDeliveries(): void {
    for (const [key, item] of this.deliveries)
      if (item.expires <= Date.now()) this.deliveries.delete(key)
  }
  private closeDevice(id: string | undefined): void {
    if (id)
      for (const response of this.responses.get(id) ?? []) response.destroy()
  }
  private track(tokenValue: string, response: ServerResponse): void {
    const id = this.sessions.idFor(tokenValue)
    if (!id) return
    const pending = this.responses.get(id) ?? new Set<ServerResponse>()
    pending.add(response)
    this.responses.set(id, pending)
    const done = (): void => {
      pending.delete(response)
      if (!pending.size) this.responses.delete(id)
    }
    response.once('close', done)
    response.once('finish', done)
  }
  readonly pairing = new WebPairing()
  private sessions: WebSessions
  private pairLimiter = new LoginLimiter()
  private limiter = new LoginLimiter()
  private browserSurfaceEnabled = true
  private readonly players?: JellyfinServer
  constructor(
    private readonly options: {
      username: string
      passwordHash: string
      staticRoot: string
      catalog: WebCatalogReader
      onError?: (message: string) => void
      sessions?: WebSessions
      jellyfin?: JellyfinCatalogAccess
      /** Bind address. Public Host names are `accessHosts`, not this value. */
      listenHost?: string
      /** Host header names allowed for this process. Never taken from forwarded headers. */
      accessHosts?: string[]
      gateway?: GatewayConfig
      surface?: HttpSurface
      /** Server host only. Desktop LAN browse must omit this so /live and /ready stay absent. */
      probes?: WebHealthProbes
      /** Update validation serves health probes while holding all business traffic. */
      maintenance?: () => boolean
      /** Server host only. Desktop LAN browse must omit this so /manage/v1 stays 404. */
      manage?: ManageHttpSurface
      /** Server host only. Resource-scoped playback; independent of browser sessions. */
      play?: PlayHttpSurface
    }
  ) {
    if ((options.surface ?? BROWSER_HTTP_SURFACE) === MANAGE_HTTP_SURFACE) {
      createManageHttpServer()
    }
    this.sessions = options.sessions ?? new WebSessions()
    if (options.jellyfin) this.players = new JellyfinServer(options.jellyfin, options.catalog,
      options.username, options.passwordHash, this.limiter)
  }

  private allowedAuthorities(port: number): Set<string> {
    const hosts = this.options.accessHosts ?? localAddresses()
    return new Set([...hosts, 'localhost'].map((host) => `${host}:${port}`))
  }
  get sessionCount(): number {
    return this.sessions.count()
  }
  get devices() {
    return this.sessions.list()
  }
  get browserEnabled(): boolean {
    return this.browserSurfaceEnabled
  }
  get playerDevices() {
    return this.players?.players() ?? []
  }
  removePlayer(id: string): void {
    this.players?.remove(id)
  }
  revokePlayersForRestore(): void {
    this.players?.revokeAll('restore')
  }
  setBrowserEnabled(enabled: boolean): void {
    if (!enabled) {
      this.players?.revokeAll('disable')
      this.pairing.clear()
    }
    this.browserSurfaceEnabled = enabled
  }
  removeDevice(id: string): void {
    this.sessions.remove(id)
    this.closeDevice(id)
  }
  renameDevice(id: string, name: string): void {
    this.sessions.rename(id, name)
  }
  revokeSessions(): void {
    this.sessions.clear()
    this.epoch++
    this.deliveries.clear()
    this.pairing.clear()
    for (const id of this.responses.keys()) this.closeDevice(id)
  }
  async start(port: number, host = this.options.listenHost ?? '0.0.0.0'): Promise<number> {
    if (this.server) throw new Error('Web 服务已启动')
    const server = createServer(
      { maxHeaderSize: 8192, requestTimeout: 15_000, headersTimeout: 10_000 },
      (req, res) => {
        void this.handle(req, res).catch((error) => {
          if (res.destroyed) return
          if (res.headersSent) {
            res.destroy()
            return
          }
          res.removeHeader('Content-Length')
          json(res, isWebError(error) ? error.status : 404, {
            error:
              isWebError(error)
                ? error.message
                : '内容暂不可用，请稍后重试'
          })
        })
      }
    )
    server.maxConnections = 128
    server.keepAliveTimeout = 5000
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    // Runtime socket failures must not crash the desktop application.
    server.on('error', () => {
      // A network failure must not revoke remembered devices or throw from this event.
      this.options.onError?.('Web 服务运行异常，请重试启动')
      void this.stop().catch(() => {
        this.options.onError?.('Web 服务已停止，设备状态保存失败，请检查磁盘权限后重试')
      })
    })
    return (server.address() as { port: number }).port
  }
  async stop(): Promise<void> {
    this.epoch++
    this.deliveries.clear()
    this.pairing.clear()
    this.players?.suspend()
    closePlayStreams('all')
    const server = this.server
    this.server = null
    try {
      this.sessions.suspend()
    } finally {
      if (server)
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
    }
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    const epoch = this.epoch
    const ensureActive = (): void => {
      if (epoch !== this.epoch || !this.server)
        throw new WebError(503, '服务已切换，请重新登录')
    }
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Frame-Options', 'DENY')
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' http: https:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    )
    const forwarded = gatewayContext(request, this.options.gateway)
    if (this.options.gateway && Object.keys(request.headers).some(key => key.startsWith('x-javdex-gateway') || key === 'x-javdex-peer') && !forwarded)
      throw new WebError(403, '网关信息无效')
    const remoteAddress = forwarded?.peer ?? request.socket.remoteAddress ?? ''
    if (!isLocalPeer(remoteAddress))
      throw new WebError(403, '仅允许局域网访问')
    const authority = request.headers.host ?? ''
    const origin = forwarded?.origin ?? `http://${authority}`
    const port = request.socket.localPort ?? 0
    // Literal access hosts only: prevents DNS rebinding and ignores forwarded headers.
    if (!this.allowedAuthorities(port).has(authority))
      throw new WebError(403, '访问地址无效，请使用桌面端显示的地址')
    const url = new URL(request.url ?? '/', origin)
    if (url.origin !== origin)
      throw new WebError(400, '请求地址无效')
    const method = request.method ?? 'GET'
    const playerRoute = jellyfinRoute(method, url.pathname)
    const originOk = !request.headers.origin || request.headers.origin === origin
    const crossSite = request.headers['sec-fetch-site'] === 'cross-site'
    // Filmly on Windows forwards partial Fetch Metadata on its native subtitle request.
    const nativeSubtitle = !this.options.gateway && playerRoute?.kind === 'subtitle' && crossSite &&
      request.headers['sec-fetch-mode'] === 'no-cors' &&
      ['origin', 'referer', 'sec-fetch-dest', 'sec-fetch-user', 'cookie', 'authorization']
        .every(header => request.headers[header] === undefined)
    // Jellyfin image reads authenticate with a player token or an image-scoped grant.
    if ((!originOk || crossSite) && !isJellyfinImageRoute(playerRoute) && !nativeSubtitle)
      throw new WebError(403, '不允许跨站请求')
    if (nativeSubtitle) response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (forwarded?.protocol === 'http' && !isBrowserRequest(method, url.pathname))
      throw new WebError(403, '此接口仅支持 HTTPS')
    if (this.options.maintenance?.() && !((request.method === 'GET' || request.method === 'HEAD') && (url.pathname === '/live' || url.pathname === '/ready'))) {
      throw new WebError(503, '服务端正在更新验证，请稍后重试')
    }
    if (await handleManageHttpRequest(request, response, url, this.options.manage, originOk, forwarded ? { remoteAddress, isLoopback: false } : undefined)) {
      return
    }
    if (await handlePlayHttpRequest(request, response, url, this.options.play)) {
      return
    }
    if (
      (method === 'GET' || method === 'HEAD') &&
      this.options.probes &&
      (url.pathname === '/live' || url.pathname === '/ready')
    ) {
      const payload =
        url.pathname === '/live'
          ? this.options.probes.live()
          : this.options.probes.ready()
      assertHealthPayload(payload, url.pathname === '/live' ? HEALTH_LIVE_KEYS : HEALTH_READY_KEYS)
      const status =
        url.pathname === '/ready' && !('ready' in payload && payload.ready === true) ? 503 : 200
      if (method === 'HEAD') {
        response.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8'
        })
        response.end()
        return
      }
      json(response, status, payload)
      return
    }
    if (!this.browserSurfaceEnabled) {
      throw new WebError(404, '浏览入口已关闭')
    }
    if (playerRoute) {
      if (!this.players) throw new WebError(404, '页面不存在')
      await this.players.handle(playerRoute, request, response, url, origin, remoteAddress, () => {
        if (!this.server || !this.browserSurfaceEnabled || this.options.maintenance?.()) {
          throw new WebError(503, '浏览入口暂不可用')
        }
      })
      return
    }
    if (method === 'POST') {
      if (
        request.headers.origin !== origin ||
        request.headers['x-javdex-client'] !== 'web'
      )
        throw new WebError(403, '请求来源无效')
      this.pruneDeliveries()
      if (url.pathname === '/api/pair/start') {
        const release = this.pairLimiter.enter(
          remoteAddress
        )
        if (!release) throw new WebError(429, '配对请求过于频繁，请稍后重试')
        try {
          const body = await readJson(request)
          ensureActive()
          const name = `${String(body.name || '浏览器').slice(0, 50)} · ${remoteAddress}`
          const pair = this.pairing.create(body.remember === true, name)
          response.setHeader(
            'Set-Cookie',
            `javdex_pair=${pair.secret}; HttpOnly; SameSite=Strict; Path=/api/pair; Max-Age=300`
          )
          json(response, 200, {
            ...this.pairing.status(pair.secret),
            expires: pair.expires
          })
        } catch (error) {
          throw new WebError(400, (error as Error).message)
        } finally {
          release()
        }
        return
      }
      if (
        url.pathname === '/api/pair/poll' ||
        url.pathname === '/api/pair/cancel' ||
        url.pathname === '/api/pair/status'
      ) {
        await readJson(request)
        ensureActive()
        const secret =
          request.headers.cookie
            ?.split(';')
            .map((x) => x.trim())
            .find((x) => x.startsWith('javdex_pair='))
            ?.slice(12) ?? ''
        const key = this.deliveryKey(secret)
        const delivered = this.deliveries.get(key)
        if (url.pathname === '/api/pair/cancel') {
          if (delivered) {
            const id = this.sessions.idFor(delivered.token)
            this.sessions.revoke(delivered.token)
            this.closeDevice(id)
            this.deliveries.delete(key)
          }
          this.pairing.cancel(secret)
          response.setHeader(
            'Set-Cookie',
            'javdex_pair=; HttpOnly; SameSite=Strict; Path=/api/pair; Max-Age=0'
          )
          json(response, 200, { cancelled: true })
          return
        }
        try {
          if (delivered) {
            if (!this.sessions.check(delivered.token))
              throw new WebError(410, '授权已撤销，请重新配对')
            response.setHeader(
              'Set-Cookie',
              cookie(delivered.token, false, delivered.remember)
            )
            json(response, 200, {
              authenticated: true,
              username: this.options.username
            })
            return
          }
          if (url.pathname === '/api/pair/status') {
            json(response, 200, this.pairing.status(secret))
            return
          }
          const state = this.pairing.status(secret)
          let value = ''
          const paired = this.pairing.poll(secret, (row) => {
            value = this.sessions.create(row.remember, row.name)
          })
          if (!paired) {
            json(response, 200, { ...state, authenticated: false })
            return
          }
          // Keep only for the bounded response-delivery window; revoke invalidates retries.
          const delivery = {
            token: value,
            remember: paired.remember,
            expires: Math.min(paired.expires, Date.now() + 60_000)
          }
          this.deliveries.set(key, delivery)
          setTimeout(
            () => {
              if (this.deliveries.get(key) === delivery)
                this.deliveries.delete(key)
            },
            Math.max(0, delivery.expires - Date.now())
          ).unref()
          this.pairing.connected(paired.code, paired.name)
          response.setHeader(
            'Set-Cookie',
            cookie(value, false, paired.remember)
          )
          json(response, 200, {
            authenticated: true,
            username: this.options.username
          })
        } catch (error) {
          if (isWebError(error)) throw error
          if ((error as Error).message.startsWith('设备记录保存失败'))
            throw new WebError(503, (error as Error).message)
          if ((error as Error).message === '请稍后查询配对结果') {
            response.setHeader('Retry-After', '5')
            throw new WebError(429, '请稍后查询配对结果')
          }
          throw new WebError(410, (error as Error).message)
        }
        return
      }
      if (url.pathname === '/api/login') {
        const release = this.limiter.enter(remoteAddress)
        if (!release) {
          response.setHeader('Retry-After', '900')
          throw new WebError(429, '尝试过于频繁，请 15 分钟后重试')
        }
        try {
          const body = await readJson(request)
          ensureActive()
          if (
            typeof body.username !== 'string' ||
            typeof body.password !== 'string' ||
            body.password.length > 128
          )
            throw new WebError(400, '请填写账号和密码')
          const valid = await verifyPassword(
            body.password,
            this.options.passwordHash
          )
          ensureActive()
          if (!valid || body.username !== this.options.username)
            throw new WebError(401, '账号或密码错误')
          this.sessions.revoke(token(request))
          response.setHeader(
            'Set-Cookie',
            cookie(
              this.sessions.create(
                body.remember === true,
                String(
                  body.name || request.headers['user-agent'] || '浏览器'
                ).slice(0, 80)
              ),
              false,
              body.remember === true
            )
          )
          json(response, 200, {
            authenticated: true,
            username: this.options.username
          })
        } finally {
          release()
        }
        return
      }
      if (url.pathname === '/api/logout') {
        const id = this.sessions.idFor(token(request))
        this.sessions.revoke(token(request))
        this.closeDevice(id)
        response.setHeader('Set-Cookie', cookie('', true))
        json(response, 200, { authenticated: false })
        return
      }
      throw new WebError(405, 'Web 端仅提供只读浏览')
    }
    if (!['GET', 'HEAD'].includes(method))
      throw new WebError(405, 'Web 端仅提供只读浏览')
    if (url.pathname.startsWith('/api/')) {
      if (!this.sessions.check(token(request)))
        throw new WebError(401, '请先登录')
      this.track(token(request), response)
      if (url.pathname === '/api/session') {
        if (this.sessions.isRemembered(token(request))) response.setHeader('Set-Cookie', cookie(token(request), false, true))
        json(response, 200, {
          authenticated: true,
          username: this.options.username
        })
        return
      }
      if (['/api/collections','/api/home','/api/videos'].includes(url.pathname)) {
        const controller = new AbortController()
        const abort = (): void => controller.abort()
        response.once('close', abort)
        try {
          if (response.destroyed) controller.abort()
          const result = await (url.pathname === '/api/collections'
            ? this.options.catalog.collections(controller.signal)
            : url.pathname === '/api/home'
              ? this.options.catalog.home(url.searchParams.get('seed') ?? 'web',controller.signal)
              : this.options.catalog.browse(url.searchParams,controller.signal))
          if (response.destroyed || controller.signal.aborted) return
          if (!this.sessions.check(token(request))) throw new WebError(401,'请先登录')
          json(response,200,result)
        } catch (error) {
          if (response.destroyed || controller.signal.aborted) return
          if (isWebError(error)) throw error
          throw new WebError(503,'目录读取暂不可用，请稍后重试')
        } finally {
          response.off('close',abort)
        }
        return
      }
      const match = browserVideoRoute.exec(url.pathname)
      if (!match) throw new WebError(404, '页面不存在')
      const id = Number(match[1])
      if (!match[2]) {
        json(response, 200, this.options.catalog.detail(id))
        return
      }
      if (match[2] === 'images') {
        let size: ImageThumbnailSize | undefined
        try { size = parseImageThumbnailSize(url.searchParams.get('size')) }
        catch { throw new WebError(400, '图片尺寸参数无效') }
        const controller = new AbortController()
        const abort = (): void => controller.abort()
        response.once('close', abort)
        try {
          if (response.destroyed) controller.abort()
          const image = await this.options.catalog.image(id, match[3], controller.signal, size)
          if (response.destroyed || controller.signal.aborted) return
          if (!this.sessions.check(token(request))) throw new WebError(401, '请先登录')
          response.setHeader('Content-Type', image.mime)
          response.setHeader('Content-Length', image.body.length)
          response.end(method === 'HEAD' ? undefined : image.body)
        } catch (error) {
          if (error instanceof AssetReadQueueFullError) throw new WebError(503, '图片读取繁忙，请稍后重试')
          if (error instanceof AssetReadTooLargeError) throw new WebError(413, '图片文件过大')
          if (error instanceof AssetPixelLimitError) throw new WebError(413, '图片像素尺寸过大')
          throw error
        } finally {
          response.off('close', abort)
        }
        return
      }
      const download = url.searchParams.get('download') === '1'
      const media = this.options.catalog.media(id, Number(match[3]), download)
      if ('redirect' in media) {
        response.writeHead(302, { Location: media.redirect! })
        response.end()
        return
      }
      if (download) response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(media.file)).replace(/'/g, '%27')}`)
      await sendFile(request, response, media.file, media.mime, media.stat)
      return
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
    // Vite output only. No source tree, arbitrary paths, maps, or Electron renderer assets.
    if (!isBrowserRequest(method, url.pathname))
      throw new WebError(404, '页面不存在')
    const mime = file.endsWith('.js')
      ? 'text/javascript; charset=utf-8'
      : file.endsWith('.css')
        ? 'text/css; charset=utf-8'
        : file.endsWith('.png')
          ? 'image/png'
          : 'text/html; charset=utf-8'
    await sendFile(
      request,
      response,
      path.join(this.options.staticRoot, file),
      mime
    )
  }
}
