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
import { inspectManagedMediaAnchor } from '@library/scan/managedMediaAnchor'
import {
  assertSubtitleFileOwner, assertUniqueSubtitleStem, discoverSubtitleFiles, inspectSubtitleOutput, inspectSubtitleOutputs,
  matchesSubtitle, publishSubtitleFile, subtitleOutputPath
} from '@library/sidecarSubtitles'

function anchor(input: PlayGrantInput, db: Database.Database) {
  if (readCatalogIdentity(db)?.frozen) throw structuredError('CATALOG_FROZEN', '资料库已冻结')
  const resource = getVideoResourceInLibrary(input.libraryId, input.resourceId, db)
  if (!resource || resource.video_id !== input.videoId || !db.prepare("SELECT 1 FROM media_libraries WHERE id = ? AND status = 'active'").get(input.libraryId)) {
    throw structuredError('INVALID_INPUT', '影片资源不属于当前媒体库')
  }
  if (resourceLocatorRevision(resource) !== input.locatorRevision) throw structuredError('VERSION_CONFLICT', '影片资源已变化，请重新检查')
  try { return inspectManagedMediaAnchor(resource) }
  catch { throw structuredError('FILE_ACCESS_DENIED', '影片或 STRM 源文件不可用，请检查媒体目录权限并重新扫描') }
}

export async function inspectManageSubtitles(input: PlayGrantInput, db: Database.Database): Promise<SubtitleSidecars> {
  const current = anchor(input, db)
  const files = await inspectSubtitleOutputs(current.file).catch(error => {
    if ((error as NodeJS.ErrnoException).code) throw structuredError('FILE_ACCESS_DENIED', '无法检查影片同目录的字幕')
    throw structuredError('VERSION_CONFLICT', '同目录的多个片源匹配 AI 字幕，无法确定字幕归属')
  })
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

async function readSidecar(filename: string, revision: string): Promise<Buffer> {
  if ((await inspectSubtitleOutput(filename))?.revision !== revision) throw structuredError('VERSION_CONFLICT', '字幕已变化')
  const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await handle.stat()
    const linked = await fs.lstat(filename)
    if (stat.dev !== linked.dev || stat.ino !== linked.ino) throw structuredError('VERSION_CONFLICT', '字幕已变化')
    if (!stat.isFile() || stat.size > MANAGE_SUBTITLE_MAX_BYTES) throw structuredError('INVALID_INPUT', '字幕文件过大或不可读取')
    const data = Buffer.alloc(stat.size + 1)
    let bytesRead = 0
    while (bytesRead < data.length) {
      const next = await handle.read(data, bytesRead, data.length - bytesRead, bytesRead)
      if (!next.bytesRead) break
      bytesRead += next.bytesRead
    }
    if (bytesRead !== stat.size || (await inspectSubtitleOutput(filename))?.revision !== revision) {
      throw structuredError('VERSION_CONFLICT', '字幕已变化')
    }
    return data.subarray(0, bytesRead)
  } finally { await handle.close() }
}

export async function readManageSubtitle(input: ReadSubtitleSidecar, db: Database.Database): Promise<{ content: string }> {
  const current = anchor(input, db)
  await checkStem(current.file)
  const filename = subtitleOutputPath(current.file, input.output)
  await checkOwner(current.file, filename)
  const content = await readSidecar(filename, input.revision).catch(error => {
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
    if (!isStructuredError(error) && (error as NodeJS.ErrnoException).code) {
      throw structuredError('FILE_ACCESS_DENIED', '无法修改字幕，请检查影片目录权限和磁盘空间')
    }
    throw error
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
  const inspected = await Promise.all(paths.filter(file => validSidecarName(path.basename(file))).slice(0, 128).map(async file => {
    const stat = await fs.lstat(file).catch(() => null)
    const result = await inspectSubtitleOutput(file).catch(() => null)
    if (!result?.revision || !stat?.isFile()) return null
    const available = stat.size <= MANAGE_SUBTITLE_MAX_BYTES &&
      await fs.access(file, constants.R_OK).then(() => true, () => false)
    return { name: result.name, revision: subtitleRevision(input, current.revision, result.revision), available }
  }))
  await verifySubtitleAnchor(input, db, current.revision)
  return { anchorRevision: current.revision, files: inspected.filter(file => file !== null) }
}

async function selectedManagedSubtitle(input: SelectManagedSubtitle, db: Database.Database, authorize?: () => void) {
  const current = await verifySubtitleAnchor(input, db, undefined, authorize)
  const filename = sidecarPath(current.file, input.name)
  await checkOwner(current.file, filename)
  const result = await inspectSubtitleOutput(filename).catch(() => null)
  authorize?.()
  if (!result?.revision || subtitleRevision(input, current.revision, result.revision) !== input.revision ||
    anchor(input, db).revision !== current.revision) throw structuredError('VERSION_CONFLICT', '字幕或片源已变化，请刷新列表')
  return { filename, revision: result.revision, anchorRevision: current.revision }
}

export async function readManagedSubtitle(input: SelectManagedSubtitle, db: Database.Database): Promise<{ body: string }> {
  const selected = await selectedManagedSubtitle(input, db)
  const bytes = await readSidecar(selected.filename, selected.revision).catch(error => {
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
  return mutateSidecars(filename, async () => {
    await verifySubtitleAnchor(input, db, input.anchorRevision, authorize)
    await checkOwner(current.file, filename)
    const previous = await inspectSubtitleOutput(filename)
    if (previous) {
      if (previous.revision && (await readSidecar(filename, previous.revision)).equals(content)) return { name: previous.name }
      throw structuredError('VERSION_CONFLICT', '同名字幕已存在，请保留或删除已有文件后重试')
    }
    if ((await discoverSubtitleFiles(current.file)).length >= 128) throw structuredError('INVALID_INPUT', '每个片源最多加载 128 个字幕文件')
    try {
      await publishSubtitleFile(filename, content, false, async () => {
        await checkOwner(current.file, filename)
        await verifySubtitleAnchor(input, db, input.anchorRevision, authorize)
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw structuredError('VERSION_CONFLICT', '同名字幕已存在')
      throw error
    }
    return { name }
  })
}

export async function deleteManagedSubtitle(input: SelectManagedSubtitle, db: Database.Database, authorize: () => void): Promise<{ name: string }> {
  const selected = await selectedManagedSubtitle(input, db, authorize)
  return mutateSidecars(selected.filename, async () => {
    const current = await selectedManagedSubtitle(input, db, authorize)
    await fs.unlink(current.filename)
    return { name: path.basename(current.filename) }
  })
}

export async function publishManageSubtitle(input: WriteSubtitleSidecar, db: Database.Database, authorize: () => void): Promise<{ name: string }> {
  if (Buffer.byteLength(input.content) > MANAGE_SUBTITLE_MAX_BYTES || !input.content.startsWith('[Script Info]')) {
    throw structuredError('INVALID_INPUT', '仅支持 4 MiB 以内的 ASS 字幕')
  }
  const verify = async (): Promise<string> => {
    authorize()
    const current = anchor(input, db)
    if (current.revision !== input.anchorRevision) throw structuredError('VERSION_CONFLICT', '影片文件已变化，生成结果可另存')
    const filename = subtitleOutputPath(current.file, input.output)
    await checkOwner(current.file, filename)
    authorize()
    if (anchor(input, db).revision !== current.revision) throw structuredError('VERSION_CONFLICT', '影片文件已变化')
    return filename
  }
  const filename = await verify()
  return mutateSidecars(filename, async () => {
    await verify()
    const previous = await inspectSubtitleOutput(filename)
    if (previous?.revision && previous.revision !== input.replaceRevision &&
        (await readSidecar(filename, previous.revision)).toString('utf8') === input.content) {
      await verify()
      return { name: previous.name }
    }
    if (previous && (!input.replaceRevision || previous.revision !== input.replaceRevision)) {
      throw structuredError('VERSION_CONFLICT', '同名字幕已存在或已变化，生成结果可另存')
    }
    try {
      await publishSubtitleFile(filename, input.content, input.replaceRevision, async () => { await verify() })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST' || code === 'ESTALE') throw structuredError('VERSION_CONFLICT', '同名字幕已存在或已变化，生成结果可另存')
      if (code) throw structuredError('FILE_ACCESS_DENIED', '无法写入影片目录，请检查权限和磁盘空间')
      throw error
    }
    return { name: path.basename(filename) }
  })
}
