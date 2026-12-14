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
