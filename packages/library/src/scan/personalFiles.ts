import { SCAN_CLEANUP_PAGE_SIZE } from './scanCleanupPages'
import fs from 'node:fs'
import path from 'node:path'
import { getDb } from '@library/db/database'
import { fileHints, inferPlaybackVersions, isPersonalLibrary } from '@library/db/playbackVersions'
import { getMediaLibrary } from '@library/db/mediaLibraryRepo'
import {
  insertLocalVideoResource,
  insertStrmVideoResource,
  listVideoResources,
  relocateLocalVideoResourceById,
  relocateStrmVideoResource
} from '@library/db/videoRepo'
import type { MediaLibraryRoot } from '@shared/mediaLibraryTypes'
import type { VideoResource } from '@shared/videoTypes'
import { personalReviewSchema } from '@shared/playbackVersions'
import {
  authorizeMediaLibraryRootDeletionTarget,
  authorizeMediaLibraryRootFile
} from './mediaLibraryRootFileGuard'
import { isStrmFile, readStrmFile } from './strmParser'

export function inspectScannedResourcePath(filePath: string): 'present' | 'missing' | 'unknown' {
  try {
    fs.statSync(filePath)
    return 'present'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown'
  }
}

interface Candidate {
  id?: number
  root_id: number
  path: string
  size_bytes: number
  mtime_ms: number
  duration_seconds: number | null
  title: string | null
}

const source = (row: VideoResource) => (row.kind === 'local' ? row.locator : row.strm_source_path)
const fileStat = (file: string) => {
  const stat = fs.statSync(file)
  if (!stat.isFile()) throw new Error('请选择视频文件')
  return { size_bytes: stat.size, mtime_ms: Math.round(stat.mtimeMs) }
}

function attach(libraryId: number, file: Candidate, videoId?: number) {
  const db = getDb()
  const info = fileHints(file.path)
  const id =
    videoId ??
    Number(
      db.prepare("INSERT INTO videos(code,title) VALUES('',?)").run(file.title || info.name).lastInsertRowid
    )
  const target = isStrmFile(file.path) ? readStrmFile(file.path) : null
  const common = { libraryId, videoId: id, rootId: file.root_id }
  const resourceId = target
    ? insertStrmVideoResource({
        ...common,
        sourcePath: file.path,
        kind: target.kind,
        locator: target.locator,
        displayName: path.basename(file.path)
      })
    : insertLocalVideoResource({
        ...common,
        locator: file.path,
        sizeBytes: file.size_bytes,
        fileMtimeMs: file.mtime_ms,
        durationSeconds: file.duration_seconds
      })
  if (!resourceId) throw new Error('文件已经入库，请重新扫描')
  inferPlaybackVersions(db, libraryId, id)
  return {
    videoId: id,
    resourceId,
    resourceKind: target?.kind ?? ('local' as const),
    createdVideo: videoId == null
  }
}

export function reconcilePersonalCandidates(
  libraryId: number,
  roots: ReadonlyMap<number, Readonly<MediaLibraryRoot>>,
  ids?: number[]
): void {
  if (ids?.length === 0) return
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT id,path,root_id FROM personal_scan_candidates WHERE library_id=?
    ${ids ? 'AND id IN (' + ids.map(() => '?').join(',') + ')' : ''}`
    )
    .all(libraryId, ...(ids ?? [])) as Candidate[]
  const remove = db.prepare('DELETE FROM personal_scan_candidates WHERE id=? AND library_id=?')
  for (const row of rows) {
    const root = roots.get(row.root_id)
    if (root && inspectScannedResourcePath(row.path) === 'missing') {
      authorizeMediaLibraryRootDeletionTarget(libraryId, row.root_id, row.path, root)
      remove.run(row.id, libraryId)
    }
  }
}

/** Build the directory index once. Never merge two established film identities. */
export async function personalFileDiscovery(
  libraryId: number,
  roots: readonly Readonly<MediaLibraryRoot>[],
  signal?: AbortSignal
) {
  const db = getDb()
  const library = getMediaLibrary(libraryId)
  if (library?.productionType !== 'personal') return null
  const seen = new Map<string, number | null>()
  const active = new Set(roots.map((r) => r.id))
  let review = Boolean(library.reviewPersonal)
  const page =
    db.prepare(`SELECT id,video_id,root_id,locator,kind,strm_source_path,is_missing FROM video_resources
    WHERE library_id=? AND id>? AND (kind='local' OR strm_source_path IS NOT NULL) ORDER BY id LIMIT ?`)
  let cursor = 0
  while (!signal?.aborted) {
    const owned = page.all(libraryId, cursor, SCAN_CLEANUP_PAGE_SIZE) as VideoResource[]
    for (const row of owned) {
      const file = source(row)!
      if (
        !review &&
        (row.is_missing ||
          (row.root_id && active.has(row.root_id) && inspectScannedResourcePath(file) === 'missing'))
      )
        review = true
      const { stem, part } = fileHints(file)
      if (part && stem)
        seen.set(stem, seen.has(stem) && seen.get(stem) !== row.video_id ? null : row.video_id)
      cursor = row.id
    }
    if (owned.length < SCAN_CLEANUP_PAGE_SIZE) break
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return (filePath: string, rootId: number, duration: number | null, title: string | null) => {
    const file: Candidate = {
      root_id: rootId,
      path: filePath,
      duration_seconds: duration,
      title,
      ...fileStat(filePath)
    }
    const old = db
      .prepare(
        'SELECT id,size_bytes,mtime_ms,title FROM personal_scan_candidates WHERE library_id=? AND path=?'
      )
      .get(libraryId, filePath) as Candidate | undefined
    if (old || review) {
      if (old && old.size_bytes === file.size_bytes && old.mtime_ms === file.mtime_ms && old.title === title)
        return null
      if (old) db.prepare('DELETE FROM personal_scan_candidates WHERE id=?').run(old.id)
      db.prepare(
        `INSERT INTO personal_scan_candidates(library_id,root_id,path,size_bytes,mtime_ms,duration_seconds,title)
        VALUES(?,?,?,?,?,?,?)`
      ).run(libraryId, rootId, filePath, file.size_bytes, file.mtime_ms, duration, title)
      return null
    }
    const { stem, part } = fileHints(filePath)
    const target = part && stem ? seen.get(stem) : undefined
    const added = attach(libraryId, file, target ?? undefined)
    if (part && stem && target !== null) seen.set(stem, added.videoId)
    return added
  }
}

// Host observers run after the root transaction, never during discovery.
type PersonalImportListener = (libraryId: number, ids: readonly number[], review: boolean) => void
const listeners = new Set<PersonalImportListener>()

export function subscribePersonalImports(listener: PersonalImportListener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyPersonalImports(libraryId: number, ids: readonly number[], review: boolean) {
  if (!ids.length) return
  for (const listener of listeners) {
    try {
      listener(libraryId, ids, review)
    } catch {
      console.error('个人影片入库后处理未启动')
    }
  }
}

/** The renderer submits opaque scan row IDs. Revalidate root ownership and stat
 * before committing the entire selection together, including all old paths. */
export function resolvePersonalFiles(raw: unknown): boolean {
  const { libraryId, videoId, action, fileIds } = personalReviewSchema.parse(raw)
  const db = getDb()
  let created: number | undefined
  db.transaction(() => {
    if (!isPersonalLibrary(db, libraryId) || getMediaLibrary(libraryId)?.status !== 'active')
      throw new Error('请选择可用的个人拍摄库')
    if (new Set(fileIds).size !== fileIds.length) throw new Error('请勿重复选择文件')
    const find = db.prepare('SELECT * FROM personal_scan_candidates WHERE library_id=? AND id=?')
    const files = fileIds.map((id) => {
      const row = find.get(libraryId, id) as Candidate | undefined
      if (!row) throw new Error('待处理记录已变化，请刷新')
      authorizeMediaLibraryRootFile(libraryId, row.root_id, row.path)
      const actual = fileStat(row.path)
      if (actual.size_bytes !== row.size_bytes || actual.mtime_ms !== row.mtime_ms)
        throw new Error('文件已变化，请重新扫描')
      return row
    })
    const directory = path.dirname(files[0].path)
    if (files.some((f) => f.root_id !== files[0].root_id || path.dirname(f.path) !== directory))
      throw new Error('同一影片的所有文件必须在同一目录')
    const existing = videoId ? listVideoResources(libraryId, videoId) : []
    if (action !== 'create' && !existing.length) throw new Error('请选择本库已有影片')
    const original = existing.filter((r) => source(r))
    if (action === 'relocate' && videoId) {
      if (original.length !== files.length) throw new Error('重新定位需要一次选齐所有文件')
      for (const row of original) {
        const previous = source(row)!
        if (!row.root_id || inspectScannedResourcePath(previous) !== 'missing')
          throw new Error('原文件仍在或无法确认缺失')
        authorizeMediaLibraryRootDeletionTarget(libraryId, row.root_id, previous)
        const file =
          files.length === 1 ? files[0] : files.find((f) => path.basename(f.path) === path.basename(previous))
        if (!file || Boolean(row.strm_source_path) !== isStrmFile(file.path))
          throw new Error('多文件重新定位需要文件名和类型一一对应')
        if (row.strm_source_path) {
          const parsed = readStrmFile(file.path)
          if (row.locator !== parsed.locator || path.basename(previous) !== path.basename(file.path))
            throw new Error('STRM 文件名或目标已变化')
          relocateStrmVideoResource(libraryId, row.id, {
            rootId: file.root_id,
            sourcePath: file.path,
            ...parsed
          })
        } else {
          if (row.size_bytes != null && row.size_bytes !== file.size_bytes)
            throw new Error('文件大小与原记录不一致')
          relocateLocalVideoResourceById(
            libraryId,
            row.id,
            file.root_id,
            file.path,
            file.size_bytes,
            file.duration_seconds,
            file.mtime_ms
          )
        }
        db.prepare('UPDATE video_resources SET is_missing=0 WHERE id=?').run(row.id)
      }
    } else {
      if (action === 'attach' && original.some((r) => path.dirname(source(r)!) !== directory))
        throw new Error('不能跨目录添加资源')
      let id = action === 'create' ? undefined : videoId
      for (const file of files) id = attach(libraryId, file, id).videoId
      if (action === 'create') created = id
    }
    const remove = db.prepare('DELETE FROM personal_scan_candidates WHERE id=? AND library_id=?')
    for (const id of fileIds) remove.run(id, libraryId)
  })()
  if (created) notifyPersonalImports(libraryId, [created], true)
  return true
}
