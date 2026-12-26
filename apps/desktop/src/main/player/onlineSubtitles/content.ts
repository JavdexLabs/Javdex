import { MANAGE_SUBTITLE_MAX_BYTES } from '@shared/protocol/subtitles'
import type { SubtitleFormat } from '@shared/desktop/onlineSubtitles'
import { subtitleEncoding } from '../subtitleEncoding'

function seconds(time: string): number {
  const [h, m, s] = time.replace(',', '.').split(':').map(Number)
  return h * 3600 + m * 60 + s
}

function hasCue(text: string, format: SubtitleFormat): boolean {
  if (format === 'srt') {
    const cue = /^(?:\d+[ \t]*\n)?(\d{1,3}:[0-5]\d:[0-5]\d[,.]\d{1,3})[ \t]*-->[ \t]*(\d{1,3}:[0-5]\d:[0-5]\d[,.]\d{1,3})[^\n]*\n[ \t]*\S/.exec(text)
    return !!cue && seconds(cue[2]) > seconds(cue[1])
  }
  if (!/^\[Script Info\]/i.test(text)) return false
  const events = text.search(/^\[Events\][ \t]*$/im)
  if (events < 0) return false
  const cue = /^Dialogue:[^,\n]*,[ \t]*(\d{1,3}:[0-5]\d:[0-5]\d\.\d{1,3}),[ \t]*(\d{1,3}:[0-5]\d:[0-5]\d\.\d{1,3}),(?:[^,\n]*,){6}[ \t]*\S/im.exec(text.slice(events))
  return !!cue && seconds(cue[2]) > seconds(cue[1])
}

export function validateSubtitle(bytes: Buffer, format: SubtitleFormat, name: string): void {
  if (!bytes.length || bytes.length > MANAGE_SUBTITLE_MAX_BYTES) throw new Error('字幕为空或超过 4 MiB')
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
    : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : subtitleEncoding(bytes, name) ?? 'utf-8'
  let text: string
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n').trim() }
  catch { throw new Error('无法识别字幕编码') }
  if (/[\p{Cc}]/u.test(text.replace(/[\n\t]/g, '')) || /<(?:!doctype|html|head|body|script)\b/i.test(text) || !hasCue(text, format)) {
    throw new Error('文件内容不是有效的 ' + format.toUpperCase() + ' 字幕')
  }
}
