import type Database from 'better-sqlite3'
import type { ManageOperationInput, PersonalCoverOutcome, PersonalCoverTarget } from '@shared/manage/inputs'
import { PAGE_SIZE_MAX } from '@shared/protocol/limits'
import { structuredError } from '@shared/protocol/errors'
import { getDb } from '@library/db/database'
import { ownerKey, pendingKey } from '@library/db/personalCoverSettings'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { personalCoverFromSidecars } from '@library/nfo/localNfoSourceAdapter'
import { createAuthorizedMediaLibraryRootFileInspector } from '@library/scan/mediaLibraryRootFileGuard'
import { subscribePersonalImports } from '@library/scan/personalFiles'
import { maintenanceTaskGate } from '@library/scan/maintenanceTaskGate'
import { applyVideoCoverRef, commitManageImageMutation } from './catalogImageApply'
import { commitCatalogMutation, type CatalogMutationRequest } from './catalogOperations'
import { resourceLocatorRevision } from './catalogPlay'
import { selection, targets, type Target } from './personalCovers'

// Only the server's writer connection owns these hooks. The marks themselves
// survive a restart. Removing a cover (even an already empty one) is a user choice.
export function watchRemoteCoverImports(db: Database.Database) {
  db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS clear_pending_cover AFTER UPDATE OF cover_path ON main.videos
    BEGIN DELETE FROM catalog_settings WHERE key='server.pendingCover.'||NEW.id; END;
    CREATE TEMP TRIGGER IF NOT EXISTS forget_pending_cover AFTER DELETE ON main.videos
    BEGIN DELETE FROM catalog_settings WHERE key='server.pendingCover.'||OLD.id; END;`)
  return subscribePersonalImports((id, ids) => {
    if (!db.prepare('SELECT 1 FROM catalog_settings WHERE key=?').get(ownerKey(id))) return
    const put = db.prepare('INSERT OR IGNORE INTO catalog_settings(key,value_json,updated_at) VALUES(?,?,?)')
    const now = new Date().toISOString()
    db.transaction(() => {
      for (const row of targets(id, ids)) put.run(pendingKey(row.videoId), String(id), now)
    })()
  })
}

function locatorRevision(t: Target) {
  return resourceLocatorRevision({
    kind: 'local',
    locator: t.locator,
    root_id: t.rootId,
    size_bytes: t.size,
    file_mtime_ms: t.mtime,
    source_identity: t.sourceIdentity
  })
}

export function coverTargets(input: ManageOperationInput<'libraries.coverTargets'>, deviceId: string) {
  const db = getDb()
  const condition = input.libraryId
    ? 'r.library_id=?'
    : `r.video_id IN (
    SELECT CAST(substr(p.key,length('server.pendingCover.')+1) AS INTEGER)
    FROM catalog_settings p JOIN catalog_settings o ON o.key='server.personalCover.'||p.value_json
    WHERE p.key GLOB 'server.pendingCover.*' AND o.value_json=?)`
  const rows = db
    .prepare(selection + ` AND ${condition} AND r.video_id>? ORDER BY r.video_id LIMIT ?`)
    .all(input.libraryId ?? JSON.stringify(deviceId), input.afterVideoId ?? 0, PAGE_SIZE_MAX) as Target[]
  return rows.map(
    (row): PersonalCoverTarget => ({
      libraryId: row.libraryId,
      videoId: row.videoId,
      resourceId: row.resourceId,
      generation: row.generation,
      revision: row.revision,
      locatorRevision: locatorRevision(row)
    })
  )
}

type Fill = ManageOperationInput<'libraries.fillCover'>
function current(input: Fill, deviceId: string, expected: CatalogMutationRequest['expectedVersions']) {
  const db = getDb()
  const { libraryId, videoId } = input
  if (
    input.automatic &&
    !db
      .prepare(
        `SELECT 1 FROM catalog_settings o, catalog_settings p
    WHERE o.key=? AND o.value_json=? AND p.key=? AND p.value_json=?`
      )
      .get(ownerKey(libraryId), JSON.stringify(deviceId), pendingKey(videoId), String(libraryId))
  )
    return
  const [t] = targets(libraryId, [videoId])
  if (
    !t ||
    t.generation !== expected.V?.generation ||
    t.revision !== expected.V.revision ||
    t.resourceId !== input.resourceId ||
    locatorRevision(t) !== input.locatorRevision
  )
    return
  const { stat } = createAuthorizedMediaLibraryRootFileInspector()(libraryId, t.rootId, t.locator)
  if ((t.size != null && stat.size !== t.size) || (t.mtime != null && Math.round(stat.mtimeMs) !== t.mtime))
    throw structuredError('VERSION_CONFLICT', '源文件有变化，请先重新扫描')
  return t
}

export async function fillRemoteCover(input: Fill, deviceId: string, request: CatalogMutationRequest) {
  const db = getDb()
  const { videoId, source } = input
  const { expectedVersions, operationId } = request
  const initial = source.kind === 'prepare' ? current(input, deviceId, expectedVersions) : undefined
  const image = initial?.localNfo ? await personalCoverFromSidecars(videoId) : null
  // Recheck after sidecar I/O and again on upload, under the writer fence.
  const apply = (): PersonalCoverOutcome => {
    const target = current(input, deviceId, expectedVersions)
    if (!target) return 'skipped'
    if (source.kind === 'prepare') {
      if (!initial || initial.localNfo !== target.localNfo) return 'skipped'
      if (!image || !mediaAssetStore.isUsableImageBuffer(image)) return 'capture'
      const path = mediaAssetStore.importCoverFromBuffer('personal-' + videoId, image)
      db.prepare('UPDATE videos SET cover_path=?, updated_at=?, revision=revision+1 WHERE id=?').run(
        path,
        new Date().toISOString(),
        videoId
      )
    } else if (source.kind === 'upload') {
      applyVideoCoverRef(videoId, source, expectedVersions, operationId, db)
    } else {
      db.prepare('DELETE FROM catalog_settings WHERE key=?').run(pendingKey(videoId))
      return 'skipped'
    }
    return 'saved'
  }
  return maintenanceTaskGate.runSync('resource-maintenance', () => {
    if (source.kind === 'upload') return commitManageImageMutation(request, apply, db)
    const commit = () => commitCatalogMutation(request, apply, db)
    return image ? mediaAssetStore.coordinateDatabaseChangeIsolated(commit) : commit()
  })
}
