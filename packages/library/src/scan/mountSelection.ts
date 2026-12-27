import fs from 'node:fs'
import path from 'node:path'
import { structuredError } from '@shared/protocol/errors'
import type { MountSelection } from '@shared/manage/primitives'
import { digestRequest } from '@library/catalog/catalogSecrets'
import { resolveLibraryMediaMounts } from '@library/runtime/host'
import { currentMount, networkProblem, requireResponsiveMount } from './networkMount'
import { isNetworkMount } from './networkSource'
import type { BrowseMediaMountInput, BrowseMediaMountResult, MountStorage } from '@shared/mediaLibraryIpcContract'

function validSegment(segment: string): boolean {
  return Boolean(segment) && segment !== '.' && segment !== '..' && !segment.includes('\\') && !segment.includes(':')
}

export function mountSelection(mountSelectionId: string, relativePath = '') {
  const mounts = resolveLibraryMediaMounts()
  const configured = Object.hasOwn(mounts, mountSelectionId) ? mounts[mountSelectionId] : undefined
  if (!configured) {
    throw structuredError('INVALID_INPUT', '未知的媒体挂载选择', {
      field: 'root.mountSelectionId'
    })
  }
  const segments = relativePath === '' ? [] : relativePath.split('/')
  if (segments.some((segment) => !validSegment(segment)) || relativePath.length > 1024) {
    throw structuredError('INVALID_INPUT', '无效的媒体挂载子目录', { field: 'root.relativePath' })
  }
  return { configured, segments }
}

export function resolveMountSelectionPath(mountSelectionId: string, relativePath = ''): string {
  const { configured, segments } = mountSelection(mountSelectionId, relativePath)
  if (!fs.existsSync(configured)) {
    throw structuredError('INVALID_INPUT', '媒体挂载不存在或已卸载')
  }
  const root = fs.realpathSync.native(configured)
  let selected = root
  for (const segment of segments) {
    selected = path.join(selected, segment)
    try {
      if (fs.lstatSync(selected).isSymbolicLink()) {
        throw structuredError('INVALID_INPUT', '不能选择符号链接目录', { field: 'root.relativePath' })
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'INVALID_INPUT') throw error
      throw structuredError('INVALID_INPUT', '媒体挂载子目录不存在或无法访问', { field: 'root.relativePath' })
    }
  }
  const resolved = fs.realpathSync.native(selected)
  const remainder = path.relative(root, resolved)
  if (remainder === '..' || remainder.startsWith(`..${path.sep}`) || path.isAbsolute(remainder) || !fs.statSync(resolved).isDirectory()) {
    throw structuredError('INVALID_INPUT', '所选目录不在媒体挂载内', { field: 'root.relativePath' })
  }
  return resolved
}

type Mount = ReturnType<typeof currentMount>

// Storage pools can expose local media without a /dev/ backing path. An
// arbitrary FUSE provider, including one reporting /dev/fuse, is not proof.
const localFilesystems = new Set([
  'ext2', 'ext3', 'ext4', 'btrfs', 'xfs', 'zfs', 'overlay', 'tmpfs', 'ramfs', 'rootfs',
  'virtiofs', 'fuseblk', 'fuse.shfs', 'fuse.mergerfs'
])

// Bind the choice to the directory and its current mount, never to the path text alone.
export function selectionRevision(dir: string, mount: Mount | null): string {
  const stat = fs.statSync(dir, { bigint: true })
  return digestRequest({ dir, dev: String(stat.dev), ino: String(stat.ino), mount: mount?.instance ?? null })
}

function inspectStorage(dir: string): MountStorage {
  try {
    const mount = process.platform === 'linux' ? currentMount(dir) : null
    if (mount && isNetworkMount(mount.type)) {
      if (!mount.storage) return { kind: 'unavailable', message: '无法核验共享来源，请检查挂载路径和协议版本。' }
      requireResponsiveMount(mount, dir)
      const { protocol, version } = mount.storage
      return { kind: 'network', protocol, version, revision: selectionRevision(dir, mount) }
    }
    if (mount && !localFilesystems.has(mount.type) &&
        (!mount.remote.startsWith('/dev/') || mount.remote === '/dev/fuse' || mount.type.startsWith('fuse.'))) {
      return { kind: 'unavailable', message: '无法确认此挂载的存储类型，请检查服务端挂载。' }
    }
    return { kind: 'local', revision: selectionRevision(dir, mount) }
  } catch (error) {
    return { kind: 'unavailable', message: networkProblem(error).message }
  }
}

/** A local marker cannot establish the identity of a share after a remount. */
export function resolveLocalMountSelectionPath(
  { mountSelectionId, relativePath, selectionRevision }: MountSelection,
  networkMessage = '此目录属于网络存储，请重新选择目录以自动核验来源'
): string {
  const dir = resolveMountSelectionPath(mountSelectionId, relativePath)
  const storage = inspectStorage(dir)
  if (storage.kind === 'unavailable') throw structuredError('ROOT_OFFLINE', storage.message)
  if (selectionRevision && storage.revision !== selectionRevision) {
    throw structuredError('VERSION_CONFLICT', '目录或挂载已变化，请重新选择目录')
  }
  if (storage.kind === 'network') {
    throw structuredError('INVALID_INPUT', networkMessage)
  }
  return dir
}

export function browseMediaMount(input: BrowseMediaMountInput): BrowseMediaMountResult {
  const mounts = Object.entries(resolveLibraryMediaMounts())
    .map(([id, configured]) => ({ id, path: configured }))
    .sort((a, b) => a.id.localeCompare(b.id))
  if (!input.mountSelectionId) {
    if (input.relativePath || input.search) throw structuredError('INVALID_INPUT', '请先选择媒体挂载')
    return { mounts, current: null, directories: [], truncated: false }
  }
  const relativePath = input.relativePath ?? ''
  const search = input.search?.trim().toLocaleLowerCase() ?? ''
  const selected = resolveMountSelectionPath(input.mountSelectionId, relativePath)
  const directories = fs.readdirSync(selected, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && validSegment(entry.name) && relativePath.length + entry.name.length + 1 <= 1024 && entry.name.toLocaleLowerCase().includes(search))
    .map((entry) => ({
      name: entry.name,
      relativePath: relativePath ? `${relativePath}/${entry.name}` : entry.name
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    mounts,
    current: {
      mountSelectionId: input.mountSelectionId, relativePath, path: selected,
      ...(input.includeStorage ? { storage: inspectStorage(selected) } : {})
    },
    directories: directories.slice(0, 500),
    truncated: directories.length > 500
  }
}
