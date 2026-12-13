import { PlaybackFailure } from './playbackFailure'

export function playbackStreamUrl(locator: string, kind: 'strm' | 'direct' = 'strm'): string {
  const invalid = kind === 'direct' ? 'directUrl' : 'strmUrl'
  let url: URL
  try { url = new URL(locator) } catch { throw new PlaybackFailure(invalid) }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) {
    throw new PlaybackFailure(invalid)
  }
  return url.href
}

/** Private stream readers accept only canonical HTTP(S) locators from the catalog. */
export function isDecoderStream(value: unknown): value is string {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 131072) return false
  try { return playbackStreamUrl(value, 'direct') === value } catch { return false }
}
