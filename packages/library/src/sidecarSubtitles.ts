import fs from 'node:fs/promises'
import path from 'node:path'

/** Only exact media stems and known qualifiers. Never match another disc/cut. */
export function matchesSubtitle(video: string, subtitle: string): boolean {
  if (!['.srt', '.ass'].includes(path.extname(subtitle).toLowerCase())) return false
  const stem = path.parse(video).name.normalize('NFC')
  const name = path.parse(subtitle).name.normalize('NFC')
  const normalize = (value: string): string => process.platform === 'win32' ? value.toLowerCase() : value
  if (normalize(stem) === normalize(name)) return true
  if (!normalize(name).startsWith(`${normalize(stem)}.`)) return false
  return name.slice(stem.length + 1).split('.').every(value => /^(zh(?:-cn|-tw|-hans|-hant|-ja)?|chs|cht|chi|zho|ja|jpn|en|eng|ko|kor|fr|fra|de|deu|es|spa|ru|rus|ai|forced|sdh|default)$/i.test(value))
}

export async function discoverSubtitleFiles(video: string): Promise<string[]> {
  const directory = path.dirname(video)
  const files: string[] = []
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    // Do not follow a sidecar symlink out of the authorized media directory.
    if (entry.isFile() && matchesSubtitle(path.basename(video), entry.name)) files.push(path.join(directory, entry.name))
  }
  return files.sort((a, b) => a.localeCompare(b))
}
