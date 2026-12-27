import { createHash } from 'node:crypto'
import path from 'node:path'
import { assertSubtitleFileOwner, discoverSubtitleFiles, inspectSubtitleEntry, publishSubtitleFile, subtitlePending } from '@library/sidecarSubtitles'
import { isStructuredError } from '@shared/protocol/errors'
import type { OnlineSaveResult } from '@shared/desktop/onlineSubtitles'
import type { PlaybackSource } from '../playbackSource'
import { readSelectedSubtitle, type createSubtitleStorage } from '../aiSubtitles/subtitleStorage'
import type { FileOffer } from './providers'

type Storage = ReturnType<typeof createSubtitleStorage>
export type Destination =
  | { mode: 'remote'; revision: string | undefined }
  | { mode: 'local'; file: string; revision?: string }

export async function destination(storage: Storage, source: PlaybackSource, remote: boolean): Promise<Destination> {
  if (!remote) return { mode: 'local', ...await storage.localAnchor(source) }
  try { return { mode: 'remote', revision: (await storage.listManaged(source))?.anchorRevision } }
  catch (error) {
    if (isStructuredError(error) && error.code === 'UNSUPPORTED_CAPABILITY') return { mode: 'remote', revision: undefined }
    throw error
  }
}

export function subtitleName(media: string, file: FileOffer, duplicate?: Buffer): string {
  const stem = path.parse(media).name
  const suffix = file.suffix ? '.' + file.suffix : ''
  const hash = duplicate ? '.external-' + createHash('sha256').update(duplicate).digest('hex').slice(0, 12) : ''
  return stem + suffix + hash + '.' + file.format
}

const changed = () => new Error('片源或资料库已变化，请重新打开字幕管理')

export async function saveBesideMedia(storage: Storage, source: PlaybackSource, target: Destination, name: string,
  bytes: Buffer, validate: () => Promise<void>): Promise<OnlineSaveResult> {
  const conflict = { status: 'conflict', name } as const
  await validate()
  if (target.mode === 'remote') {
    if (!target.revision) return { status: 'unavailable', message: '当前服务端不支持关联字幕，请更新服务端或另存到本机' }
    const inspect = async () => {
      const list = await storage.listManaged(source)
      if (!list || list.anchorRevision !== target.revision) throw changed()
      return list.files.find(file => file.name === name)
    }
    const existing = await inspect()
    await validate()
    // The server cannot compare an oversized or unreadable file. Keep it intact.
    if (existing && !existing.available) return conflict
    try {
      // The server checks ownership, content equality and the original anchor atomically.
      const saved = await storage.attachRemote(source, target.revision, name, bytes)
      return { status: 'saved', name: saved.name, existing: !!existing }
    } catch (error) {
      if (isStructuredError(error)) {
        if (error.code === 'RECOVERY_REQUIRED') return { status: 'uncertain', message: '保存结果待核对，请恢复连接后重试' }
        if (error.code === 'VERSION_CONFLICT' && await inspect()) return conflict
        if (error.code === 'READ_ONLY_MOUNT' && existing) {
          // A read-only share rejects the write before the server can compare the existing bytes.
          const previous = await storage.readManaged(source, name, existing.revision)
          const current = await inspect()
          await validate()
          if (!current?.available || current.revision !== existing.revision) throw changed()
          return previous.equals(bytes) ? { status: 'saved', name, existing: true } : conflict
        }
        if (['READ_ONLY_MOUNT', 'FILE_ACCESS_DENIED', 'UNSUPPORTED_CAPABILITY'].includes(error.code)) {
          return { status: 'unavailable', message: error.message }
        }
      }
      throw error
    }
  }

  const filename = path.join(path.dirname(target.file), name)
  const check = async () => {
    await assertSubtitleFileOwner(target.file, filename)
    if (await subtitlePending(filename)) throw new Error('已有字幕正在保存，请稍后再试')
    if (source.mode === 'strm') {
      const current = await storage.localAnchor(source)
      if (current.file !== target.file || current.revision !== target.revision) throw changed()
    }
    await validate()
  }
  const existing = async (): Promise<OnlineSaveResult> => {
    const previous = await readSelectedSubtitle(filename).catch(() => null)
    await check()
    return previous?.equals(bytes) ? { status: 'saved', name, existing: true } : conflict
  }
  try {
    await check()
    if (await inspectSubtitleEntry(filename)) return await existing()
    if ((await discoverSubtitleFiles(target.file)).length >= 128) throw new Error('每个片源最多加载 128 个字幕文件')
    try { await publishSubtitleFile(filename, bytes, false, check) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return await existing()
      throw error
    }
    return { status: 'saved', name, existing: false }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOSPC' || code === 'EDQUOT') return { status: 'unavailable', message: '影片目录空间或配额不足' }
    if (code === 'EACCES' || code === 'EROFS' || code === 'EPERM') return { status: 'unavailable', message: '影片目录只读或没有写入权限' }
    if (code && !isStructuredError(error)) throw new Error('无法保存字幕，请检查片源目录')
    throw error
  }
}
