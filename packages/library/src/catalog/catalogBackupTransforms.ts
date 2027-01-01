import { pruneEmptyVideoMembership } from '@library/db/libraryMembershipRepo'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { structuredError } from '@shared/protocol/errors'
import type { VideoResource } from '@shared/videoTypes'
import { selectPrimaryVideoResourceCandidate } from '@shared/videoResourcePromotion'
import { resolveMediaLibraryRootIdentity } from '@library/mediaLibraryRootPath'
import { buildVideoResourceSourceIdentity } from '@library/videoResourceIdentity'

interface RootMapping {
  sourceRootId: number
  targetMountSelectionId: string
}

function validateMappings(
  mappings: RootMapping[],
  roots: { id: number }[]
): { mapped: Map<number, string>; errors: string[] } {
  const mapped = new Map<number, string>()
  const errors: string[] = []
  const rootIds = new Set(roots.map((root) => root.id))
  const usedTargets = new Set<string>()
  for (const mapping of mappings) {
    if (!rootIds.has(mapping.sourceRootId)) {
      errors.push(`unknown-root:${mapping.sourceRootId}`)
      continue
    }
    if (mapped.has(mapping.sourceRootId)) {
      errors.push(`duplicate-source-root:${mapping.sourceRootId}`)
      continue
    }
    if (usedTargets.has(mapping.targetMountSelectionId)) {
      errors.push(`duplicate-target-mount:${mapping.targetMountSelectionId}`)
      continue
    }
    mapped.set(mapping.sourceRootId, mapping.targetMountSelectionId)
    usedTargets.add(mapping.targetMountSelectionId)
  }
  return { mapped, errors }
}

const EXPORT_DELETE_TABLES = [
  'catalog_one_time_tokens',
  'catalog_writer_credentials',
  'catalog_writer_claims',
  'pending_video_scrape_resources',
  'pending_video_scrape_candidates',
  'pending_video_scrape_sources',
  'pending_video_scrapes',
  'pending_actress_scrape_resources',
  'pending_actress_scrape_conflicts',
  'pending_actress_scrapes',
  'pending_actress_name_claims',
  'pending_scan_resources',
  'pending_scan_groups',
  'pending_local_file_deletions',
  'library_unrecognized_files',
  'library_scan_runs',
  'catalog_image_file_jobs',
  'catalog_image_uploads',
  'catalog_network_root_history',
  'catalog_network_roots',
  'catalog_root_markers',
  'catalog_maintenance_plans',
  'catalog_operation_receipts',
  'library_root_cleanup_jobs',
  'agent_metadata_draft_resources',
  'agent_metadata_drafts',
  'agent_approvals',
  'agent_artifacts',
  'agent_tool_ledger',
  'agent_execution_history',
  'agent_product_journal',
  'agent_operations',
  'agent_resource_cleanup',
  'agent_runs'
]

const SETTINGS_DELETE_PREFIXES = ['play-grant:', 'play-token:', 'migration-', 'server.personalCover.', 'server.pendingCover.']

export function stripExportSecrets(database: Database.Database): void {
  for (const table of EXPORT_DELETE_TABLES) {
    const exists = database
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(table) as { ok: number } | undefined
    if (!exists) continue
    database.exec(`DELETE FROM "${table}"`)
  }
  const rows = database.prepare('SELECT key FROM catalog_settings').all() as Array<{ key: string }>
  const del = database.prepare('DELETE FROM catalog_settings WHERE key = ?')
  for (const row of rows) {
    if (SETTINGS_DELETE_PREFIXES.some((prefix) => row.key.startsWith(prefix))) {
      del.run(row.key)
    }
  }
}

function sourcePathApi(platform: string): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix
}

function relativizeLocator(locator: string, rootPath: string, platform: string): string | null {
  const api = sourcePathApi(platform)
  const relative = api.relative(api.normalize(rootPath), api.normalize(locator))
  if (!relative || relative.startsWith('..') || api.isAbsolute(relative)) return null
  return relative
}

function joinOnTarget(rootPath: string, relative: string, sourcePlatform: string): string {
  const api = sourcePathApi(sourcePlatform)
  const parts = relative.split(api.sep).filter((part) => part.length > 0 && part !== '.')
  if (parts.some((part) => part === '..')) {
    throw structuredError('INVALID_INPUT', '映射根下的本地资源无法按源平台重写路径')
  }
  return path.join(rootPath, ...parts)
}

function promotePrimary(database: Database.Database, libraryId: number, videoId: number): void {
  const remaining = database
    .prepare('SELECT * FROM video_resources WHERE library_id = ? AND video_id = ?')
    .all(libraryId, videoId) as VideoResource[]
  if (remaining.some(row => row.is_primary && !row.is_missing && (row.part_number ?? 1) === 1)) return
  // Mapped files still carry source-host paths here. Only use catalog eligibility.
  const next = selectPrimaryVideoResourceCandidate(remaining, () => true)
  database
    .prepare('UPDATE video_resources SET is_primary = 0 WHERE library_id = ? AND video_id = ?')
    .run(libraryId, videoId)
  if (next) {
    database.prepare('UPDATE video_resources SET is_primary = 1 WHERE id = ?').run(next.id)
  }
}

export function applyBackupTransforms(
  database: Database.Database,
  mappings: RootMapping[],
  mounts: Readonly<Record<string, string>>,
  sourcePlatform: string,
  autoCleanupDisabledLibraryIds: number[]
): void {
  const roots = database
    .prepare(
      `SELECT r.id, r.library_id, r.path, l.name
         FROM media_library_roots r
         JOIN media_libraries l ON l.id = r.library_id`
    )
    .all() as Array<{ id: number; library_id: number; path: string; name: string }>
  const { mapped, errors } = validateMappings(mappings, roots)
  if (errors.length > 0) {
    throw structuredError('INVALID_INPUT', '根映射无效，不能降级为不映射', { field: 'mappings' })
  }
  for (const mapping of mappings) {
    if (!mounts[mapping.targetMountSelectionId]) {
      throw structuredError('INVALID_INPUT', '目标挂载不存在，不能降级为不映射', {
        field: 'targetMountSelectionId'
      })
    }
  }
  const omittedIds = roots.filter((root) => !mapped.has(root.id)).map((root) => root.id)
  const omitted = new Set(omittedIds)

  const resources = database
    .prepare(
      `SELECT id, library_id, video_id, root_id, kind, locator, strm_source_path
         FROM video_resources`
    )
    .all() as Array<{
    id: number
    library_id: number
    video_id: number
    root_id: number | null
    kind: string
    locator: string
    strm_source_path: string | null
  }>

  const personal = new Set((database.prepare("SELECT id FROM media_libraries WHERE production_type='personal'").all() as {id:number}[]).map(row => row.id))
  if (resources.some(r => personal.has(r.library_id) && (r.kind === 'local' || r.strm_source_path)
    && (r.root_id == null || !mapped.has(r.root_id)))) {
    throw structuredError('INVALID_INPUT', '个人拍摄库的所有文件来源必须完成目录映射，请补齐映射后恢复。')
  }

  const touched = new Set<string>()
  const convert = database.prepare(
    `UPDATE video_resources
        SET strm_source_path = NULL, source_identity = NULL, root_id = NULL
      WHERE id = ?`
  )
  const detachRoot = database.prepare('UPDATE video_resources SET root_id = NULL WHERE id = ?')
  const removeLocal = database.prepare('DELETE FROM video_resources WHERE id = ? AND kind = ?')

  for (const resource of resources) {
    const unmapped = resource.root_id == null || omitted.has(resource.root_id)
    if (!unmapped) continue
    const member = `${resource.library_id}:${resource.video_id}`
    if (resource.kind === 'local') {
      removeLocal.run(resource.id, 'local')
      touched.add(member)
      continue
    }
    if (resource.strm_source_path) {
      convert.run(resource.id)
      touched.add(member)
      continue
    }
    if (resource.root_id != null) detachRoot.run(resource.id)
  }

  for (const member of touched) {
    const [libraryId, videoId] = member.split(':').map(Number)
    promotePrimary(database, libraryId, videoId)
  }

  for (const root of roots) {
    if (!omitted.has(root.id)) continue
    database.prepare('DELETE FROM media_library_roots WHERE id = ?').run(root.id)
  }

  // The explicit root mapping changes host paths, not the referenced edition.
  const restoreKey = database.prepare('UPDATE video_note_sources SET source_key = ? WHERE resource_id = ?')
  const usedNormalized = new Set<string>()
  for (const root of roots) {
    const mountId = mapped.get(root.id)
    if (!mountId) continue
    const mountPath = mounts[mountId]
    const identity = resolveMediaLibraryRootIdentity(mountPath)
    if (!identity.normalizedPath || usedNormalized.has(identity.normalizedPath)) {
      throw structuredError('IDENTITY_CONFLICT', '目标挂载路径大小写或别名冲突')
    }
    usedNormalized.add(identity.normalizedPath)
    const locals = database
      .prepare(
        `SELECT id, locator, source_key FROM video_resources LEFT JOIN video_note_sources ON resource_id = id
          WHERE root_id = ? AND kind = 'local'`
      )
      .all(root.id) as Array<{ id: number; locator: string; source_key: string }>
    for (const local of locals) {
      const relative = relativizeLocator(local.locator, root.path, sourcePlatform)
      if (relative == null) {
        throw structuredError('INVALID_INPUT', '映射根下的本地资源无法按源平台重写路径')
      }
      const nextLocator = joinOnTarget(identity.path, relative, sourcePlatform)
      const sourceIdentity = buildVideoResourceSourceIdentity({
        kind: 'local',
        locator: nextLocator
      })
      database
        .prepare(
          'UPDATE video_resources SET locator = ?, source_identity = ?, resource_key = ? WHERE id = ?'
        )
        .run(nextLocator, sourceIdentity, sourceIdentity, local.id)
      restoreKey.run(local.source_key, local.id)
    }
    const strms = database
      .prepare(
        `SELECT id, strm_source_path, source_key FROM video_resources LEFT JOIN video_note_sources ON resource_id = id
          WHERE root_id = ? AND strm_source_path IS NOT NULL`
      )
      .all(root.id) as Array<{ id: number; strm_source_path: string; source_key: string }>
    for (const strm of strms) {
      const relative = relativizeLocator(strm.strm_source_path, root.path, sourcePlatform)
      if (relative == null) {
        throw structuredError('INVALID_INPUT', '映射根下的 STRM 源路径无法按源平台重写')
      }
      const nextPath = joinOnTarget(identity.path, relative, sourcePlatform)
      const sourceIdentity = buildVideoResourceSourceIdentity({
        kind: 'direct',
        locator: nextPath,
        strmSourcePath: nextPath
      })
      database
        .prepare(
          `UPDATE video_resources
              SET strm_source_path = ?, source_identity = ?, resource_key = ?
            WHERE id = ?`
        )
        .run(nextPath, sourceIdentity, sourceIdentity, strm.id)
      restoreKey.run(strm.source_key, strm.id)
    }
    database
      .prepare(
        `UPDATE media_library_roots
            SET path = ?, normalized_path = ?, real_path = ?, normalized_real_path = ?,
                device_id = ?, inode = ?, updated_at = ?
          WHERE id = ?`
      )
      .run(
        identity.path,
        identity.normalizedPath,
        identity.realPath,
        identity.normalizedRealPath,
        identity.deviceId,
        identity.inode,
        new Date().toISOString(),
        root.id
      )
  }

  const disable = database.prepare(
    `UPDATE media_library_configs
        SET remove_resource_less_memberships = 0, revision = revision + 1
      WHERE library_id = ? AND remove_resource_less_memberships = 1`
  )
  for (const libraryId of autoCleanupDisabledLibraryIds) disable.run(libraryId)
  // Root mapping is complete: preserve one affiliation even if all local files were omitted.
  for (const member of touched) {
    const [libraryId, videoId] = member.split(':').map(Number)
    pruneEmptyVideoMembership(libraryId, videoId, database)
  }
}
