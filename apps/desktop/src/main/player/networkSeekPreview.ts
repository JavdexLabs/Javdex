import { withStrmSubtitleInput } from './aiSubtitles/strmSubtitleInput'
import { StrmSubtitleSource } from './aiSubtitles/strmSubtitleSource'
import { streamAccess } from './streamAccess'
import type { PreviewDecoder } from './seekPreview'

/** Reuse bounded ranges, never a live network decoder. A paused decoder can keep downloading. */
export function createNetworkSeekPreview(locator: string, open: (input: string) => PreviewDecoder): PreviewDecoder {
  const lifetime = new AbortController()
  const origin = new URL(locator).origin
  let requests = 0, bytes = 0
  const source = new StrmSubtitleSource(locator, 'background', size => {
    // Count redirects and short responses too. A failed preview never falls back to a full GET.
    requests++
    bytes += size
    if (requests > 16 || bytes > 8 * 1024 * 1024) throw new Error('预览读取超出限制')
  })
  return {
    async read(command, thumbnail, deadline) {
      streamAccess.check(origin)
      requests = bytes = 0
      const signal = AbortSignal.any([lifetime.signal, deadline ?? AbortSignal.timeout(4000)])
      return withStrmSubtitleInput(source, signal, async input => {
        const worker = open(input)
        const close = () => worker.close()
        signal.addEventListener('abort', close, { once: true })
        try { return await worker.read(command, thumbnail) }
        finally {
          signal.removeEventListener('abort', close)
          if (!signal.aborted) close()
        }
      }, 512 * 1024)
    },
    close() { lifetime.abort(); source.close() }
  }
}

/** Keep one scoped range relay alive only for the first pass of a silent note preview. */
export function createNetworkMotionPreview(locator: string, open: (input: string) => PreviewDecoder): PreviewDecoder {
  const lifetime = new AbortController()
  const { signal } = lifetime
  let requests = 0, bytes = 0
  const source = new StrmSubtitleSource(locator, 'background', size => {
    bytes += size
    if (++requests > 64 || bytes > 24 * 1024 * 1024) throw new Error('预览读取超出限制')
  })
  let worker: PreviewDecoder | undefined
  function close() {
    if (signal.aborted) return
    lifetime.abort()
    worker?.close()
    source.close()
  }
  const ready = new Promise<PreviewDecoder>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    void withStrmSubtitleInput(source, signal, async input => {
      signal.throwIfAborted()
      worker = open(input)
      resolve(worker)
      await new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true }))
    }, 512 * 1024).catch(error => { reject(error); close() })
  })
  return {
    async read(command, thumbnail) {
      const client = await ready
      signal.throwIfAborted()
      return client.read(command, thumbnail, signal)
    },
    close
  }
}
