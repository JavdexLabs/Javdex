import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { discoverSubtitleFiles, subtitlePending } from '@library/sidecarSubtitles'
import type { FileIdentity } from '../http'

const maxSubtitleFiles = 128
const maxSubtitleBytes = 32 * 1024 * 1024
// The first 16 million indexes are reserved for container tracks. The 8 MiB probe cannot describe that many tracks.
const externalIndexStart = 0x0100_0000
export type JellyfinSubtitleFormat = 'srt' | 'ass'
export const subtitleMime: Record<JellyfinSubtitleFormat, string> = { srt: 'application/x-subrip', ass: 'text/x-ssa' }

interface JellyfinSubtitle {
  file: string
  stat: FileIdentity
  revision: string
  format: JellyfinSubtitleFormat
  index: number
  title: string
  language?: string
  isDefault: boolean
  isForced: boolean
  isHearingImpaired: boolean
}

const languageCodes = new Map(Object.entries({
  zh: 'chi', chs: 'chi', cht: 'chi', chi: 'chi', zho: 'chi', ja: 'jpn', jpn: 'jpn', en: 'eng', eng: 'eng',
  ko: 'kor', kor: 'kor', fr: 'fre', fra: 'fre', de: 'ger', deu: 'ger', es: 'spa', spa: 'spa', ru: 'rus', rus: 'rus'
}))

export async function readJellyfinSubtitles(video: string, signal: AbortSignal): Promise<JellyfinSubtitle[]> {
  signal.throwIfAborted()
  const files = await discoverSubtitleFiles(video).catch(() => [])
  signal.throwIfAborted()
  const directory = path.dirname(video)
  const stem = path.parse(video).name.normalize('NFC')
  const candidates = await Promise.all(files.slice(0, maxSubtitleFiles).map(async file => {
    try {
      const stat = await lstat(file)
      if (!stat.isFile() || stat.size > maxSubtitleBytes || await subtitlePending(file)) return null
      const resolved = await realpath(file)
      if (path.relative(directory, path.dirname(resolved)) !== '') return null
      const name = path.basename(file)
      const format = path.extname(file).toLowerCase() === '.srt' ? 'srt' : 'ass'
      const flags = path.parse(name).name.normalize('NFC').slice(stem.length + 1).toLowerCase().split('.')
      const language = flags.map(flag => flag.startsWith('zh-') ? 'chi' : languageCodes.get(flag)).find(Boolean)
      const title = flags.includes('ai') && flags.includes('zh-ja') ? '中日双语（AI）'
        : flags.includes('ai') && flags.includes('ja') ? '日语（AI）' : name
      // Reordering, adding or removing a different file must not change a track's index.
      const index = externalIndexStart + (createHash('sha256').update(name).digest().readUInt32BE() & 0x3fff_ffff)
      const revision = JSON.stringify([file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs])
      return { file: resolved, stat, revision, format, index, title, language,
        isDefault: flags.includes('default'), isForced: flags.includes('forced'), isHearingImpaired: flags.includes('sdh') } satisfies JellyfinSubtitle
    } catch {
      return null
    }
  }))
  signal.throwIfAborted()
  const tracks = new Map<number, JellyfinSubtitle | null>()
  for (const track of candidates) {
    if (track) tracks.set(track.index, tracks.has(track.index) ? null : track)
  }
  return [...tracks.values()].filter(track => track !== null)
}

export function subtitleAssetId(itemId: string, sourceId: string, index: number, format: JellyfinSubtitleFormat): string {
  return `subtitle:${itemId}:${sourceId}:${index}:${format}`
}

export function subtitleDto(subtitle: JellyfinSubtitle, itemId: string, sourceId: string, key: string) {
  return {
    Type: 'Subtitle', Index: subtitle.index, Codec: subtitle.format === 'srt' ? 'subrip' : 'ass',
    Language: subtitle.language, Title: subtitle.title, DisplayTitle: subtitle.title,
    IsDefault: subtitle.isDefault, IsForced: subtitle.isForced, IsHearingImpaired: subtitle.isHearingImpaired,
    IsExternal: true, IsTextSubtitleStream: true, SupportsExternalStream: true, IsExternalUrl: false,
    DeliveryMethod: 'External',
    DeliveryUrl: `/Videos/${itemId}/${sourceId}/Subtitles/${subtitle.index}/0/Stream.${subtitle.format}?ApiKey=${key}`
  }
}
