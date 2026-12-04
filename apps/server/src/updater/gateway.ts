import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { TLSSocket } from 'node:tls'
import { httpBrowserOrigin, isLocalPeer, type GatewayConfig } from '@http/gatewayPeer'
import { protectedBrowserPath, type BrowserRoutePolicy } from '@http/browserRoutePolicy'

const hop = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'])
export function cleanProxyHeaders(headers: http.IncomingHttpHeaders): http.IncomingHttpHeaders {
  const blocked = new Set([...hop, ...(headers.connection ?? '').split(',').map(v => v.trim().toLowerCase())])
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !blocked.has(key) && !key.startsWith('x-javdex-gateway') && key !== 'x-javdex-peer' && !key.startsWith('x-forwarded-') && key !== 'forwarded'))
}
export function gatewayRequestAllowed(request: IncomingMessage, origin: string, browserPolicy: BrowserRoutePolicy | undefined): boolean {
  const requestOrigin = isSecureRequest(request) ? origin : httpBrowserOrigin(origin)
  const target = request.url
  if (!isLocalPeer(request.socket.remoteAddress ?? '') || request.headers.host !== new URL(requestOrigin).host ||
      !target?.startsWith('/') || target.startsWith('//')) return false
  if ((!request.headers.origin || request.headers.origin === requestOrigin) && request.headers['sec-fetch-site'] !== 'cross-site') return true
  // Registered Jellyfin routes use player authorization at the business layer.
  const method = request.method ?? 'GET'
  const url = URL.parse(target, requestOrigin)
  if ((method !== 'GET' && method !== 'HEAD' && method !== 'POST') || url?.origin !== requestOrigin || protectedBrowserPath(url.pathname)) return false
  const surface = browserPolicy?.(method, url.pathname)
  return surface === 'jellyfin' || surface === 'jellyfinImage'
}
export function isSecureRequest(request: IncomingMessage): boolean {
  return (request.socket as TLSSocket).encrypted === true
}
/** Used before manager dispatch as well as at the business proxy boundary. */
export function gatewayRouteAllowed(request: IncomingMessage, browserPolicy: BrowserRoutePolicy | undefined): boolean {
  if (isSecureRequest(request)) return true
  const method = request.method ?? 'GET'
  const pathname = new URL(request.url ?? '/', 'http://gateway.invalid').pathname
  return (method === 'GET' || method === 'HEAD' || method === 'POST') && !protectedBrowserPath(pathname) && Boolean(browserPolicy?.(method, pathname))
}
/** Fixed loopback upstream only. Bodies and Range responses are streamed, never buffered. */
export function proxyBusiness(request: IncomingMessage, response: ServerResponse, upstream: string, healthHost: string, gateway: GatewayConfig,
  browserPolicy: BrowserRoutePolicy | undefined): void {
  if (!gatewayRouteAllowed(request, browserPolicy)) { response.writeHead(403); response.end('此接口仅支持 HTTPS'); return }
  // Also fail closed when an older business release is running during rollback.
  const pathname = new URL(request.url ?? '/', gateway.origin).pathname
  let decoded: string
  try { decoded = decodeURIComponent(pathname) } catch { response.writeHead(400); response.end(); return }
  if (decoded === '/manage/v1/writer.recoverIssue') { response.writeHead(403); response.end(); return }
  const headers = cleanProxyHeaders(request.headers)
  headers.host = healthHost
  headers['x-javdex-gateway'] = gateway.token
  headers['x-javdex-peer'] = request.socket.remoteAddress ?? ''
  headers['x-javdex-gateway-protocol'] = isSecureRequest(request) ? 'https' : 'http'
  const target = new URL(upstream)
  const outgoing = http.request({ hostname: target.hostname, port: target.port, method: request.method, path: request.url, headers }, incoming => {
    const result = cleanProxyHeaders(incoming.headers)
    response.writeHead(incoming.statusCode ?? 502, result)
    incoming.on('error', () => response.destroy())
    incoming.pipe(response)
    response.once('close', () => incoming.destroy())
  })
  outgoing.setTimeout(120_000, () => outgoing.destroy())
  outgoing.on('error', () => { if (!response.headersSent) { response.writeHead(503, { 'Cache-Control': 'no-store' }); response.end('服务暂不可用，更新入口仍可访问') } else response.destroy() })
  request.once('aborted', () => outgoing.destroy())
  response.once('close', () => outgoing.destroy())
  request.pipe(outgoing)
}
