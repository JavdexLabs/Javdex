import { isNetworkMount, shareDirectory } from './networkSource'
import { resolveLibraryMediaMounts } from '@library/runtime/host'
import type { CreateMediaLibraryInput, MediaLibraryDetail, MediaLibraryRoot } from '@shared/mediaLibraryTypes'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import type { NetworkRootRequest, NetworkRootPreviewRequest, NetworkRootPreview } from '@shared/networkRoot'
import { structuredError } from '@shared/protocol/errors'
import { getDb } from '@library/db/database'
import {
  addMediaLibraryRoot, findManagedMediaLibraryRootConflict, getMediaLibraryDetail,
  getMediaLibraryRoot, readRootImpact, resolveMediaLibraryRootPath
} from '@library/db/mediaLibraryRepo'
import { hasOpenCatalogMaintenance } from '@library/catalog/catalogTasks'
import { digestRequest } from '@library/catalog/catalogSecrets'
import { maintenanceTaskGate } from './maintenanceTaskGate'
import {
  initializeJavdexRootMarker, isJavdexRootInitialized, JAVDEX_ROOT_MARKER, markJavdexRootInitialized
} from './javdexRootMarker'
import { isPathUnderRoot } from './libraryPathUtils'
import { resolveLocalMountSelectionPath, resolveMountSelectionPath, selectionRevision } from './mountSelection'
import {
  checkFdMount, currentMount, MountProblem, networkProblem, pinMount, readMarker,
  readNetworkBinding, requireResponsiveMount, rootMarkerBody
} from './networkMount'

type PreviewLease = { fd: number; digest: string; until: number; timer: NodeJS.Timeout }
const leases = new Map<string, PreviewLease>()

function release(token: string): void {
  const lease = leases.get(token)
  if (!lease) return
  leases.delete(token)
  clearTimeout(lease.timer)
  fs.closeSync(lease.fd)
}

export function releaseNetworkPreviews(): void {
  for (const token of leases.keys()) release(token)
}

function invalid(message: string): never {
  throw structuredError('INVALID_INPUT', message)
}

function sample(dir: string, file: string, size: number | null, id: string): boolean {
  if (!isPathUnderRoot(file, dir) || path.resolve(file) !== file || currentMount(file).id !== id) return false
  try {
    if (fs.realpathSync.native(file) !== file) return false
    const stat = fs.lstatSync(file)
    return stat.isFile() && (size == null || size === stat.size)
  } catch { return false }
}

function inspect(request: NetworkRootPreviewRequest, owner: string) {
  const db = getDb()
  const { action } = request
  const library = action === 'create' ? null : getMediaLibraryDetail(request.libraryId)
  if (action !== 'create' && library?.status !== 'active') invalid('请先启用媒体库')
  const root = 'rootId' in request ? library?.roots.find(item => item.id === request.rootId) : null
  if (root === undefined || (root && !['disabled', 'active'].includes(root.state))) invalid('该目录不可操作')
  const binding = root && readNetworkBinding(root.id)
  const dir = 'mountSelectionId' in request ? resolveMountSelectionPath(request.mountSelectionId, request.relativePath) : root!.path
  if (!Object.values(resolveLibraryMediaMounts()).some(parent => isPathUnderRoot(dir, parent))) {
    invalid('目录不在服务端允许的媒体挂载内')
  }
  const result: NetworkRootPreview = {
    revision: library?.revision ?? 0, path: dir, previousSource: binding?.source ?? null, source: null, marker: 'invalid',
    writable: false, resourceCount: 0, pendingScanResourceCount: 0, unrecognizedFileCount: 0, samples: [], blockers: []
  }
  const block = (message: string): void => { result.blockers.push(message) }
  const mount = currentMount(dir)
  requireResponsiveMount(mount, dir)
  if ('selectionRevision' in request && request.selectionRevision && request.selectionRevision !== selectionRevision(dir, mount)) {
    throw structuredError('VERSION_CONFLICT', '目录或挂载已变化，请重新选择目录')
  }
  const identity = resolveMediaLibraryRootPath(dir)
  if (!identity.deviceId || !identity.inode || identity.realPath !== dir || (root && root.realPath !== dir)) {
    throw new MountProblem('请恢复实际目录，不能使用符号链接或未挂载路径')
  }
  const local = action === 'register' || action === 'restoreLocal'
  result.source = mount.source
  result.storage = mount.storage
  if (local) {
    if (isNetworkMount(mount.type)) invalid('请先恢复原本地挂载，再核验目录身份')
    if (action === 'register' && binding) block('此目录已登记')
    if (action === 'restoreLocal' && !binding?.local_device) block('没有可恢复的本地绑定')
    if (identity.deviceId !== (binding?.local_device ?? root?.deviceId) ||
        identity.inode !== (binding?.local_inode ?? root?.inode)) {
      throw new MountProblem('原目录身份不符，请回原端登记后再迁移', true)
    }
  } else if (!mount.source) {
    throw new MountProblem('无法核验网络来源。请检查 SSHFS、SMB 2.1/3.x 或 NFS 3/4.x 挂载和共享路径')
  }
  if (root && !binding && action !== 'register') block('请先在可信的原目录登记标识')
  if (root && db.prepare("SELECT 1 FROM library_root_cleanup_jobs WHERE root_id=? AND state <> 'completed'").get(root.id)) {
    block('请先处理目录清理任务')
  }
  const fd = pinMount(dir, mount.id)
  try {
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.X_OK)
    const marker = readMarker(dir, mount.id)
    result.marker = marker.state
    if (marker.state === 'invalid') block('标识格式无效，请核对原目录')
    if (binding && binding.root_uuid !== marker.uuid) block('标识丢失或不符，请恢复原始标识')
    if (root && isJavdexRootInitialized(root.libraryId, root.id) && marker.state === 'missing') block('原标记丢失，请恢复原始标记')
    if (marker.uuid && db.prepare('SELECT 1 FROM catalog_network_roots WHERE root_uuid=? AND root_id<>?')
      .get(marker.uuid, root?.id ?? -1)) block('该标识已由其他目录使用')
    if (findManagedMediaLibraryRootConflict(identity, root?.id)) block('目录与已管理的来源重叠')
    if (!local && mount.source) {
      const sources = db.prepare('SELECT source FROM catalog_network_roots WHERE root_id<>? AND source IS NOT NULL')
        .all(root?.id ?? -1) as { source: string }[]
      const selected = shareDirectory(mount.source)
      if (sources.some(({ source }) => {
        const existing = shareDirectory(source)
        return existing.startsWith(selected) || selected.startsWith(existing)
      })) block('同一共享目录已绑定')
    }
    try {
      fs.accessSync(dir, fs.constants.W_OK)
      if (marker.state === 'empty') fs.accessSync(path.join(dir, JAVDEX_ROOT_MARKER), fs.constants.W_OK)
      result.writable = !mount.readOnly
    } catch { /* A pre-provisioned identifier also works on read-only storage. */ }
    if (!result.writable && !marker.uuid) block('只读目录须先在存储端预置有效的 .javdex-root 标识')
    const impact = root ? readRootImpact(root.libraryId, root.id, mount.instance) : null
    if (root && impact) {
      result.resourceCount = impact.resourceCount
      result.pendingScanResourceCount = impact.pendingScanResourceCount
      result.unrecognizedFileCount = impact.unrecognizedFileCount
      const files = db.prepare(`SELECT coalesce(strm_source_path, locator) AS file,
        CASE WHEN kind='local' THEN size_bytes END AS size FROM video_resources WHERE root_id=? ORDER BY id LIMIT 5`)
        .all(root.id) as { file: string; size: number | null }[]
      if (!result.blockers.length) result.samples = files.map(({ file, size }) => ({
        name: isPathUnderRoot(file, dir) ? path.relative(dir, file) : path.basename(file), matched: sample(dir, file, size, mount.id)
      }))
      if ((action === 'bind' || action === 'restoreLocal') &&
          result.samples.length && !result.samples.some(item => item.matched)) {
        block('没有匹配的原有文件样本，请核对共享目录')
      }
    }
    if (action === 'confirmEmpty' && (!binding || binding.empty_mount !== mount.instance ||
        binding.source !== mount.source || binding.empty_permit || result.samples.some(item => item.matched))) {
      block('清理范围已变化，请重新扫描')
    }
    const digest = digestRequest({ owner, request, result, marker, binding, identity, impact, mount: mount.instance,
      config: library?.config.revision, root })
    return { action, result, digest, fd, mount, identity, impact, root, binding, uuid: marker.uuid }
  } catch (error) { fs.closeSync(fd); throw error }
}

export function previewNetworkRoot(request: NetworkRootPreviewRequest, owner: string): NetworkRootPreview {
  try {
    const { result, fd, digest } = inspect(request, owner)
    if (result.blockers.length) {
      fs.closeSync(fd)
      return result
    }
    // A wizard may stay open for a long time. Keep no descriptors or leases while
    // editing. Re-inspect every selection in the create transaction before writing.
    if (request.action === 'create') {
      fs.closeSync(fd)
      return { ...result, networkConfirmation: digest }
    }
    if (leases.size >= 32) release(leases.keys().next().value!)
    const token = randomUUID()
    const timer = setTimeout(() => release(token), 120000)
    timer.unref()
    leases.set(token, { fd, digest, timer, until: Date.now() + 120000 })
    return { ...result, token }
  } catch (error) {
    if (error instanceof MountProblem) invalid(error.message)
    if (error instanceof Error && 'code' in error && String(error.code).startsWith('E')) invalid(networkProblem(error).message)
    throw error
  }
}

// Keep the original catalog, including credentials, audit and SQLite sequences, on
// the exclusive data volume. This is not a portable export or a restore operation.
function backupCatalog(token: string): void {
  const db = getDb()
  if (!db.name || db.memory) invalid('请使用可备份的本地资料库')
  const folder = path.join(path.dirname(db.name), 'network-root-backups')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = path.join(folder, token + '.db')
  try {
    db.prepare('VACUUM INTO ?').run(file)
    fs.chmodSync(file, 0o600)
    const copy = new Database(file, { readonly: true, fileMustExist: true })
    try {
      if (copy.pragma('integrity_check', { simple: true }) !== 'ok' || (copy.pragma('foreign_key_check') as unknown[]).length ||
          copy.pragma('user_version', { simple: true }) !== db.pragma('user_version', { simple: true })) {
        invalid('资料库备份未通过完整性检查')
      }
    } finally { copy.close() }
  } catch { invalid('无法验证迁移保护备份，请检查本地资料盘空间和权限') }
}

function writeMarker(plan: ReturnType<typeof inspect>, uuid: string, directoryFd: number): () => void {
  if (plan.uuid) return () => {}
  // The lease lives through commit/rollback, even if the mount is detached.
  const dir = `/proc/self/fd/${directoryFd}`
  const file = path.join(dir, JAVDEX_ROOT_MARKER)
  const create = plan.result.marker === 'missing'
  const flags = fs.constants.O_NOFOLLOW | fs.constants.O_WRONLY | (create ? fs.constants.O_CREAT | fs.constants.O_EXCL : 0)
  const fd = fs.openSync(file, flags, 0o644)
  const undo = () => {
    if (readMarker(dir, plan.mount.id).uuid !== uuid) return
    if (create) fs.unlinkSync(file)
    else fs.truncateSync(file, 0)
  }
  try {
    checkFdMount(fd, plan.mount.id)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size !== 0) invalid('目录标识已变化，请重新预览')
    try {
      fs.writeFileSync(fd, rootMarkerBody(uuid))
      fs.fsyncSync(fd)
    } catch (error) {
      if (create) {
        if (fs.lstatSync(file).ino === stat.ino) fs.unlinkSync(file)
      } else fs.ftruncateSync(fd, 0)
      throw error
    }
  } finally { fs.closeSync(fd) }
  return undo
}

type Plan = ReturnType<typeof inspect>

function saveBinding(plan: Plan, root: MediaLibraryRoot, uuid: string): void {
  const db = getDb()
  const { mount, result, binding, identity } = plan
  const action = plan.action === 'create' ? 'add' : plan.action
  const { libraryId } = root
  const source = action === 'register' || action === 'restoreLocal' ? null : mount.source
  const key = randomUUID()
  if (action === 'confirmEmpty') {
    db.prepare('UPDATE catalog_network_roots SET empty_permit=?, binding_id=? WHERE root_id=?')
      .run(plan.impact!.impactRevision, key, root.id)
  } else {
    // A new library has no lost records to recover. Let the wizard decide when
    // to scan it, leaving verified_at empty until the first complete scan.
    const verifiedMount = plan.action === 'create' ? mount.instance : null
    db.prepare(`INSERT INTO catalog_network_roots(root_id,root_uuid,binding_id,source,local_device,local_inode,last_count,last_device,last_inode,verified_mount)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(root_id) DO UPDATE SET binding_id=excluded.binding_id,
      source=excluded.source, verified_mount=NULL, verified_at=NULL, empty_mount=NULL, empty_permit=NULL,
      last_issue=NULL, last_device=excluded.last_device, last_inode=excluded.last_inode,
      last_count=max(last_count,excluded.last_count)`)
      .run(root.id, uuid, key, source, plan.root?.deviceId ?? null, plan.root?.inode ?? null, result.resourceCount,
        identity.deviceId, identity.inode, verifiedMount)
  }
  if (plan.root) {
    const now = new Date().toISOString()
    db.prepare('UPDATE media_library_roots SET device_id=?, inode=?, updated_at=? WHERE id=?')
      .run(identity.deviceId, identity.inode, now, root.id)
    db.prepare('UPDATE media_libraries SET revision=revision+1,updated_at=? WHERE id=?').run(now, libraryId)
  }
  markJavdexRootInitialized(libraryId, root.id)
  db.prepare(`INSERT INTO catalog_network_root_history(root_id, action, binding_id, source, previous_source, device, inode)
    VALUES(?,?,?,?,?,?,?)`)
    .run(root.id, action, key, source, binding?.source ?? null, identity.deviceId, identity.inode)
  if (currentMount(result.path).instance !== mount.instance || readMarker(result.path, mount.id).uuid !== uuid) {
    invalid('写入期间挂载发生变化，请重新核验')
  }
}

// All selected directories join a single catalog mutation, including marker
// rollback when a later directory or the mutation receipt fails.
export function createLibraryFromMounts<T>(
  input: CreateMediaLibraryInput, owner: string | undefined,
  create: (fields: CreateMediaLibraryInput) => MediaLibraryDetail,
  commit: (apply: () => MediaLibraryDetail) => T
): T {
  const plans = new Map<string, Plan>()
  const undo: (() => void)[] = []
  try {
    return commit(() => {
      const { remoteRoots = [], ...fields } = input
      const shares: string[] = []
      const markers = new Set<string>()
      const roots = remoteRoots.map(selection => {
        const { mountSelectionId, relativePath, selectionRevision, networkConfirmation } = selection
        if (!networkConfirmation) {
          return { path: resolveLocalMountSelectionPath(selection) }
        }
        if (!owner) throw structuredError('AUTH_REQUIRED', '请使用配对管理端确认网络目录')
        if (!selectionRevision || relativePath == null) invalid('缺少核验信息，请重新选择网络目录')
        if (hasOpenCatalogMaintenance()) throw structuredError('MAINTENANCE_BUSY', '请等待扫描和文件任务完成')
        const plan = inspect({ action: 'create', mountSelectionId, relativePath, selectionRevision }, owner)
        const { result, uuid } = plan
        if (plans.has(result.path)) {
          fs.closeSync(plan.fd)
          invalid('来源目录重复，请移除重复项')
        }
        plans.set(result.path, plan)
        if (result.blockers.length) invalid(result.blockers.join('。'))
        if (!result.source || networkConfirmation !== plan.digest) {
          throw structuredError('VERSION_CONFLICT', '网络目录或标识已变化，请重新选择目录')
        }
        const share = shareDirectory(result.source)
        if (shares.some(other => other.startsWith(share) || share.startsWith(other)) || (uuid && markers.has(uuid))) {
          invalid('所选共享目录重叠或标识重复，请核对来源')
        }
        shares.push(share)
        if (uuid) markers.add(uuid)
        return { path: result.path }
      })
      const library = create({ ...fields, roots })
      for (const root of library.roots) {
        const plan = plans.get(root.path)
        if (plan) {
          if (currentMount(root.path).instance !== plan.mount.instance ||
              root.deviceId !== plan.identity.deviceId || root.inode !== plan.identity.inode) {
            invalid('网络目录已变化，请重新选择目录')
          }
          const uuid = plan.uuid ?? randomUUID()
          undo.push(writeMarker(plan, uuid, plan.fd))
          saveBinding(plan, root, uuid)
        } else {
          const dir = resolveLocalMountSelectionPath(remoteRoots[root.position])
          if (dir !== root.path) invalid('来源目录已变化，请重新选择')
          const rollback = initializeJavdexRootMarker(dir)
          if (rollback) undo.push(rollback)
          markJavdexRootInitialized(library.id, root.id)
        }
      }
      return getMediaLibraryDetail(library.id)!
    })
  } catch (error) {
    for (const restore of undo.reverse()) {
      try { restore() } catch { /* Preserve the original failure. */ }
    }
    if (error instanceof MountProblem) invalid(error.message)
    throw error
  } finally {
    for (const plan of plans.values()) fs.closeSync(plan.fd)
  }
}

export function commitNetworkRoot<T>(
  request: NetworkRootRequest, token: string, revision: number, owner: string,
  commit: (apply: () => MediaLibraryRoot) => T
): T {
  return maintenanceTaskGate.runSync('resource-maintenance', () => {
    const lease = leases.get(token)
    let undo: (() => void) | undefined
    try {
      if (lease && request.action !== 'add') {
        if (hasOpenCatalogMaintenance()) throw structuredError('MAINTENANCE_BUSY', '请等待扫描和文件任务完成')
        if (lease.until < Date.now()) invalid('预览已过期，请重新检查目录')
        const before = inspect(request, owner)
        fs.closeSync(before.fd)
        if (lease.digest !== before.digest || revision !== before.result.revision) {
          throw structuredError('VERSION_CONFLICT', '挂载、标识或资料库已变化，请重新预览')
        }
        backupCatalog(token)
      }
      return commit(() => {
        if (!lease || lease.until < Date.now()) invalid('预览已过期，请重新检查目录')
        if (hasOpenCatalogMaintenance()) throw structuredError('MAINTENANCE_BUSY', '请等待扫描和文件任务完成')
        const plan = inspect(request, owner)
        try {
          const { result } = plan
          if (result.blockers.length || lease.digest !== plan.digest || revision !== result.revision) {
            throw structuredError('VERSION_CONFLICT', '挂载、标识或资料库已变化，请重新预览')
          }
          const { libraryId } = request
          const uuid = plan.uuid ?? randomUUID()
          undo = writeMarker(plan, uuid, lease.fd)
          const root = plan.root ?? addMediaLibraryRoot({ libraryId, expectedRevision: revision, root: { path: result.path } })
          saveBinding(plan, root, uuid)
          return getMediaLibraryRoot(libraryId, root.id)!
        } finally { fs.closeSync(plan.fd) }
      })
    } catch (error) {
      undo?.()
      if (error instanceof MountProblem) invalid(error.message)
      throw error
    } finally { release(token) }
  })
}
