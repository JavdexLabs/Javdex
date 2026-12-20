import { probeMountDirectory, stopNetworkProbes } from './networkProbe'
import { isNetworkMount, networkSource } from './networkSource'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { MediaLibraryRoot } from '@shared/mediaLibraryTypes'
import type { NetworkRootStatus } from '@shared/networkRoot'
import { getDb } from '@library/db/database'
import { JAVDEX_ROOT_MARKER } from './javdexRootMarker'

export interface NetworkBinding {
  root_id: number
  binding_id: string
  root_uuid: string
  source: string | null
  local_device: string | null
  local_inode: string | null
  verified_mount: string | null
  last_issue: string | null
  last_device: string | null
  last_inode: string | null
  empty_permit: string | null
  empty_mount: string | null
  last_count: number
  verified_at: string | null
}

export function readNetworkBinding(rootId: number): NetworkBinding | undefined {
  return getDb().prepare('SELECT * FROM catalog_network_roots WHERE root_id = ?').get(rootId) as NetworkBinding | undefined
}

export class MountProblem extends Error {
  constructor(message: string, readonly conflict = false) { super(message) }
}

function decode(value: string): string {
  return value.replace(/\\(040|011|012|134)/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)))
}

function below(parent: string, file: string): boolean {
  return parent === '/' || file === parent || file.startsWith(parent + '/')
}

// Mount IDs are namespace-local and may be reused after unmount. Pin the directory
// during previews/scans and invalidate scan baselines on a server restart.
const processInstance = randomUUID()
export function parseMountInfo(text: string, dir: string) {
  const matches = []
  for (const line of text.trim().split('\n')) {
    const fields = line.split(' ')
    const separator = fields.indexOf('-')
    if (separator < 6 || !fields[separator + 2] || !/^\d+$/.test(fields[0]) ||
        !fields[3].startsWith('/') || !fields[4].startsWith('/')) throw new MountProblem('无法核对挂载来源')
    const point = decode(fields[4])
    if (!below(point, dir)) continue
    const options = decode(fields[separator + 3] ?? '')
    matches.push({
      point, id: fields[0], device: fields[2], subpath: decode(fields[3]),
      type: fields[separator + 1], remote: decode(fields[separator + 2]), options,
      readOnly: fields[5].split(',').includes('ro') || options.split(',').includes('ro')
    })
  }
  const [mount, second] = matches.sort((a, b) => b.point.length - a.point.length)
  if (!mount || mount.point === second?.point) throw new MountProblem('挂载来源不明确，请检查宿主机挂载')
  const proof = networkSource(mount, dir)
  const { options: _options, ...metadata } = mount
  const instance = createHash('sha256').update([processInstance, mount.id, mount.device, mount.point,
    mount.type, mount.remote, mount.subpath, proof?.storage.version, mount.readOnly].join('\0')).digest('hex')
  return { ...metadata, instance, source: proof?.source ?? null, storage: proof?.storage }
}

// Two consecutive unmounts can restore the entire mountinfo row, including
// mount ID and device number. Inotify loses its watch on the original filesystem
// on unmount. Use this only to invalidate stale plans, never as proof of origin.
// A permanent open directory descriptor would prevent normal host unmounts.
type ObservedMount = { metadata: string; instance: string; watch?: fs.FSWatcher; ready: Set<string> }
const observedMounts = new Map<string, ObservedMount>()

function forgetMount(point: string, observed: ObservedMount): void {
  if (observedMounts.get(point) !== observed) return
  observedMounts.delete(point)
  observed.watch?.close()
}

export function releaseMountObservers(): void {
  stopNetworkProbes()
  for (const [point, observed] of observedMounts) forgetMount(point, observed)
}

export function currentMount(dir: string) {
  if (process.platform !== 'linux') throw new MountProblem('仅 Linux 服务端可核验网络挂载')
  const mount = parseMountInfo(fs.readFileSync('/proc/self/mountinfo', 'utf8'), dir)
  const { point } = mount
  const previous = observedMounts.get(point)
  if (previous && previous.metadata !== mount.instance) forgetMount(point, previous)
  if (!mount.source) return mount
  const entry = observedMounts.get(point) ?? { metadata: mount.instance, instance: randomUUID(), ready: new Set<string>() }
  observedMounts.set(point, entry)
  if (mount.type === 'fuse.sshfs') observe(point, entry)
  return { ...mount, instance: entry.instance }
}

function observe(point: string, entry: ObservedMount): void {
  if (entry.watch) return
  const watch = fs.watch(point, { persistent: false })
  entry.watch = watch
  watch.on('change', (event, name) => {
    if (!name || (event === 'rename' && name === path.basename(point))) forgetMount(point, entry)
  })
  watch.on('error', () => forgetMount(point, entry))
}

// Reading mountinfo must stay safe even for a disconnected server. Install the
// watch only after a successful I/O probe, and discard the generation on loss.
export async function probeNetworkPath(dir: string): Promise<boolean> {
  if (process.platform !== 'linux') return true
  try {
    const mount = currentMount(dir)
    if (!isNetworkMount(mount.type) || mount.type === 'fuse.sshfs') return true
    const entry = observedMounts.get(mount.point)
    if (!entry || entry.instance !== mount.instance) return false
    const result = await probeMountDirectory(dir, mount)
    if (result !== 'ready') {
      entry.ready.delete(dir)
      if (result === 'timeout') forgetMount(mount.point, entry)
      return false
    }
    if (currentMount(dir).instance !== entry.instance) return false
    observe(mount.point, entry)
    entry.ready.add(dir)
    return true
  } catch { return false }
}

export function probeResourceMount(db: ReturnType<typeof getDb>, libraryId: number, resourceId: number) {
  const dir = db.prepare('SELECT r.path FROM video_resources v JOIN media_library_roots r ON r.id=v.root_id ' +
    'JOIN catalog_network_roots n ON n.root_id=r.id WHERE v.library_id=? AND v.id=?')
    .pluck().get(libraryId, resourceId) as string | undefined
  if (dir) return probeNetworkPath(dir)
}

export function requireResponsiveMount(mount: ReturnType<typeof currentMount>, dir: string): void {
  if (!isNetworkMount(mount.type)) return
  const entry = observedMounts.get(mount.point)
  if (!entry?.watch || entry.instance !== mount.instance || (mount.type !== 'fuse.sshfs' && !entry.ready.has(dir))) {
    throw new MountProblem('无法核验网络挂载，请检查协议版本、连接和目录权限')
  }
}

export function checkFdMount(fd: number, id: string): void {
  const current = /^mnt_id:\s*(\d+)$/m.exec(fs.readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8'))
  if (current?.[1] !== id) throw new MountProblem('挂载实例已变化，请重新核验', true)
}

export function pinMount(dir: string, id: string): number {
  if (fs.realpathSync.native(dir) !== dir) throw new MountProblem('目录包含符号链接，请选择实际目录', true)
  const fd = fs.openSync(dir, fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY)
  try {
    checkFdMount(fd, id)
    return fd
  } catch (error) {
    fs.closeSync(fd)
    throw error
  }
}

export function rootMarkerBody(uuid: string): string {
  return JSON.stringify({ version: 1, rootUuid: uuid }) + '\n'
}

export function readMarker(dir: string, mountId: string) {
  const file = path.join(dir, JAVDEX_ROOT_MARKER)
  let stat: fs.Stats
  try { stat = fs.lstatSync(file) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing', uuid: null } as const
    throw error
  }
  const invalid = { state: 'invalid', uuid: null } as const
  if (!stat.isFile() || stat.size > 512) return invalid
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    checkFdMount(fd, mountId)
    if (!fs.fstatSync(fd).isFile()) return invalid
    const buffer = Buffer.alloc(513)
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0)
    if (length !== stat.size) return invalid
    if (!length) return { state: 'empty', uuid: null } as const
    let json
    try { json = JSON.parse(buffer.toString('utf8', 0, length)) } catch { return invalid }
    if (json?.version !== 1 || typeof json.rootUuid !== 'string' ||
        !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(json.rootUuid)) return invalid
    return { state: 'verified', uuid: json.rootUuid } as const
  } finally { fs.closeSync(fd) }
}

export function freezeNetworkMount(id: number, dir: string): Pick<MediaLibraryRoot, 'networkBinding'> {
  const binding = readNetworkBinding(id)
  if (!binding) return {}
  let instance: string | null = null
  try { instance = currentMount(dir).instance } catch { /* Unverifiable until a fresh snapshot. */ }
  return { networkBinding: { id: binding.binding_id, instance } }
}

export function checkNetworkRoot(root: Readonly<MediaLibraryRoot>, binding = readNetworkBinding(root.id)) {
  if (!binding || binding.binding_id !== root.networkBinding?.id) throw new MountProblem('目录绑定已变化，请刷新', true)
  const mount = currentMount(root.path)
  if (binding.source && !mount.source) throw new MountProblem('网络共享未挂载或来源不可查，请恢复挂载')
  if (binding.source && binding.source !== mount.source) throw new MountProblem('共享或子路径不符，请恢复原挂载', true)
  if (mount.instance !== root.networkBinding.instance) throw new MountProblem('挂载已变化，请重新扫描')
  if (root.realPath !== root.path) throw new MountProblem('目录路径已变化', true)
  requireResponsiveMount(mount, root.path)
  const fd = pinMount(root.path, mount.id)
  try {
    const stat = fs.fstatSync(fd, { bigint: true })
    if (!binding.source && (isNetworkMount(mount.type) || String(stat.dev) !== binding.local_device || String(stat.ino) !== binding.local_inode)) {
      throw new MountProblem('已登记原目录，请核对网络来源并确认转换', true)
    }
    if (readMarker(root.path, mount.id).uuid !== binding.root_uuid) throw new MountProblem('目录标识丢失、损坏或不匹配，请核对原目录', true)
    fs.accessSync(root.path, fs.constants.R_OK | fs.constants.X_OK)
    return { ...mount, observedDevice: String(stat.dev), observedInode: String(stat.ino) }
  } finally { fs.closeSync(fd) }
}

function pinWritableDirectory(root: Readonly<MediaLibraryRoot>, dir: string) {
  const mount = checkNetworkRoot(root)
  if (mount.readOnly) throw Object.assign(new MountProblem('共享以只读方式挂载'), { code: 'EROFS' })
  if (!below(root.path, dir) || path.normalize(dir) !== dir) {
    throw new MountProblem('目标目录不在已授权的可写共享内', true)
  }
  const fd = pinMount(dir, mount.id)
  const directory = `/proc/self/fd/${fd}`
  function validate(): void {
    const refreshed = checkNetworkRoot(root)
    const pinned = fs.fstatSync(fd, { bigint: true })
    const actual = fs.lstatSync(dir, { bigint: true })
    if (refreshed.id !== mount.id || refreshed.readOnly || !actual.isDirectory() ||
        pinned.dev !== actual.dev || pinned.ino !== actual.ino) {
      throw new MountProblem('目录已变化，请刷新后重试', true)
    }
  }
  return { fd, directory, validate, network: isNetworkMount(mount.type) }
}

// Anchor both sides of a rename to the same directory. A detached mount must
// never redirect a write into the directory underneath it.
export function withMediaDirectory<T>(
  root: Readonly<MediaLibraryRoot>, dir: string, apply: (directory: string) => T
): T {
  if (!root.networkBinding) return apply(dir)
  const pin = pinWritableDirectory(root, dir)
  try {
    pin.validate()
    return apply(pin.directory)
  } finally { fs.closeSync(pin.fd) }
}

/** A promise must settle before the descriptor (and its /proc alias) can be reused. */
export async function withWritableMediaDirectory<T>(
  root: Readonly<MediaLibraryRoot>, dir: string,
  apply: (directory: string, validate: () => void, network: boolean) => Promise<T>
): Promise<T> {
  if (!root.networkBinding) return apply(dir, () => {}, false)
  const pin = pinWritableDirectory(root, dir)
  try {
    pin.validate()
    return await apply(pin.directory, pin.validate, pin.network)
  } finally { fs.closeSync(pin.fd) }
}

export function networkProblem(error: unknown): MountProblem {
  if (error instanceof Error && error.cause instanceof MountProblem) return error.cause
  return error instanceof MountProblem ? error : new MountProblem('无法读取目录，请检查连接与访问权限')
}

export function networkStatus(root: MediaLibraryRoot): NetworkRootStatus {
  const binding = readNetworkBinding(root.id)!
  const base = { source: binding.source, checkedAt: new Date().toISOString(), canRestoreLocal: !!binding.local_device, verifiedAt: binding.verified_at }
  try {
    const mount = checkNetworkRoot(root, binding)
    const verified = { ...base, storage: mount.storage }
    if (!binding.source) return { ...base, state: 'registered', message: '原目录已登记，切换挂载后请确认网络来源' }
    if (binding.empty_mount === mount.instance && !binding.empty_permit) {
      return { ...verified, state: 'empty', message: '未发现任何媒体，已暂停清理，请核对共享', resourceCount: binding.last_count }
    }
    if (binding.verified_mount !== mount.instance) {
      return { ...verified, state: 'recovering', message: binding.last_issue
        ? `上次扫描未完成，${binding.last_issue}。将自动复扫` : '来源已验证，等待完整复扫' }
    }
    return { ...verified, state: 'online', message: '共享来源与目录标识一致' }
  } catch (error) {
    const problem = networkProblem(error)
    return { ...base, state: problem.conflict ? 'conflict' : 'offline', message: problem.message }
  }
}
