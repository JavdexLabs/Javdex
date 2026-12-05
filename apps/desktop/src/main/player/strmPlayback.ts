import { PlaybackFailure } from './playbackFailure'

export function strmPlaybackUrl(locator: string): string {
  let url: URL
  try { url = new URL(locator) } catch { throw new PlaybackFailure('strmUrl') }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) {
    throw new PlaybackFailure('strmUrl')
  }
  return url.href
}
