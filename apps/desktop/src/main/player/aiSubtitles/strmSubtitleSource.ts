import { createHash } from 'node:crypto'
import { streamAccess, StreamAccessError, type StreamPriority } from '../streamAccess'
import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import { playbackStreamUrl } from '../strmPlayback'

const redirects = new Set([301, 302, 303, 307, 308])
const MiB = 1024 * 1024
const cacheLimit = 16 * MiB
const userAgent = 'Javdex'
const invalidRange = '视频流不可定位，服务器未返回有效的字节范围'
const changed = '视频流内容已变化，请重新检查音轨'

export class SubtitleStreamError extends Error {}
/** A failed byte range can be retried without weakening source verification. */
export class SubtitleRangeError extends SubtitleStreamError {}
export class SubtitleStreamTimeout extends SubtitleRangeError {}

export function isSubtitleReadTimeout(error: unknown): boolean {
  return error instanceof SubtitleStreamTimeout || (error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT'
    || (error instanceof Error && error.message === '本地模型任务超时')
}

export function streamError(error: unknown, signal: AbortSignal): SubtitleStreamError {
  if (signal.aborted && signal.reason?.name !== 'TimeoutError') signal.throwIfAborted()
  if (error instanceof SubtitleStreamError) return error
  if (error instanceof StreamAccessError) return new SubtitleStreamError(error.message)
  const code = (error as NodeJS.ErrnoException)?.code ?? ''
  if (signal.aborted || isSubtitleReadTimeout(error)) {
    return new SubtitleStreamTimeout('读取视频流超时，请检查网络连接后重试')
  }
  if (/CERT|TLS|SSL|SELF_SIGNED/.test(code)) return new SubtitleStreamError('视频流 HTTPS 证书或安全连接校验失败')
  if (['ECONNRESET', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(code)) {
    return new SubtitleRangeError('视频流分段读取中断')
  }
  return new SubtitleStreamError('无法读取视频流音轨，请检查网络连接和视频格式')
}

interface Block { start: number; bytes: Buffer }

/** Lives for one inspection or one inference engine. Signed targets stay in the main process. */
export class StrmSubtitleSource {
  private readonly original: URL
  private resolved?: URL
  private readonly blocks = new Set<Block>()
  private used = 0
  private readonly shutdown = new AbortController()
  private length = 0
  private validator?: string
  private strongTag?: string
  private fingerprint?: string
  private invalid = false
  private shortResponses = 0

  constructor(locator: string, private readonly priority: StreamPriority = 'interactive',
    private readonly reserveRange?: (bytes: number) => void) {
    this.original = new URL(playbackStreamUrl(locator))
  }

  get size(): number { return this.length }
  get revision(): string { return createHash('sha256').update(JSON.stringify([this.length, this.validator, this.fingerprint])).digest('hex') }

  close(): void {
    this.shutdown.abort()
    this.blocks.clear()
    this.used = 0
    this.resolved = undefined
  }

  private async request(start: number, end: number, signal: AbortSignal): Promise<{ response: IncomingMessage; url: URL; refreshed: boolean }> {
    let url = this.resolved ?? this.original
    let refreshed = false
    for (let remaining = 10; remaining >= 0; remaining--) {
      signal.throwIfAborted()
      await streamAccess.beforeRequest(url.origin, signal)
      signal.throwIfAborted()
      this.reserveRange?.(end - start + 1)
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const headers = { range: 'bytes=' + start + '-' + end, 'accept-encoding': 'identity', 'user-agent': userAgent,
          ...(this.strongTag && url.href === this.resolved?.href && { 'if-range': this.strongTag }) }
        const request = url.protocol === 'https:'
          ? https(url, { headers, signal, rejectUnauthorized: true }, resolve)
          : http(url, { headers, signal }, resolve)
        request.once('error', reject)
        request.end()
      })
      const status = response.statusCode ?? 0
      if (status === 206) return { response, url, refreshed }
      response.destroy()
      const retry = response.headers['retry-after']
      if (status === 429 || (retry && status >= 400)) {
        streamAccess.backoff(this.original.origin, retry)
        if (url.origin !== this.original.origin) streamAccess.backoff(url.origin, retry)
        throw new SubtitleStreamError('视频源限制访问（HTTP ' + status + '），请稍后重试')
      }
      if (status === 200 && this.strongTag && url.href === this.resolved?.href) this.changed()
      if (status === 401 || status === 403) {
        if (!refreshed && url.href !== this.original.href) {
          refreshed = true
          url = this.original
          continue
        }
        if (status === 403) streamAccess.backoff(this.original.origin)
        throw new SubtitleStreamError('视频流访问被拒绝（HTTP ' + status + '），请检查直链授权')
      }
      if (status === 408) throw new SubtitleStreamTimeout('视频流分段读取超时（HTTP 408）')
      if (status >= 500 && status < 600) throw new SubtitleRangeError('视频源暂时不可用（HTTP ' + status + '）')
      if (!redirects.has(status)) {
        throw new SubtitleStreamError(status === 200 || status === 416 ? invalidRange : '视频流请求失败（HTTP ' + status + '）')
      }
      if (!response.headers.location) break
      url = new URL(playbackStreamUrl(new URL(response.headers.location, url).href))
    }
    throw new SubtitleStreamError('视频流重定向无效')
  }

  private changed(): never {
    this.invalid = true
    this.blocks.clear()
    this.used = 0
    throw new SubtitleStreamError(changed)
  }

  private async download(start: number, end: number, signal: AbortSignal, sampling = false): Promise<Buffer> {
    if (this.invalid) throw new SubtitleStreamError(changed)
    const { response, url, refreshed } = await this.request(start, end, signal)
    try {
      const headers = response.headers
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(headers['content-range'] ?? '')
      const size = Number(range?.[3]), last = Number(range?.[2])
      if (!range || !Number.isSafeInteger(size) || Number(range[1]) !== start ||
          !Number.isSafeInteger(last) || last < start || last > end || last >= size ||
          (headers['content-encoding'] && headers['content-encoding'] !== 'identity')) {
        throw new SubtitleStreamError(invalidRange)
      }
      const validator = headers.etag || headers['last-modified']
      if (this.length && (size !== this.length || this.validator !== validator)) this.changed()
      const previous = this.resolved
      const redirected = previous && (refreshed || previous.href !== url.href)
      if (sampling && last !== end) throw new SubtitleStreamError(invalidRange)
      // A server may return fewer bytes, but must not turn one large read into thousands of GETs.
      if (last < end && last - start + 1 < 8192) {
        if (++this.shortResponses >= 3) {
          streamAccess.backoff(this.original.origin)
          throw new SubtitleStreamError('视频源连续返回过小的分段，已暂停读取')
        }
      } else if (!sampling) this.shortResponses = 0
      const bytes = Buffer.allocUnsafe(last - start + 1)
      let offset = 0
      for await (const chunk of response as AsyncIterable<Buffer>) {
        if (chunk.length > bytes.length - offset) throw new SubtitleStreamError(invalidRange)
        offset += chunk.copy(bytes, offset)
      }
      signal.throwIfAborted()
      if (offset !== bytes.length) throw new SubtitleRangeError('视频流分段读取不完整')
      this.length = size
      this.validator = validator
      this.strongTag = headers.etag && /^"[^"]+"$/.test(headers.etag) ? headers.etag : undefined
      this.resolved = url
      if (!sampling && !this.strongTag && redirected) {
        try { await this.sample(signal) }
        catch (error) {
          // A cancelled refresh cannot authorize subsequent reads from the new target.
          this.resolved = previous
          throw error
        }
      }
      return bytes
    } finally { response.destroy() }
  }

  // Last-Modified and weak tags cannot identify a byte representation alone.
  private async sample(signal: AbortSignal): Promise<void> {
    const length = 4096
    const hash = createHash('sha256')
    const positions = this.length <= length * 3 ? [0] : [0, Math.floor((this.length - length) / 2), this.length - length]
    const previous = this.resolved
    try {
      for (const start of positions) {
        const end = positions.length === 1 ? this.length - 1 : start + length - 1
        hash.update(await this.download(start, end, signal, true))
      }
    } catch (error) {
      this.resolved = previous
      throw error
    }
    const value = hash.digest('hex')
    if (this.fingerprint && value !== this.fingerprint) this.changed()
    this.fingerprint = value
  }

  async verify(signal: AbortSignal): Promise<void> {
    if (this.invalid) throw new SubtitleStreamError(changed)
    if (!this.fingerprint) return
    const active = AbortSignal.any([signal, this.shutdown.signal, AbortSignal.timeout(30000)])
    try { await streamAccess.run(this.original.href, this.priority, active, () => this.sample(active)) }
    catch (error) { throw streamError(error, active) }
  }

  async check(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.shutdown.signal.throwIfAborted()
    if (this.invalid) throw new SubtitleStreamError(changed)
    if (this.strongTag || this.fingerprint) return
    const active = AbortSignal.any([signal, this.shutdown.signal, AbortSignal.timeout(30000)])
    try {
      await streamAccess.run(this.original.href, this.priority, active, async () => {
        active.throwIfAborted()
        if (!this.length) await this.download(1, 1, active)
        if (!this.strongTag && !this.fingerprint) await this.sample(active)
      })
    } catch (error) { throw streamError(error, active) }
  }

  private cached(start: number, end: number): Buffer | undefined {
    for (const block of this.blocks) {
      const offset = start - block.start
      if (offset < 0 || offset >= block.bytes.length) continue
      this.blocks.delete(block)
      this.blocks.add(block)
      return block.bytes.subarray(offset, end - block.start + 1)
    }
  }

  async read(start: number, end: number, signal: AbortSignal): Promise<Buffer> {
    const active = AbortSignal.any([signal, this.shutdown.signal])
    active.throwIfAborted()
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end >= this.length) {
      throw new SubtitleStreamError(invalidRange)
    }
    if (this.invalid) throw new SubtitleStreamError(changed)
    // A seek back to cached metadata need not wait for an unrelated download.
    const hit = this.cached(start, end)
    if (hit) return hit
    return streamAccess.run(this.original.href, this.priority, active, async () => {
      active.throwIfAborted()
      if (this.invalid) throw new SubtitleStreamError(changed)
      const filled = this.cached(start, end)
      if (filled) return filled
      let last = Math.min(end, start + 2 * MiB - 1)
      for (const block of this.blocks) {
        if (block.start > start) last = Math.min(last, block.start - 1)
      }
      const bytes = await this.download(start, last, active)
      active.throwIfAborted()
      this.blocks.add({ start, bytes })
      this.used += bytes.length
      // Retain the header and tail index across successive FFmpeg launches.
      for (const block of this.blocks) {
        if (this.used <= cacheLimit && this.blocks.size <= 256) break
        if ((block.start === 0 || block.start + block.bytes.length === this.length) && this.blocks.size > 2) continue
        this.blocks.delete(block)
        this.used -= block.bytes.length
      }
      return bytes
    })
  }
}

export async function readStreamRevision(locator: string, signal: AbortSignal): Promise<string> {
  const source = new StrmSubtitleSource(locator)
  try {
    await source.check(signal)
    return source.revision
  } finally { source.close() }
}
