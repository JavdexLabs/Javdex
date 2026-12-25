/** Shared by migration, scraping, editing and the desktop link target. */
export function normalizeExternalHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (text.length > 2048 || !/^https?:\/\/[^/?#]/i.test(text) || /[\s\\\p{Cc}]/u.test(text)) return null
  try {
    const url = new URL(text)
    if (url.username || url.password || url.href.length > 2048) return null
    return url.href
  } catch {
    return null
  }
}
