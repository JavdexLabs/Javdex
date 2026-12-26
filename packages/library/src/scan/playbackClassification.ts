import type { PlaybackPlan, PlaybackVersion } from '@shared/playbackVersions'
import { videoResourceStem } from '@shared/videoResourceLinks'
import {
  DEFAULT_EDITION_RECOGNITION, DEFAULT_UNCENSORED_PREFIXES, dateStudioNames, editionTokenSeparator,
  type EditionRecognition, type OriginalRecognition
} from '@shared/editionRecognition'

// Keep the studio in date-based IDs. Different platforms reuse the same date and serial.
const studio = [...dateStudioNames.keys()].join('|')
const dateCode = new RegExp('\\b(?:(' + studio + ')-)?(\\d{6})-(\\d{2,4})(?:-(' + studio + '))?\\b', 'g')

function validDate(value: string): boolean {
  const month = Number(value.slice(0, 2))
  const day = Number(value.slice(2, 4))
  const year = 2000 + Number(value.slice(4))
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
}

// FC2 identifies a platform, not the original release status.
export function fc2Code(value: string): string | null {
  const match = /(?:^|[^a-z0-9])FC2[._\s-]*(?:PPV[._\s-]*)?(\d{5,8})(?![a-z0-9])/i.exec(value)
  return match ? 'FC2-' + match[1] : null
}

/** Shared by filename extraction and classification of manually supplied codes. */
export function uncensoredCode(value: string): string | null {
  const name = value.toUpperCase().replace(/[._\s-]+/g, '-')
  for (const [, prefix, date, serial, suffix] of name.matchAll(dateCode)) {
    const tag = dateStudioNames.get(prefix ?? suffix)
    if (!tag || (suffix && dateStudioNames.get(suffix) !== tag) || !validDate(date)) continue
    const expectedLength = tag === '10MU' ? 2 : 3
    if (serial.length !== expectedLength && !(tag === 'MURAMURA' && serial.length === 4)) continue
    return date + '_' + serial + '-' + tag
  }
  const heyzo = /\bHEYZO-?(?:(?:HD|FHD|SD)-)?(\d{3,5})\b/.exec(name)
  if (heyzo) return 'HEYZO-' + heyzo[1]
  const tokyo = /\bTOKYO-?HOT-(N\d{4}|CZ\d{3,4})\b/.exec(name)
  if (tokyo) return 'TOKYO-HOT-' + tokyo[1]
  return /\b(?:SMDV?|CWP(?:BD)?)-\d{2,5}\b/.exec(name)?.[0] ?? null
}

export function originalForCode(
  code: string, { enabled, prefixes }: OriginalRecognition = { enabled: true, prefixes: DEFAULT_UNCENSORED_PREFIXES }
): PlaybackPlan['original'] {
  if (!enabled || !code.trim() || fc2Code(code)) return null
  // Recognition is configurable, extraction is stable even when a built-in studio is removed.
  const known = uncensoredCode(code)
  if (known) {
    const split = known.lastIndexOf('-')
    const tag = /^\d{6}_/.test(known) ? known.slice(split + 1) : known.slice(0, split)
    return prefixes.includes(tag) ? 'uncensored' : 'censored'
  }
  // Custom prefixes match only a complete code prefix. Never relax the stricter built-in formats.
  const name = code.trim().toUpperCase().replace(/[._\s-]+/g, '-')
  const prefix = /^([A-Z0-9]+(?:-[A-Z0-9]+)*?)-[A-Z]{0,3}\d{2,5}[A-Z]?(?:-|$)/.exec(name)?.[1]
  return prefix && !DEFAULT_UNCENSORED_PREFIXES.includes(prefix) && prefixes.includes(prefix)
    ? 'uncensored' : 'censored'
}

export function editionForFile(
  original: PlaybackPlan['original'], file: string, rules: EditionRecognition = DEFAULT_EDITION_RECOGNITION
): PlaybackVersion['edition'] {
  if (!original) return null
  if (original === 'uncensored') return 'original'
  if (!rules.enabled) return null
  // Catalog backups can move between Windows and POSIX hosts.
  const name = file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1)
  const tokens = videoResourceStem(name).toUpperCase().split(editionTokenSeparator).filter(Boolean)
  let edition: PlaybackVersion['edition'] = rules.unmatched === 'original' ? 'original' : null
  // A studio code such as UC-123 or LEAK-123 must not act as its own version marker.
  const hasCode = /^[A-Z][A-Z0-9]{0,5}$/.test(tokens[0] ?? '') && /^\d{2,5}[A-Z]?$/.test(tokens[1] ?? '')
  for (let i = hasCode ? 2 : 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (rules.leakedTags.includes(token)) return 'leaked'
    if (rules.decensoredTags.includes(token)) edition = 'decensored'
  }
  return edition
}

export function editionForLink(
  original: PlaybackPlan['original'], kind: string, locator: string, displayName: string | null,
  rules: EditionRecognition = DEFAULT_EDITION_RECOGNITION
): PlaybackVersion['edition'] {
  const displayEdition = editionForFile(original, displayName ?? '', rules)
  if (displayEdition === 'leaked' || original !== 'censored' || !rules.enabled) return displayEdition
  if (kind === 'direct') {
    try {
      const path = new URL(locator).pathname
      const file = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1))
      const edition = editionForFile(original, file, rules)
      if (edition === 'leaked' || edition === 'decensored') return edition
    } catch {
      // Legacy links can be malformed. Do not inspect hosts, query strings or fragments.
    }
  }
  return displayEdition
}

export function discMarker(name: string): RegExpExecArray | null {
  return /(?:^|[ ._-])(?:cd|part|disc)[ ._-]*0*([1-9]\d{0,2})(?=$|[ ._-])/i.exec(name)
}
