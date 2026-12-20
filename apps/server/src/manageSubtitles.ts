import type Database from 'better-sqlite3'
import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { PlayGrantInput } from '@shared/protocol/play'
import {
  MANAGE_SUBTITLE_MAX_BYTES, type ReadSubtitleSidecar, type SubtitleSidecars, type WriteSubtitleSidecar,
  type AttachManagedSubtitle, type ListManagedSubtitles, type SelectManagedSubtitle
} from '@shared/protocol/subtitles'
import { isStructuredError, structuredError } from '@shared/protocol/errors'
import { resourceLocatorRevision } from '@library/catalog/catalogPlay'
import { readCatalogIdentity } from '@library/catalog/catalogIdentity'
import { getVideoResourceInLibrary } from '@library/db/videoRepo'
import { MountProblem, readNetworkBinding, withWritableMediaDirectory } from '@library/scan/networkMount'
import { inspectManagedMediaAnchor } from '@library/scan/managedMediaAnchor'
import {
  assertSubtitleFileOwner, assertUniqueSubtitleStem, discoverSubtitleFiles, inspectSubtitleOutput, inspectSubtitleOutputs,
  matchesSubtitle, publishSubtitleFile, subtitleOutputPath, subtitlePending
} from '@library/sidecarSubtitles'
import { createNetworkSubtitle, readPublishedSubtitle, replaceNetworkSubtitle } from './subtitlePublication'

function anchor(input: PlayGrantInput, db: Database.Database) {
  if (readCatalogIdentity(db)?.frozen) throw structuredError('CATALOG_FROZEN', '资料库已冻结')
  const resource = getVideoResourceInLibrary(input.libraryId, input.resourceId, db)
  if (!resource || resource.video_id !== input.videoId || !db.prepare("SELECT 1 FROM media_libraries WHERE id = ? AND status = 'active'").get(input.libraryId)) {
    throw structuredError('INVALID_INPUT', '影片资源不属于当前媒体库')
  }
  if (resourceLocatorRevision(resource) !== input.locatorRevision) throw structuredError('VERSION_CONFLICT', '影片资源已变化，请重新检查')
  const network = resource.root_id != null && Boolean(readNetworkBinding(resource.root_id)?.source)
  try { return { ...inspectManagedMediaAnchor(resource), network } }
  catch {
    if (network) throw structuredError('ROOT_OFFLINE', '无法核验片源或原共享，请恢复挂载并刷新后重试')
    throw structuredError('FILE_ACCESS_DENIED', '影片或 STRM 源文件不可用，请检查媒体目录权限并重新扫描')
  }
}

export async function inspectManageSubtitles(input: PlayGrantInput, db: Database.Database): Promise<SubtitleSidecars> {
  const current = anchor(input, db)
  const files = await inspectSubtitleOutputs(current.file).catch(error => {
    if ((error as NodeJS.ErrnoException).code) throw structuredError('FILE_ACCESS_DENIED', '无法检查影片同目录的字幕')
    throw structuredError('VERSION_CONFLICT', '同目录的多个片源匹配 AI 字幕，无法确定字幕归属')
  })
  if (current.network) {
    for (const output of ['bilingual', 'japanese'] as const) {
      const file = files[output]
      if (file?.revision) {
        const entry = await readPublishedSubtitle(subtitleOutputPath(current.file, output), true).catch(() => null)
        if (entry) file.revision = entry.revision
        else delete files[output]
      }
    }
  }
  if (anchor(input, db).revision !== current.revision) throw structuredError('VERSION_CONFLICT', '影片资源已变化')
  return { anchorRevision: current.revision, files }
}

async function checkStem(file: string): Promise<void> {
  try { await assertUniqueSubtitleStem(file) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code) throw structuredError('FILE_ACCESS_DENIED', '无法读取影片目录')
    throw structuredError('VERSION_CONFLICT', '同目录有同名的多个片源，无法确定字幕归属')
  }
}

async function checkOwner(file: string, subtitle: string): Promise<void> {
  try { await assertSubtitleFileOwner(file, subtitle) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code) throw structuredError('FILE_ACCESS_DENIED', '无法读取影片目录')
    throw structuredError('VERSION_CONFLICT', '同目录的多个片源匹配此字幕，无法确定字幕归属')
  }
}

async function readSidecar(filename: string, revision: string, network: boolean): Promise<Buffer> {
  const entry = await readPublishedSubtitle(filename, network)
  if (entry?.revision !== revision) throw structuredError('VERSION_CONFLICT', '字幕已变化')
  return entry.data
}

export async function readManageSubtitle(input: ReadSubtitleSidecar, db: Database.Database): Promise<{ content: string }> {
  const current = anchor(input, db)
  await checkStem(current.file)
  const filename = subtitleOutputPath(current.file, input.output)
  await checkOwner(current.file, filename)
  const content = await readSidecar(filename, input.revision, current.network).catch(error => {
    if (isStructuredError(error)) throw error
    throw structuredError('FILE_ACCESS_DENIED', '无法读取生成的字幕')
  })
  if (anchor(input, db).revision !== current.revision) throw structuredError('VERSION_CONFLICT', '影片资源已变化')
  return { content: content.toString('utf8') }
}

const publications = new Map<string, Promise<unknown>>()
async function mutateSidecars<T>(filename: string, run: () => Promise<T>): Promise<T> {
  const directory = path.dirname(filename)
  const key = process.platform === 'win32' ? directory.toLowerCase() : directory
  const pending = (publications.get(key) ?? Promise.resolve()).catch(() => {}).then(run)
  publications.set(key, pending)
  try { return await pending }
  catch (error) {
    if (isStructuredError(error)) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EROFS') throw structuredError('READ_ONLY_MOUNT', '影片目录为只读，请检查挂载或另存')
    if (code === 'ENOSPC' || code === 'EDQUOT') throw structuredError('FILE_ACCESS_DENIED', '影片目录空间或配额不足，请清理后重试或另存')
    if (code === 'EEXIST' || code === 'ESTALE') throw structuredError('VERSION_CONFLICT', '同名字幕已存在或已变化，请刷新后核对')
    if (error instanceof MountProblem || ['EIO', 'ENOTCONN', 'ETIMEDOUT'].includes(code ?? '')) {
      throw structuredError('ROOT_OFFLINE', '无法核验影片目录，请恢复原共享后重试')
    }
    throw structuredError('FILE_ACCESS_DENIED', '无法修改字幕，请检查影片目录权限')
  }
  finally { if (publications.get(key) === pending) publications.delete(key) }
}

const subtitleRevision = (input: PlayGrantInput, anchorRevision: string, revision: string): string =>
  createHash('sha256').update(JSON.stringify([input.libraryId, input.videoId, input.resourceId, input.locatorRevision, anchorRevision, revision])).digest('hex')

async function verifySubtitleAnchor(input: PlayGrantInput, db: Database.Database, expected?: string, authorize?: () => void) {
  authorize?.()
  const current = anchor(input, db)
  if (expected && current.revision !== expected) throw structuredError('VERSION_CONFLICT', '片源已变化，请刷新字幕列表')
  await checkStem(current.file)
  authorize?.()
  if (anchor(input, db).revision !== current.revision) throw structuredError('VERSION_CONFLICT', '片源已变化')
  return current
}

function validSidecarName(name: string): boolean {
  return /^[^/\\\p{Cc}]+\.(srt|ass)$/iu.test(name) && !(process.platform === 'win32' && name.includes(':'))
}

function sidecarPath(file: string, name: string): string {
  if (!validSidecarName(name) || !matchesSubtitle(file, name)) {
    throw structuredError('INVALID_INPUT', '字幕不属于当前片源')
  }
  return path.join(path.dirname(file), name)
}

export async function listManagedSubtitles(input: PlayGrantInput, db: Database.Database): Promise<ListManagedSubtitles> {
  const current = await verifySubtitleAnchor(input, db)
  const paths = await discoverSubtitleFiles(current.file).catch(() => {
    throw structuredError('FILE_ACCESS_DENIED', '无法读取片源同目录的字幕')
  })
  const candidates = paths.filter(file => validSidecarName(path.basename(file))).slice(0, 128)
  const inspect = async (file: string) => {
    const stat = await fs.lstat(file).catch(() => null)
    const result = await inspectSubtitleOutput(file).catch(() => null)
    if (!result?.revision || !stat?.isFile()) return null
    const available = stat.size <= MANAGE_SUBTITLE_MAX_BYTES &&
      await fs.access(file, constants.R_OK).then(() => true, () => false)
    const revision = current.network && available
      ? (await readPublishedSubtitle(file, true).catch(() => null))?.revision : result.revision
    return revision ? { name: result.name, revision: subtitleRevision(input, current.revision, revision), available } : null
  }
  // Each remote revision can hold 4 MiB while hashing. Bound concurrent readers.
  const files: ListManagedSubtitles['files'] = []
  const width = current.network ? 4 : 128
  for (let offset = 0; offset < candidates.length; offset += width) {
    const batch = await Promise.all(candidates.slice(offset, offset + width).map(inspect))
    files.push(...batch.filter(file => file !== null))
  }
  await verifySubtitleAnchor(input, db, current.revision)
  return { anchorRevision: current.revision, files }
}

async function selectedManagedSubtitle(input: SelectManagedSubtitle, db: Database.Database, authorize?: () => void) {
  const current = await verifySubtitleAnchor(input, db, undefined, authorize)
  const filename = sidecarPath(current.file, input.name)
  await checkOwner(current.file, filename)
  const result = await (current.network ? readPublishedSubtitle(filename, true) : inspectSubtitleOutput(filename)).catch(() => null)
  authorize?.()
  if (!result?.revision || subtitleRevision(input, current.revision, result.revision) !== input.revision ||
    anchor(input, db).revision !== current.revision) throw structuredError('VERSION_CONFLICT', '字幕或片源已变化，请刷新列表')
  return { ...current, filename, revision: result.revision, anchorRevision: current.revision }
}

export async function readManagedSubtitle(input: SelectManagedSubtitle, db: Database.Database): Promise<{ body: string }> {
  const selected = await selectedManagedSubtitle(input, db)
  const bytes = await readSidecar(selected.filename, selected.revision, selected.network).catch(error => {
    if (isStructuredError(error)) throw error
    throw structuredError('FILE_ACCESS_DENIED', '无法读取字幕文件')
  })
  await verifySubtitleAnchor(input, db, selected.anchorRevision)
  return { body: bytes.toString('base64') }
}

export async function attachManagedSubtitle(input: AttachManagedSubtitle, db: Database.Database, authorize: () => void): Promise<{ name: string }> {
  const content = Buffer.from(input.body, 'base64')
  if (!content.length || content.length > MANAGE_SUBTITLE_MAX_BYTES || content.toString('base64') !== input.body ||
    !validSidecarName(input.name)) throw structuredError('INVALID_INPUT', '仅支持 4 MiB 以内的 SRT / ASS 字幕')
  const current = await verifySubtitleAnchor(input, db, input.anchorRevision, authorize)
  const suffix = createHash('sha256').update(input.name).update(content).digest('hex').slice(0, 12)
  const name = matchesSubtitle(current.file, input.name) ? input.name
    : `${path.parse(current.file).name}.external-${suffix}${path.extname(input.name).toLowerCase()}`
  const filename = sidecarPath(current.file, name)
  return saveSidecar(input, filename, content, db, authorize)
}

async function saveSidecar(input: AttachManagedSubtitle | WriteSubtitleSidecar, filename: string, content: Buffer,
  db: Database.Database, authorize: () => void, replaceRevision?: string): Promise<{ name: string }> {
  const name = path.basename(filename)
  return mutateSidecars(filename, async () => {
    const current = await verifySubtitleAnchor(input, db, input.anchorRevision, authorize)
    return withWritableMediaDirectory(current.root, path.dirname(filename), async (directory, checkDirectory, network) => {
      const file = path.join(directory, name)
      const validate = async () => {
        await checkOwner(current.file, filename)
        await verifySubtitleAnchor(input, db, input.anchorRevision, authorize)
        checkDirectory()
      }
      await validate()
      const pending = network && await subtitlePending(file)
      const previous = pending ? null : await readPublishedSubtitle(file, network, filename)
      if (previous?.data.equals(content)) {
        await validate()
        return { name }
      }
      if (replaceRevision !== previous?.revision) {
        throw structuredError('VERSION_CONFLICT', '同名字幕已存在或已变化，请刷新后核对')
      }
      if (!previous && (await discoverSubtitleFiles(current.file)).length >= 128) {
        throw structuredError('INVALID_INPUT', '每个片源最多加载 128 个字幕文件')
      }
      if (!network) {
        await publishSubtitleFile(file, content, replaceRevision, validate, filename)
      } else if (replaceRevision) {
        await replaceNetworkSubtitle(file, filename, content, replaceRevision, validate)
      } else {
        const binding = JSON.stringify([current.root.networkBinding!.id, current.file, input.resourceId, input.locatorRevision])
        await createNetworkSubtitle(file, content, binding, validate)
      }
      try {
        if (!(await readPublishedSubtitle(file, network, filename))?.data.equals(content)) throw new Error()
        await validate()
      } catch {
        throw structuredError('RECOVERY_REQUIRED', '保存结果待核对，请恢复原目录并刷新后重试')
      }
      return { name }
    })
  })
}

export async function deleteManagedSubtitle(input: SelectManagedSubtitle, db: Database.Database, authorize: () => void): Promise<{ name: string }> {
  const selected = await selectedManagedSubtitle(input, db, authorize)
  return mutateSidecars(selected.filename, async () => {
    const current = await selectedManagedSubtitle(input, db, authorize)
    await withWritableMediaDirectory(current.root, path.dirname(current.filename), async (directory, validate) => {
      const file = path.join(directory, path.basename(current.filename))
      await verifySubtitleAnchor(input, db, current.anchorRevision, authorize)
      const entry = current.network ? await readPublishedSubtitle(file, true, current.filename)
        : await inspectSubtitleOutput(current.filename)
      if (entry?.revision !== current.revision) throw structuredError('VERSION_CONFLICT', '字幕已变化，请刷新后重新确认')
      authorize()
      validate()
      await fs.unlink(file)
    })
    return { name: path.basename(current.filename) }
  })
}

export async function publishManageSubtitle(input: WriteSubtitleSidecar, db: Database.Database, authorize: () => void): Promise<{ name: string }> {
  if (Buffer.byteLength(input.content) > MANAGE_SUBTITLE_MAX_BYTES || !input.content.startsWith('[Script Info]')) {
    throw structuredError('INVALID_INPUT', '仅支持 4 MiB 以内的 ASS 字幕')
  }
  const current = await verifySubtitleAnchor(input, db, input.anchorRevision, authorize)
  return saveSidecar(input, subtitleOutputPath(current.file, input.output), Buffer.from(input.content), db, authorize, input.replaceRevision)
}
