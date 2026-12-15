import { isAscii } from 'node:buffer'
import type { Stats } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { normalizeSubtitlePath as normalize } from './aiSubtitles/subtitleFiles'
import { subtitleEncoding, subtitleSampleBytes } from './subtitleEncoding'

export const maxLocalSubtitleBytes = 32 * 1024 * 1024
const revision = (stat: Stats): string => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')

// Probe the first block containing non-ASCII text. Only legacy files need a
// private copy. Stream their remaining bytes so a large ASS cannot block playback.
async function convert(file: string, input: FileHandle, stat: Stats, signal: AbortSignal): Promise<string> {
  let directory: string | undefined
  try {
    if (!stat.isFile() || stat.size > maxLocalSubtitleBytes) throw new Error('字幕文件不可用或超过 32 MiB')
    const block = Buffer.allocUnsafe(Math.min(stat.size, 64 * 1024))
    for (let offset = 0; offset < stat.size;) {
      signal.throwIfAborted()
      const { bytesRead } = await input.read(block, 0, Math.min(block.length, stat.size - offset), offset)
      if (!bytesRead) throw new Error('字幕文件已变化')
      offset += bytesRead
      const bytes = block.subarray(0, bytesRead)
      if (isAscii(bytes)) continue
      // A long ASCII header may leave only the first byte of the dialogue in this block.
      if (offset < stat.size && bytesRead > subtitleSampleBytes && isAscii(bytes.subarray(0, bytesRead - subtitleSampleBytes))) {
        offset -= subtitleSampleBytes
        continue
      }
      const encoding = subtitleEncoding(bytes, file, offset < stat.size)
      if (!encoding) return file
      const decoder = new TextDecoder(encoding, { fatal: true })
      directory = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-subtitle-'))
      const copy = path.join(directory, path.basename(file))
      const output = await fs.open(copy, 'wx', 0o600)
      try {
        // Start again at byte zero to preserve all timestamps, ASS styles and headers.
        for (let pos = 0; pos < stat.size;) {
          signal.throwIfAborted()
          const part = await input.read(block, 0, Math.min(block.length, stat.size - pos), pos)
          if (!part.bytesRead) throw new Error('字幕文件已变化')
          pos += part.bytesRead
          const text = decoder.decode(block.subarray(0, part.bytesRead), { stream: pos < stat.size })
          await output.writeFile(text)
        }
      } finally { await output.close() }
      if (revision(await fs.stat(file)) !== revision(stat)) throw new Error('字幕文件已变化')
      directory = undefined
      return copy
    }
    return file
  } catch (error) {
    // A malformed tail must not publish a partial or lossy conversion.
    if ((error as NodeJS.ErrnoException).code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return file
    throw error
  } finally {
    if (directory) await fs.rm(directory, { recursive: true, force: true })
  }
}

/** The player sees the copy. Selection, management and AI ownership always use the original. */
export function createSubtitlePlaybackFiles() {
  const lifetime = new AbortController()
  const pending = new Map<string, Promise<string>>()
  const copies = new Map<string, string>()
  const originals = new Map<string, string>()
  const revisions = new Map<string, string>()
  async function prepareFile(file: string, key: string): Promise<string> {
    const input = await fs.open(file, 'r')
    try {
      const stat = await input.stat()
      const result = await convert(file, input, stat, lifetime.signal)
      revisions.set(key, revision(stat))
      if (result !== file) {
        copies.set(key, result)
        originals.set(normalize(result), file)
      }
      return result
    } finally { await input.close() }
  }
  return {
    original(file: string): string { return originals.get(normalize(file)) ?? file },
    playbackPath(file: string): string { return copies.get(normalize(file)) ?? file },
    async changed(file: string): Promise<boolean> {
      const previous = revisions.get(normalize(file))
      return previous !== undefined && previous !== revision(await fs.stat(file))
    },
    prepare(file: string): Promise<string> {
      const key = normalize(file)
      const existing = pending.get(key)
      if (existing) return existing
      const copy = copies.get(key)
      if (copy) return Promise.resolve(copy)
      const task = prepareFile(file, key).finally(() => { pending.delete(key) })
      pending.set(key, task)
      return task
    },
    async forget(file: string): Promise<void> {
      const key = normalize(file)
      await pending.get(key)?.catch(() => {})
      revisions.delete(key)
      const copy = copies.get(key)
      if (!copy) return
      copies.delete(key)
      originals.delete(normalize(copy))
      await fs.rm(path.dirname(copy), { recursive: true, force: true }).catch(() => {})
    },
    async close(): Promise<void> {
      lifetime.abort()
      await Promise.allSettled(pending.values())
      await Promise.allSettled([...copies.values()].map(copy => fs.rm(path.dirname(copy), { recursive: true, force: true })))
      originals.clear()
      copies.clear()
      revisions.clear()
    }
  }
}
