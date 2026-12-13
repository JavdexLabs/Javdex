import { randomUUID } from 'node:crypto'
import { createServer, request as requestHttp, type IncomingMessage, type ServerResponse } from 'node:http'
import { request as requestHttps } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { playbackStreamUrl } from '../strmPlayback'

const redirects = new Set([301, 302, 303, 307, 308])
const responseHeaders = ['content-type', 'content-length', 'accept-ranges', 'content-range', 'etag', 'last-modified'] as const

async function readMedia(url: URL, method: string, headers: Record<string, string>, signal: AbortSignal): Promise<IncomingMessage> {
  for (let remaining = 10; remaining >= 0; remaining--) {
    const upstream = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = url.protocol === 'https:'
        ? requestHttps(url, { method, headers, signal, rejectUnauthorized: true }, resolve)
        : requestHttp(url, { method, headers, signal }, resolve)
      request.once('error', reject)
      request.end()
    })
    if (!redirects.has(upstream.statusCode ?? 0)) return upstream
    upstream.destroy()
    if (!upstream.headers.location) break
    url = new URL(playbackStreamUrl(new URL(upstream.headers.location, url).href))
  }
  throw new Error('视频流重定向无效')
}

export async function assertSeekableStrm(locator: string, signal: AbortSignal): Promise<void> {
  try {
    const response = await readMedia(new URL(playbackStreamUrl(locator)), 'GET', { range: 'bytes=1-1', 'accept-encoding': 'identity' }, signal)
    response.destroy()
    if (response.statusCode !== 206 || !/^bytes 1-1\/[1-9]\d*$/i.test(response.headers['content-range'] ?? '')) {
      throw new Error('无有效的字节范围响应')
    }
  } catch {
    signal.throwIfAborted()
    throw new Error('视频流不可定位，请检查访问权限、证书和字节范围支持')
  }
}

async function forwardMedia(url: URL, method: 'GET' | 'HEAD', request: IncomingMessage, response: ServerResponse, signal: AbortSignal): Promise<void> {
  const disconnected = new AbortController()
  response.once('close', () => disconnected.abort())
  const headers: Record<string, string> = { 'accept-encoding': 'identity' }
  for (const name of ['range', 'if-range'] as const) {
    const value = request.headers[name]
    if (typeof value === 'string') headers[name] = value
  }
  const upstream = await readMedia(url, method, headers, AbortSignal.any([signal, disconnected.signal]))
  const status = upstream.statusCode ?? 502
  if ((status !== 200 && status !== 206 && status !== 416) ||
      (upstream.headers['content-encoding'] && upstream.headers['content-encoding'] !== 'identity')) {
    upstream.destroy()
    response.writeHead(status >= 400 ? status : 502).end()
    return
  }
  for (const name of responseHeaders) {
    const value = upstream.headers[name]
    if (value) response.setHeader(name, value)
  }
  response.writeHead(status, { 'cache-control': 'no-store' })
  await pipeline(upstream, response)
}

/** Keep the stream URL in the main process and let the audio tools read only the scoped local URL. */
export async function withStrmSubtitleInput<T>(locator: string, signal: AbortSignal, read: (input: string) => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const url = new URL(playbackStreamUrl(locator))
  const route = `/${randomUUID()}/media`
  const server = createServer((request, response) => {
    const address = server.address()
    if (!address || typeof address === 'string' || request.headers.host !== `127.0.0.1:${address.port}` ||
        request.headers.origin || request.url !== route || (request.method !== 'GET' && request.method !== 'HEAD')) {
      response.writeHead(403).end()
      return
    }
    void forwardMedia(url, request.method, request, response, signal).catch(() => {
      if (response.destroyed) return
      if (response.headersSent) response.destroy()
      else response.writeHead(502).end()
    })
  })
  try {
    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (address && typeof address !== 'string') resolve(address.port)
      })
    })
    signal.throwIfAborted()
    return await read(`http://127.0.0.1:${port}${route}`)
  } finally {
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    server.closeAllConnections()
    await closed
  }
}
