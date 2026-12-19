import { createCoverWorker, type Batch, type CoverHost, type Task } from './personalCoverWorker'
import { isDeepStrictEqual } from 'node:util'
import type { PersonalCoverCommand, PersonalCoverProgress } from '@shared/mediaLibraryTypes'
import { getDb } from '@library/db/database'
import { personalCoversEnabled } from '@library/db/personalCoverSettings'
import { getMediaLibrary } from '@library/db/mediaLibraryRepo'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { personalCoverFromSidecars } from '@library/nfo/localNfoSourceAdapter'
import { maintenanceTaskGate } from '@library/scan/maintenanceTaskGate'
import { createAuthorizedMediaLibraryRootFileInspector } from '@library/scan/mediaLibraryRootFileGuard'
import { subscribePersonalImports } from '@library/scan/personalFiles'
import { readStrmFile } from '@library/scan/strmParser'

export interface Target {
  libraryId: number
  sourceIdentity: string | null
  videoId: number
  generation: number
  revision: number
  resourceId: number
  kind: 'local' | 'direct' | 'web'
  rootId: number | null
  strmPath: string | null
  locator: string
  size: number | null
  mtime: number | null
  version: string | null
  localNfo: number
}

// Preview is SQL only. A missing/unsupported first part must never select a
// different edition or the next part. No source paths cross the IPC boundary.
export const selection = `SELECT r.library_id AS libraryId,r.source_identity AS sourceIdentity,v.id AS videoId,v.generation,v.revision,r.id AS resourceId,
  r.kind,r.root_id AS rootId,r.strm_source_path AS strmPath,r.locator,r.size_bytes AS size,r.file_mtime_ms AS mtime,
  r.version_key AS version,c.auto_import_local_nfo AS localNfo
  FROM video_resources r
  JOIN videos v ON v.id=r.video_id
  JOIN media_libraries l ON l.id=r.library_id
  JOIN media_library_configs c ON c.library_id=l.id
  LEFT JOIN media_library_roots g ON g.id=r.root_id AND g.library_id=l.id
  WHERE l.production_type='personal' AND l.status='active' AND r.is_primary=1 AND r.is_missing=0
    AND ((g.state='active' AND r.kind='local' AND r.strm_source_path IS NULL)
      OR (g.state='active' AND r.kind IN ('direct','web') AND r.strm_source_path IS NOT NULL)
      OR (r.kind='direct' AND r.strm_source_path IS NULL AND r.root_id IS NULL))
    AND coalesce(r.part_number,1)=1 AND (r.projection IS NULL OR r.projection='flat')
    AND nullif(trim(v.cover_path),'') IS NULL
    AND NOT EXISTS (SELECT 1 FROM pending_video_scrapes p WHERE p.video_id=v.id)`

export function targets(id: number, ids?: readonly number[]) {
  const db = getDb()
  return (
    ids
      ? db
          .prepare(selection + ' AND r.library_id=? AND r.video_id IN (SELECT value FROM json_each(?))')
          .all(id, JSON.stringify(ids))
      : db.prepare(selection + ' AND r.library_id=?').all(id)
  ) as Target[]
}

function current(batch: Batch<Target>, task: Task<Target>) {
  if (batch.controller.signal.aborted || (task.automatic && !personalCoversEnabled(batch.libraryId)))
    return false
  const row = getDb()
    .prepare(selection + ' AND r.library_id=? AND r.id=?')
    .get(batch.libraryId, task.target.resourceId)
  return isDeepStrictEqual(row, task.target)
}

// A direct link has no file. For STRM the guarded file is the pointer itself,
// not the video (whose optional size is unrelated to the pointer's size).
export function inspectCoverFile(t: Target) {
  if (t.rootId == null) return null
  return createAuthorizedMediaLibraryRootFileInspector()(t.libraryId, t.rootId, t.strmPath ?? t.locator)
}

export function matchesCoverFile(t: Target, file: ReturnType<typeof inspectCoverFile>): boolean {
  if (!file) return t.kind === 'direct' && t.strmPath == null
  if (t.strmPath != null) return readStrmFile(file.fileRealPath).locator === t.locator
  return (t.size == null || t.size === file.stat.size) &&
    (t.mtime == null || t.mtime === Math.round(file.stat.mtimeMs))
}

async function fill(host: CoverHost, batch: Batch<Target>, task: Task<Target>): Promise<string | null> {
  const { target: t } = task
  const { controller } = batch
  if (!current(batch, task)) return '影片、来源或设置已变化'
  const before = inspectCoverFile(t)
  if (!matchesCoverFile(t, before)) return '源文件有变化，请先重新扫描'
  // Automatic imports already read adjacent images during the scan.
  let bytes = !task.automatic && t.localNfo ? await personalCoverFromSidecars(t.videoId) : null
  if (controller.signal.aborted) return '已取消'
  if (!bytes) {
    bytes = t.kind === 'local' && before
      ? await host.capture(before.fileRealPath, controller.signal, 'file')
      : await host.capture(t.locator, controller.signal, 'stream')
  }
  if (!bytes) return '未能读取视频帧，或当前视频格式不支持截帧'
  if (!mediaAssetStore.isUsableImageBuffer(bytes)) return '图片不可用'
  if (maintenanceTaskGate.active || !current(batch, task)) return '资料或任务状态已变化'
  if (before) {
    const after = inspectCoverFile(t)
    if (!after || after.fileRealPath !== before.fileRealPath ||
        after.stat.dev !== before.stat.dev || after.stat.ino !== before.stat.ino ||
        after.stat.size !== before.stat.size || after.stat.mtimeMs !== before.stat.mtimeMs ||
        !matchesCoverFile(t, after)) return '源文件已变化'
  }

  const db = getDb()
  const image = bytes
  maintenanceTaskGate.runSync('resource-maintenance', () =>
    mediaAssetStore.coordinateDatabaseChangeIsolated(() => {
      const rel = mediaAssetStore.importCoverFromBuffer('personal-' + t.videoId, image)
      db.transaction(() => {
        if (!current(batch, task)) throw new Error('影片已变化')
        const result = db
          .prepare(
            `UPDATE videos SET cover_path=?,updated_at=?,revision=revision+1
          WHERE id=? AND generation=? AND revision=? AND nullif(trim(cover_path),'') IS NULL`
          )
          .run(rel, new Date().toISOString(), t.videoId, t.generation, t.revision)
        if (!result.changes) throw new Error('封面已变化')
      }).immediate()
    })
  )
  return null
}

export function createPersonalCoverQueue(host: CoverHost) {
  const worker = createCoverWorker<Target>({
    busy: () => !!maintenanceTaskGate.active || host.busy(),
    changed: host.changed,
    fill: (batch, task) => fill(host, batch, task)
  })
  const unsubscribe = subscribePersonalImports((id, ids) => {
    if (personalCoversEnabled(id)) {
      const rows = targets(id, ids)
      if (rows.length) worker.enqueue(id, rows, true)
    }
  })
  return {
    command(input: PersonalCoverCommand): PersonalCoverProgress {
      const library = getMediaLibrary(input.libraryId)
      if (library?.productionType !== 'personal' || library.status !== 'active')
        throw new Error('请选择启用的个人拍摄库')
      return worker.command(input, () => targets(input.libraryId))
    },
    stop() {
      unsubscribe()
      return worker.stop()
    }
  }
}
