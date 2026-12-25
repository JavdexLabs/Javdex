import { SCAN_CLEANUP_PAGE_SIZE } from './scanCleanupPages'
import fs from 'node:fs'
import path from 'node:path'
import { getMediaLibraryConfig } from '@library/db/mediaLibraryRepo'
import { getDb } from '@library/db/database'
import { fileHints, inferPlaybackVersions, isPersonalLibrary } from '@library/db/playbackVersions'
import { getPrimaryVideoResource, insertLocalVideoResource, insertStrmVideoResource } from '@library/db/videoRepo'
import type { VideoResource } from '@shared/videoTypes'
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

interface DiscoveredFile {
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

function attach(libraryId: number, file: DiscoveredFile, detectDiscs: boolean, videoId?: number) {
  const db = getDb()
  const info = fileHints(file.path, detectDiscs)
  const id =
    videoId ??
    Number(
      db.prepare("INSERT INTO videos(code,title) VALUES('',?)").run(file.title || info.name).lastInsertRowid
    )
  const target = isStrmFile(file.path) ? readStrmFile(file.path) : null
  // Cleaning up CD1 can leave later discs without a playable default. Never replace a chosen version.
  const isPrimary = videoId != null && info.part === 1 && !getPrimaryVideoResource(libraryId, id)
  const common = { libraryId, videoId: id, rootId: file.root_id, isPrimary }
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
  inferPlaybackVersions(db, libraryId, id, { detectDiscs })
  return {
    videoId: id,
    resourceId,
    resourceKind: target?.kind ?? ('local' as const),
    createdVideo: videoId == null
  }
}

/** Build the directory index once. Never merge two established film identities. */
export async function personalFileDiscovery(libraryId: number, signal?: AbortSignal) {
  const db = getDb()
  if (!isPersonalLibrary(db, libraryId)) return null
  const detectDiscs = getMediaLibraryConfig(libraryId)?.autoDetectPersonalDiscs ?? true
  const seen = new Map<string, { videoId: number; parts: Set<number> } | null>()
  const remember = (stem: string, part: number, videoId: number) => {
    const group = seen.get(stem)
    if (group === undefined) seen.set(stem, { videoId, parts: new Set([part]) })
    else if (group && group.videoId === videoId && !group.parts.has(part)) group.parts.add(part)
    else seen.set(stem, null) // More than one possible film or duplicate disc number.
  }
  const page =
    db.prepare(`SELECT id,video_id,locator,kind,strm_source_path,part_number FROM video_resources
    WHERE library_id=? AND id>? AND grouping_locked=0 AND part_number IS NOT NULL AND (kind='local' OR strm_source_path IS NOT NULL) ORDER BY id LIMIT ?`)
  let cursor = 0
  while (detectDiscs && !signal?.aborted) {
    const owned = page.all(libraryId, cursor, SCAN_CLEANUP_PAGE_SIZE) as VideoResource[]
    for (const row of owned) {
      const file = source(row)!
      const { stem, part } = fileHints(file)
      if (part && stem && part === row.part_number) remember(stem, part, row.video_id)
      cursor = row.id
    }
    if (owned.length < SCAN_CLEANUP_PAGE_SIZE) break
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return (filePath: string, rootId: number, duration: number | null, title: string | null) => {
    const file: DiscoveredFile = {
      root_id: rootId,
      path: filePath,
      duration_seconds: duration,
      title,
      ...fileStat(filePath)
    }
    const { stem, part } = fileHints(filePath, detectDiscs)
    const group = part && stem ? seen.get(stem) : undefined
    const target = group && part && !group.parts.has(part) ? group.videoId : undefined
    const added = attach(libraryId, file, detectDiscs, target)
    if (part && stem) remember(stem, part, added.videoId)
    return added
  }
}

// Host observers run after the root transaction, never during discovery.
type PersonalImportListener = (libraryId: number, ids: readonly number[]) => void
const listeners = new Set<PersonalImportListener>()

export function subscribePersonalImports(listener: PersonalImportListener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyPersonalImports(libraryId: number, ids: readonly number[]) {
  if (!ids.length) return
  for (const listener of listeners) {
    try {
      listener(libraryId, ids)
    } catch {
      console.error('个人影片入库后处理未启动')
    }
  }
}
