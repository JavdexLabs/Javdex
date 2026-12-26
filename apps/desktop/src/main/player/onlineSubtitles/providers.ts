import { load } from 'cheerio'
import { assertPublicHttpUrl } from '@library/net/publicHttpUrl'
import { MANAGE_SUBTITLE_MAX_BYTES } from '@shared/protocol/subtitles'
import type { NetworkProxyRoute } from '@shared/networkProxy'
import { subtitleLanguages, type SubtitleFormat, type SubtitleLanguage, type SubtitleProvider, type SubtitleVariant } from '@shared/desktop/onlineSubtitles'

export interface FileOffer extends Omit<SubtitleVariant, 'id'> {
  url: string
  suffix: string
}
export interface SearchHit {
  name: string
  duration: number | null
  detail?: string
  file?: FileOffer
}

const cat = 'https://www.subtitlecat.com'
const thunder = 'https://api-shoulei-ssl.xunlei.com'
class ProviderError extends Error {}
const invalid = () => new ProviderError('来源暂不可用或返回格式已变化，请稍后重试')
const oversized = () => new ProviderError('字幕超过 4 MiB，无法下载')
const displayNames = new Intl.DisplayNames('zh-CN', { type: 'language', fallback: 'none' })
const suffixes = new Set(['ko', 'fr', 'de', 'es', 'ru'])

function language(value: string): { language: SubtitleLanguage; label: string; suffix: string } {
  const v = value.trim().toLowerCase()
  const key = /^(简体中文|简体|简中|chs|zh-cn|zh-hans)$/.test(v) ? 'zh-CN'
    : /^(繁体中文|繁体|繁中|cht|zh-tw|zh-hant)$/.test(v) ? 'zh-TW'
      : /^(日语|日文|ja|jpn|jp)$/.test(v) ? 'ja' : /^(英语|英文|en|eng)$/.test(v) ? 'en' : 'other'
  if (key !== 'other') return { language: key, label: subtitleLanguages[key], suffix: key }
  const label = /^[a-z]{2,3}(-(?:[a-z]{2}|[a-z]{4}))?$/.test(v) ? displayNames.of(v) : undefined
  return { language: key, label: label || value.trim().slice(0, 24) || '未知语言', suffix: suffixes.has(v) ? v : '' }
}

function describeLanguages(values: string[]): Pick<FileOffer, 'languages' | 'label' | 'suffix'> {
  const items = (values.length ? values : ['']).map(language)
  const preferred = items.find(v => v.language === 'zh-CN') ?? items.find(v => v.language === 'zh-TW') ?? items[0]
  return {
    languages: [...new Set(items.map(item => item.language))],
    label: [...new Set(items.map(item => item.label))].join(' / '),
    suffix: preferred.suffix
  }
}

// Only accept the exact public origins and resource paths used by the corresponding provider.
function allowed(provider: SubtitleProvider, url: URL, kind: 'search' | 'detail' | 'file'): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.href.length > 4096) return false
  if (provider === 'xunlei') {
    return kind === 'search' ? url.origin === thunder && url.pathname === '/oracle/subtitle'
      : kind === 'file' && url.origin === 'https://subtitle.v.geilijiasu.com' && /\.(srt|ass)$/i.test(url.pathname)
  }
  return (url.origin === cat || url.origin === 'https://subtitlecat.com') && (kind === 'search'
    ? url.pathname === '/index.php'
    : /^\/subs\/\d+\/[^/]+$/.test(url.pathname) && (kind === 'detail' ? /\.html$/i : /\.(srt|ass)$/i).test(url.pathname))
}

function link(provider: SubtitleProvider, href: unknown, kind: 'detail' | 'file'): string | undefined {
  if (typeof href !== 'string') return
  try {
    const url = new URL(href, provider === 'subtitlecat' ? cat : undefined)
    if (allowed(provider, url, kind)) return url.href
  } catch { /* Ignore unusable candidates. */ }
}

export function parseThunder(text: string): SearchHit[] {
  let data
  try { data = JSON.parse(text) } catch { throw invalid() }
  if (data?.code !== 0 || !Array.isArray(data.data)) throw invalid()
  const hits: SearchHit[] = []
  const seen = new Set<string>()
  for (const item of data.data) {
    const url = link('xunlei', item?.url, 'file')
    if (!url || typeof item.name !== 'string' || !item.name.trim() || seen.has(url)) continue
    const format = new URL(url).pathname.split('.').at(-1)!.toLowerCase() as SubtitleFormat
    const languages = Array.isArray(item.languages) ? (item.languages as unknown[]).slice(0, 16).filter((v): v is string => typeof v === 'string') : []
    const file = { url, format, ...describeLanguages(languages) }
    seen.add(url)
    hits.push({ name: item.name.trim().slice(0, 512), file,
      duration: Number.isFinite(item.duration) && item.duration > 0 ? item.duration / 1000 : null })
    if (hits.length >= 200) break
  }
  if (!hits.length && data.data.length) throw invalid()
  return hits
}

export function parseCat(text: string): SearchHit[] {
  const $ = load(text)
  const hits = new Map<string, SearchHit>()
  for (const anchor of $('table.sub-table tr td a[href]').toArray()) {
    const detail = link('subtitlecat', $(anchor).attr('href'), 'detail')
    const name = $(anchor).text().trim().slice(0, 512)
    if (detail && name) hits.set(detail, { name, duration: null, detail })
    if (hits.size >= 200) break
  }
  if (!hits.size && !$('.nores').length) throw invalid()
  return [...hits.values()]
}

export function parseCatLanguages(text: string): FileOffer[] {
  const $ = load(text)
  const files = new Map<string, FileOffer>()
  for (const anchor of $('a[id^="download_"][href]').toArray()) {
    const url = link('subtitlecat', $(anchor).attr('href'), 'file')
    const code = $(anchor).attr('id')!.slice('download_'.length)
    if (!url || !/^[a-z]{2,3}(-(?:[a-z]{2}|[a-z]{4}))?$/i.test(code)) continue
    const format = new URL(url).pathname.toLowerCase().endsWith('.ass') ? 'ass' : 'srt'
    files.set(url, { url, format, ...describeLanguages([code]) })
    if (files.size >= 256) break
  }
  if (!files.size && !$('button[onclick*="translate_from_server_folder"]').length) throw invalid()
  const rank = (file: FileOffer) => file.languages.includes('zh-CN') ? 0 : file.languages.includes('zh-TW') ? 1 : 2
  return [...files.values()].sort((a, b) => rank(a) - rank(b))
}

interface SubtitleNetwork {
  route(): NetworkProxyRoute
  systemProxies(url: URL): Promise<string[]>
  fetch(url: URL, init: RequestInit, route: NetworkProxyRoute): Promise<Response>
}

export function createSubtitleProviders(network: SubtitleNetwork, check = assertPublicHttpUrl) {
  async function checkRoute(url: URL, route: NetworkProxyRoute, signal: AbortSignal) {
    // Proxy-only routes delegate name resolution to the proxy. Validate every
    // route which can connect directly, including a system DIRECT fallback.
    if (route.mode === 'manual') return
    const direct = async () => {
      if (route.mode === 'system') {
        const proxies = await network.systemProxies(url)
        signal.throwIfAborted()
        if (proxies.length && proxies.every(Boolean)) return
      }
      await check(url.href)
    }
    // OS proxy lookup and DNS do not accept an AbortSignal.
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      void direct().then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
  }
  async function read(provider: SubtitleProvider, kind: 'search' | 'detail' | 'file', raw: string, signal: AbortSignal) {
    const timeout = AbortSignal.timeout(kind === 'file' ? 30000 : 15000)
    const active = AbortSignal.any([signal, timeout])
    const limit = kind === 'file' ? MANAGE_SUBTITLE_MAX_BYTES : 2 * 1024 * 1024
    const url = new URL(raw)
    if (!allowed(provider, url, kind)) throw invalid()
    let response: Response | undefined
    try {
      // No browser cookies, redirect following, referrer or ambient credentials.
      active.throwIfAborted()
      const route = network.route()
      await checkRoute(url, route, active)
      active.throwIfAborted()
      response = await network.fetch(url, { signal: active, credentials: 'omit', redirect: 'error' }, route)
      if (response.status !== 200 || !response.body) throw invalid()
      if (Number(response.headers.get('content-length')) > limit) throw kind === 'file' ? oversized() : invalid()
      const reader = response.body.getReader()
      let size = 0
      const chunks: Uint8Array[] = []
      try {
        while (true) {
          const { value, done } = await reader.read()
          active.throwIfAborted()
          if (done) break
          size += value.length
          if (size > limit) throw kind === 'file' ? oversized() : invalid()
          chunks.push(value)
        }
        return Buffer.concat(chunks, size)
      } finally { reader.releaseLock() }
    } catch (error) {
      signal.throwIfAborted()
      if (response?.status === 429) throw new Error('请求过于频繁，请稍后重试')
      if (timeout.aborted) throw new Error('连接超时，请检查网络或代理')
      if (error instanceof ProviderError) throw error
      throw new Error('连接失败，请检查网络或代理')
    } finally {
      void response?.body?.cancel().catch(() => {})
    }
  }
  return {
    async search(provider: SubtitleProvider, keyword: string, signal: AbortSignal) {
      const endpoint = provider === 'xunlei' ? thunder + '/oracle/subtitle?name=' : cat + '/index.php?search='
      const bytes = await read(provider, 'search', endpoint + encodeURIComponent(keyword), signal)
      return provider === 'xunlei' ? parseThunder(bytes.toString()) : parseCat(bytes.toString())
    },
    async languages(detail: string, signal: AbortSignal) {
      return parseCatLanguages((await read('subtitlecat', 'detail', detail, signal)).toString())
    },
    download: (provider: SubtitleProvider, file: FileOffer, signal: AbortSignal) => read(provider, 'file', file.url, signal)
  }
}
