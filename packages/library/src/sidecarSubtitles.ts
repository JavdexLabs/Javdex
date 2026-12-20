import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { SubtitleOutput, SubtitleOutputs } from '@shared/desktop/subtitleTasks'
import { isVideoFile } from './scan/codeParser'
import { isStrmFile } from './scan/strmParser'

const stem = (name: string): string => {
  const value = path.parse(name).name.normalize('NFC')
  return process.platform === 'win32' ? value.toLowerCase() : value
}

/** Only exact media stems and known qualifiers. Never match another disc/cut. */
export function matchesSubtitle(video: string, subtitle: string): boolean {
  if (!['.srt', '.ass'].includes(path.extname(subtitle).toLowerCase())) return false
  const mediaStem = stem(video), name = stem(subtitle)
  if (mediaStem === name) return true
  if (!name.startsWith(`${mediaStem}.`)) return false
  return name.slice(mediaStem.length + 1).split('.').every(value => /^(zh(?:-cn|-tw|-hans|-hant|-ja)?|chs|cht|chi|zho|ja|jpn|en|eng|ko|kor|fr|fra|de|deu|es|spa|ru|rus|ai|forced|sdh|default|external-[a-f\d]{12})$/i.test(value))
}

function subtitleOwner(video: string, entries: Awaited<ReturnType<typeof readDirectory>>) {
  const stems = new Map<string, number>()
  for (const entry of entries) {
    if (entry.isDirectory() || !(isVideoFile(entry.name) || isStrmFile(entry.name))) continue
    const name = stem(entry.name)
    stems.set(name, (stems.get(name) ?? 0) + 1)
  }
  const owner = stem(video)
  return (subtitle: string): boolean => {
    if (!matchesSubtitle(video, subtitle) || (stems.get(owner) ?? 0) > 1) return false
    const name = stem(subtitle)
    // A longer media stem owns its subtitle before a shorter stem can treat it as a qualifier.
    for (let end = name.length; end > owner.length; end = name.lastIndexOf('.', end - 1)) {
      if (stems.has(name.slice(0, end))) return false
    }
    return true
  }
}

function readDirectory(video: string) {
  return fs.readdir(path.dirname(video), { withFileTypes: true })
}

// The marker precedes exclusive creation of the final name and survives process loss.
// All directory consumers, including Jellyfin, must exclude it until publication.
export function subtitlePendingPath(file: string): string {
  const key = createHash('sha256').update(path.basename(file).normalize('NFC').toLowerCase()).digest('hex')
  return path.join(path.dirname(file), `.javdex-subtitle-${key}.pending`)
}

export async function subtitlePending(file: string): Promise<boolean> {
  try { await fs.lstat(subtitlePendingPath(file)); return true }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function discoverSubtitleFiles(video: string): Promise<string[]> {
  const directory = path.dirname(video)
  const entries = await readDirectory(video)
  const ownsSubtitle = subtitleOwner(video, entries)
  const names = new Set(entries.map(entry => entry.name))
  const files: string[] = []
  for (const entry of entries) {
    // Do not follow a sidecar symlink out of the authorized media directory.
    if (!entry.isFile() || !ownsSubtitle(entry.name)) continue
    const file = path.join(directory, entry.name)
    if (!names.has(path.basename(subtitlePendingPath(file)))) files.push(file)
  }
  return files.sort((a, b) => a.localeCompare(b))
}

export function subtitleOutputPath(video: string, output: SubtitleOutput): string {
  return path.join(path.dirname(video), `${path.parse(video).name}.${output === 'bilingual' ? 'zh-ja' : 'ja'}.ai.ass`)
}

export async function assertSubtitleFileOwner(video: string, subtitle: string): Promise<void> {
  if (!subtitleOwner(video, await readDirectory(video))(subtitle)) throw new Error('同目录的多个片源匹配此字幕，无法确定字幕归属')
}

export async function assertUniqueSubtitleStem(video: string): Promise<void> {
  const leaf = (name: string): string => process.platform === 'win32' ? name.toLowerCase() : name
  const owner = stem(video)
  const entries = await fs.readdir(path.dirname(video), { withFileTypes: true })
  if (entries.some(entry => !entry.isDirectory() && leaf(entry.name) !== leaf(path.basename(video)) &&
      (isVideoFile(entry.name) || isStrmFile(entry.name)) && stem(entry.name) === owner)) {
    throw new Error('同目录有同名的多个片源，无法确定字幕归属')
  }
}

export async function inspectSubtitleOutput(filename: string) {
  const output = await inspectSubtitleEntry(filename)
  return output && !(await subtitlePending(filename)) ? output : null
}

export async function inspectSubtitleEntry(filename: string, identity = filename): Promise<{ name: string; revision: string | null } | null> {
  try {
    const stat = await fs.lstat(filename, { bigint: true })
    const revision = stat.isFile() ? createHash('sha256').update(JSON.stringify([
      identity, ...[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)
    ])).digest('hex') : null
    return { name: path.basename(filename), revision }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function inspectSubtitleOutputs(video: string): Promise<SubtitleOutputs> {
  const files: SubtitleOutputs = {}
  const ownsSubtitle = subtitleOwner(video, await readDirectory(video))
  for (const output of ['bilingual', 'japanese'] as const) {
    const filename = subtitleOutputPath(video, output)
    if (!ownsSubtitle(filename)) throw new Error('同目录的多个片源匹配 AI 字幕，无法确定字幕归属')
    const file = await inspectSubtitleOutput(filename)
    if (file) files[output] = file
  }
  return files
}

/** Publish from a synced temporary file. Ordinary saves must never replace a sidecar. */
export async function publishSubtitleFile(filename: string, content: string | Uint8Array, replace: boolean | string = false,
  validate?: () => void | Promise<void>, identity = filename): Promise<void> {
  const temporary = path.join(path.dirname(filename), `.javdex-subtitle-${randomUUID()}.tmp`)
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    try { await handle.writeFile(content, 'utf8'); await handle.sync() } finally { await handle.close() }
    if (validate) await validate()
    if (typeof replace === 'string' && (await inspectSubtitleEntry(filename, identity))?.revision !== replace) {
      throw Object.assign(new Error('原字幕已变化，请另存或在保存对话框中确认替换'), { code: 'ESTALE' })
    }
    if (replace) return await fs.rename(temporary, filename)
    try {
      await fs.link(temporary, filename)
    } catch (error) {
      // Some NAS shares and removable volumes allow new files but not hard links.
      // Keep the no-clobber guarantee even if a file appeared after validation.
      const code = (error as NodeJS.ErrnoException).code
      if (!code || !['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EXDEV'].includes(code)) throw error
      await fs.copyFile(temporary, filename, constants.COPYFILE_EXCL)
    }
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
}
