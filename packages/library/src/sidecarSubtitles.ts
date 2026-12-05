import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { SubtitleOutput, SubtitleOutputs } from '@shared/desktop/subtitleTasks'
import { isVideoFile } from './scan/codeParser'
import { isStrmFile } from './scan/strmParser'

/** Only exact media stems and known qualifiers. Never match another disc/cut. */
export function matchesSubtitle(video: string, subtitle: string): boolean {
  if (!['.srt', '.ass'].includes(path.extname(subtitle).toLowerCase())) return false
  const stem = path.parse(video).name.normalize('NFC')
  const name = path.parse(subtitle).name.normalize('NFC')
  const normalize = (value: string): string => process.platform === 'win32' ? value.toLowerCase() : value
  if (normalize(stem) === normalize(name)) return true
  if (!normalize(name).startsWith(`${normalize(stem)}.`)) return false
  return name.slice(stem.length + 1).split('.').every(value => /^(zh(?:-cn|-tw|-hans|-hant|-ja)?|chs|cht|chi|zho|ja|jpn|en|eng|ko|kor|fr|fra|de|deu|es|spa|ru|rus|ai|forced|sdh|default|external-[a-f\d]{12})$/i.test(value))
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

export function subtitleOutputPath(video: string, output: SubtitleOutput): string {
  return path.join(path.dirname(video), `${path.parse(video).name}.${output === 'bilingual' ? 'zh-ja' : 'ja'}.ai.ass`)
}

export async function assertUniqueSubtitleStem(video: string): Promise<void> {
  const leaf = (name: string): string => process.platform === 'win32' ? name.toLowerCase() : name
  const stem = leaf(path.parse(video).name).normalize('NFC')
  const entries = await fs.readdir(path.dirname(video), { withFileTypes: true })
  if (entries.some(entry => !entry.isDirectory() && leaf(entry.name) !== leaf(path.basename(video)) &&
      (isVideoFile(entry.name) || isStrmFile(entry.name)) && leaf(path.parse(entry.name).name).normalize('NFC') === stem)) {
    throw new Error('同目录有同名的多个片源，无法确定字幕归属')
  }
}

export async function inspectSubtitleOutput(filename: string): Promise<{ name: string; revision: string | null } | null> {
  try {
    const stat = await fs.lstat(filename, { bigint: true })
    const revision = stat.isFile() ? createHash('sha256').update(JSON.stringify([
      filename, ...[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)
    ])).digest('hex') : null
    return { name: path.basename(filename), revision }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function inspectSubtitleOutputs(video: string): Promise<SubtitleOutputs> {
  const files: SubtitleOutputs = {}
  for (const output of ['bilingual', 'japanese'] as const) {
    const file = await inspectSubtitleOutput(subtitleOutputPath(video, output))
    if (file) files[output] = file
  }
  return files
}

/** Publish a complete file atomically. An ordinary save never replaces an existing sidecar. */
export async function publishSubtitleFile(filename: string, content: string | Uint8Array, replace: boolean | string = false,
  validate?: () => void | Promise<void>): Promise<void> {
  const temporary = path.join(path.dirname(filename), `.javdex-subtitle-${randomUUID()}.tmp`)
  try {
    const handle = await fs.open(temporary, 'wx', 0o600)
    try { await handle.writeFile(content, 'utf8'); await handle.sync() } finally { await handle.close() }
    if (validate) await validate()
    if (typeof replace === 'string' && (await inspectSubtitleOutput(filename))?.revision !== replace) {
      throw new Error('原字幕已变化，请另存或在保存对话框中确认替换')
    }
    if (replace) await fs.rename(temporary, filename)
    else await fs.link(temporary, filename)
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
}
