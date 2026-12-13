import fs from 'node:fs'
import path from 'node:path'
import { normalizeAbsoluteLocalPath, normalizeLocalPathIdentity } from './localPathIdentity'

const windowsMediaMountPrefix = 'win32-mount:'

export function isWindowsMediaMountIdentity(deviceId: string | null): boolean {
  return deviceId?.startsWith(windowsMediaMountPrefix) ?? false
}

/** WinFsp local drives can be readable even when Windows cannot return a DOS volume path. */
export function resolveCanonicalMediaPath(input: string): { realPath: string; windowsFallback: boolean } {
  try {
    return { realPath: fs.realpathSync.native(input), windowsFallback: false }
  } catch (error) {
    const failure = error as NodeJS.ErrnoException
    if (process.platform !== 'win32' || failure.code !== 'UNKNOWN' || failure.syscall !== 'realpath' ||
        !/^[a-z]:[\\/]/i.test(input)) throw error

    const realPath = fs.realpathSync(input)
    if (path.parse(realPath).root.toLowerCase() !== path.parse(path.resolve(input)).root.toLowerCase()) throw error
    return { realPath, windowsFallback: true }
  }
}

function windowsMediaMountDeviceId(realPath: string, stat: fs.BigIntStats): string {
  const volume = fs.statSync(path.parse(realPath).root, { bigint: true })
  if (!volume.isDirectory() || !stat.dev || stat.dev !== volume.dev || !stat.ino ||
      volume.birthtimeNs <= 0n || stat.birthtimeNs <= 0n) {
    throw new Error('无法验证媒体库根目录所在挂载卷的身份。')
  }
  return `${windowsMediaMountPrefix}${volume.dev}:${volume.birthtimeNs}`
}

export function isMediaFileOnWindowsMount(deviceId: string, stat: fs.Stats): boolean {
  return deviceId.startsWith(`${windowsMediaMountPrefix}${stat.dev}:`)
}

export interface ResolvedMediaLibraryRootPath {
  path: string
  normalizedPath: string
  realPath: string | null
  normalizedRealPath: string | null
  deviceId: string | null
  inode: string | null
}

function isUnavailablePathError(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error)) return false
  return ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EIO', 'ENXIO', 'ESTALE'].includes(
    String((error as NodeJS.ErrnoException).code)
  )
}

/** Main-process helper. Captures lexical identity even when a root is offline. */
export function resolveMediaLibraryRootIdentity(
  inputPath: string,
  options: { throwOnAccessDenied?: boolean } = {}
): ResolvedMediaLibraryRootPath {
  if (typeof inputPath !== 'string') throw new Error('根目录路径必须是字符串。')
  const trimmed = inputPath.trim()
  if (!trimmed) throw new Error('根目录路径不能为空。')
  if (trimmed.includes('\0')) throw new Error('根目录路径包含无效字符。')
  if (!path.isAbsolute(trimmed)) throw new Error('根目录路径必须是绝对路径。')

  const resolvedPath = path.normalize(path.resolve(trimmed))
  const normalizedPath = normalizeLocalPathIdentity(resolvedPath)
  try {
    const canonical = resolveCanonicalMediaPath(resolvedPath)
    const realPath = path.normalize(canonical.realPath)
    const stat = fs.statSync(realPath, { bigint: true })
    if (!stat.isDirectory()) throw new Error('媒体库根路径必须指向目录。')
    return {
      path: resolvedPath,
      normalizedPath,
      realPath,
      normalizedRealPath: normalizeLocalPathIdentity(realPath),
      // Virtual volumes can reuse dev/ino. Bind the fallback to both creation times as well.
      deviceId: canonical.windowsFallback ? windowsMediaMountDeviceId(realPath, stat) : stat.dev.toString(),
      inode: canonical.windowsFallback ? `${stat.ino}:${stat.birthtimeNs}` : stat.ino.toString()
    }
  } catch (error) {
    if (options.throwOnAccessDenied && ['EACCES', 'EPERM'].includes(String((error as NodeJS.ErrnoException)?.code))) throw error
    if (!isUnavailablePathError(error)) throw error
    return {
      path: resolvedPath,
      normalizedPath,
      realPath: null,
      normalizedRealPath: null,
      deviceId: null,
      inode: null
    }
  }
}

/** Probe in the background so an offline share cannot stall the desktop settings page.
 * Only plain dev/ino identities qualify. A Windows fallback volume also encodes creation times. */
export async function probeMediaLibraryRootMount(inputPath: string): Promise<ResolvedMediaLibraryRootPath | null> {
  try {
    const lexical = normalizeAbsoluteLocalPath(inputPath)
    const realPath = path.normalize(await fs.promises.realpath(lexical.path))
    const stat = await fs.promises.stat(realPath, { bigint: true })
    if (!stat.isDirectory()) return null
    return {
      ...lexical,
      realPath,
      normalizedRealPath: normalizeLocalPathIdentity(realPath),
      deviceId: stat.dev.toString(),
      inode: stat.ino.toString()
    }
  } catch {
    return null
  }
}

function pathContains(parentPath: string, childPath: string): boolean {
  if (parentPath === childPath) return true
  const relative = path.relative(parentPath, childPath)
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

function pathsOverlap(firstPath: string, secondPath: string): boolean {
  return pathContains(firstPath, secondPath) || pathContains(secondPath, firstPath)
}

export function mediaLibraryRootIdentitiesOverlap(
  first: ResolvedMediaLibraryRootPath,
  second: ResolvedMediaLibraryRootPath
): boolean {
  if (pathsOverlap(first.normalizedPath, second.normalizedPath)) return true
  if (
    first.normalizedRealPath &&
    second.normalizedRealPath &&
    pathsOverlap(first.normalizedRealPath, second.normalizedRealPath)
  ) {
    return true
  }
  return Boolean(
    first.deviceId &&
      first.inode &&
      second.deviceId &&
      second.inode &&
      first.deviceId === second.deviceId &&
      first.inode === second.inode
  )
}
