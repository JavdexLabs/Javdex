import { isUtf8 } from 'node:buffer'
import path from 'node:path'

type LegacyEncoding = 'gb18030' | 'big5' | 'shift_jis'
const encodings: LegacyEncoding[] = ['gb18030', 'big5', 'shift_jis']
export const subtitleSampleBytes = 16 * 1024
let words: Intl.Segmenter | undefined

// Many valid Big5 and Shift-JIS sequences also decode as GB18030. Prefer
// contiguous words over isolated ideographs, private use glyphs and half-width
// fragments. Bound dictionary work independently of the subtitle file size.
function languageScore(text: string, encoding: LegacyEncoding, hint?: LegacyEncoding): number {
  const sample = text.replace(/[\x00-\x7f]+/g, ' ').slice(0, 1024)
  const runs = sample.match(/[\p{Script=Han}\u3041-\u3096\u30a1-\u30faー]+/gu) ?? []
  // A Western accent plus the next letter can form a valid CJK byte pair.
  // Require stronger evidence when the decoded line still contains Latin words.
  if (!runs.length) return -Infinity
  if (!hint && !runs.some(run => run.length >= 3)) {
    const standalone = text.match(/(?<![A-Za-z])[\p{Script=Han}\u3041-\u3096\u30a1-\u30faー]+(?![A-Za-z])/gu) ?? []
    const minimum = /[A-Za-z]{2}/.test(text) ? 2 : 1
    if (!standalone.some(run => run.length >= minimum)) return -Infinity
  }
  let score = encoding === hint ? 2 : 0
  if (encoding === 'shift_jis' && /[\u3041-\u3096\u30a1-\u30fa]/u.test(sample)) score++
  score += sample.match(/[，。！？、]/gu)?.length ?? 0
  score -= (sample.match(/[\p{Co}\uff61-\uff9f]/gu)?.length ?? 0) * 2
  words ??= new Intl.Segmenter('zh', { granularity: 'word' })
  for (const run of runs) {
    score += run.length
    if (run.length < 2) continue
    for (const { segment } of words.segment(run)) {
      if (segment.length > 1) score += segment.length * 2
    }
  }
  return score
}

/** Leave Unicode, including BOM-marked input, to libmpv. Never force a codepage globally. */
export function subtitleEncoding(bytes: Uint8Array, file: string, partial = false): LegacyEncoding | undefined {
  if (bytes.includes(0) || (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)
    || (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) || isUtf8(bytes)) return
  if (partial) {
    // The probe can end inside a valid UTF-8 character.
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true }); return } catch { /* legacy text */ }
  }
  const name = path.basename(file)
  const hint = /[._-](cht|zh[-_]?(tw|hk|hant)|big5)\b/i.test(name) ? 'big5'
    : /[._-](ja|jp|jpn|sjis)\b/i.test(name) ? 'shift_jis'
      : /[._-](chs|zh|chi|zho|gbk)\b/i.test(name) ? 'gb18030' : undefined
  const start = Math.max(0, bytes.findIndex(byte => byte >= 0x80) - 1)
  const sample = bytes.subarray(start, start + subtitleSampleBytes)
  let best: LegacyEncoding | undefined, high = 0
  // GB18030 covers GBK and wins ties for ambiguous Chinese text.
  for (const encoding of encodings) {
    let decoded: string
    try {
      decoded = new TextDecoder(encoding, { fatal: true }).decode(sample, { stream: partial || start + sample.length < bytes.length })
    } catch { continue }
    const score = languageScore(decoded, encoding, hint)
    if (score > high) { best = encoding; high = score }
  }
  return best
}

export function remoteSubtitleContent(content: string | Uint8Array, file: string): string | Uint8Array {
  if (typeof content === 'string') return content
  const encoding = subtitleEncoding(content, file)
  if (!encoding) return content
  try { return new TextDecoder(encoding, { fatal: true }).decode(content) }
  catch { return content }
}
