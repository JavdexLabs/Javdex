import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { StrmSubtitleSource, streamError, type SubtitleStreamError } from './strmSubtitleSource'

async function forwardMedia(source: StrmSubtitleSource, request: IncomingMessage, response: ServerResponse, signal: AbortSignal, maxRange?: number): Promise<void> {
  const disconnected = new AbortController()
  response.once('close', () => disconnected.abort())
  const active = AbortSignal.any([signal, disconnected.signal])
  const range = request.headers.range
  const match = range && /^bytes=(\d+)-(\d*)$/i.exec(range)
  const start = match ? Number(match[1]) : 0
  // Preview decoders typically ask for an open-ended range and then seek elsewhere.
  // Finish each response at a bounded offset so a paused decoder cannot drain the file.
  const end = Math.min(match?.[2] ? Number(match[2]) : source.size - 1, source.size - 1,
    match && maxRange ? start + maxRange - 1 : Infinity)
  if ((range && !match) || (maxRange && !match && request.method !== 'HEAD') || !Number.isSafeInteger(start) || start > end) {
    response.writeHead(416, { 'content-range': 'bytes */' + source.size }).end()
    return
  }
  const headers = {
    'content-type': 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store',
    'content-length': end - start + 1,
    ...(range && { 'content-range': 'bytes ' + start + '-' + end + '/' + source.size })
  }
  if (request.method === 'HEAD') {
    response.writeHead(range ? 206 : 200, headers).end()
    return
  }
  // Keep the initial seek inexpensive, then amortize request overhead for continuous reads.
  let blockSize = maxRange ?? 64 * 1024
  for (let at = start; at <= end;) {
    const bytes = await source.read(at, Math.min(end, at + blockSize - 1), active)
    active.throwIfAborted()
    if (!response.headersSent) response.writeHead(range ? 206 : 200, headers)
    if (!response.write(bytes)) await once(response, 'drain', { signal: active })
    at += bytes.length
    blockSize = Math.min(blockSize * 4, 2 * 1024 * 1024)
  }
  response.end()
}

/** Keep the stream URL in the main process. Media helpers receive only the scoped local URL. */
export async function withStrmSubtitleInput<T>(source: StrmSubtitleSource, signal: AbortSignal, read: (input: string) => Promise<T>,
  maxRange?: number): Promise<T> {
  signal.throwIfAborted()
  await source.check(signal)
  let failure: SubtitleStreamError | undefined
  const lifetime = new AbortController()
  const active = AbortSignal.any([signal, lifetime.signal])
  const route = `/${randomUUID()}/media`
  const server = createServer((request, response) => {
    const address = server.address()
    if (!address || typeof address === 'string' || request.headers.host !== `127.0.0.1:${address.port}` ||
        request.headers.origin || request.url !== route || (request.method !== 'GET' && request.method !== 'HEAD')) {
      response.writeHead(403).end()
      return
    }
    void forwardMedia(source, request, response, active, maxRange).catch(error => {
      if (response.destroyed || active.aborted) return
      failure ??= streamError(error, active)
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
    const result = await read(`http://127.0.0.1:${port}${route}`)
    signal.throwIfAborted()
    // Some demuxers exit successfully after a truncated input. Never publish partial audio.
    if (failure) throw failure
    return result
  } catch (error) {
    throw failure ?? streamError(error, signal)
  } finally {
    lifetime.abort()
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    server.closeAllConnections()
    await closed
  }
}
