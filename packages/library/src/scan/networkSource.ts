import { isIPv6 } from 'node:net'
import path from 'node:path'
import type { NetworkStorage } from '@shared/networkRoot'

const separator = ' · '
const smb = (type: string) => type === 'cifs' || type === 'smb3'
const nfs = (type: string) => type === 'nfs' || type === 'nfs4'

export function isNetworkMount(type: string): boolean {
  return type === 'fuse.sshfs' || smb(type) || nfs(type)
}

function authority(value: string): string | null {
  if (value.startsWith('[') && value.endsWith(']') && !value.includes('%') && isIPv6(value.slice(1, -1))) {
    return new URL('http://' + value).hostname
  }
  const host = value.replace(/\.$/, '').toLowerCase()
  return /^[\w-]+(?:\.[\w-]+)*$/.test(host) ? host : null
}

function validPath(value: string): boolean {
  return !/[\x00-\x1f\x7f\ufffd]/.test(value) && !value.split('/').includes('..')
}

// Only take the dialect and path from the superblock options. Never persist or
// return the raw options (which can also contain usernames and other secrets).
export function networkSource(mount: {
  type: string; remote: string; subpath: string; point: string; options: string
}, dir: string): { source: string; storage: NetworkStorage } | null {
  const { type, remote, subpath, point } = mount
  if (remote.includes(separator) || ![remote, subpath, dir].every(validPath)) return null
  const relative = path.posix.join(subpath, path.posix.relative(point, dir))
  if (type === 'fuse.sshfs') {
    const match = /^((?:[^@\s/:]+@)?(?:[\w.-]+|\[[a-fA-F0-9:]+\])):(\/.*)$/.exec(remote)
    if (!match) return null
    const share = match[2].replace(/\/+$/, '') || '/'
    return { source: match[1] + ':' + share + separator + relative,
      storage: { protocol: 'SSHFS', server: match[1], share, relativePath: relative } }
  }
  if (!smb(type) && !nfs(type)) return null
  const options = mount.options.split(',')
  const versions = options.filter(option => option.startsWith('vers='))
  if (versions.length !== 1) return null
  const version = versions[0].slice(5)
  let server: string | null
  let share: string
  let relativePath: string
  let protocol: 'SMB' | 'NFS'
  if (smb(type)) {
    if (!['2.1', '3.0', '3.02', '3.0.2', '3.1.1'].includes(version) || (type === 'smb3' && version === '2.1')) return null
    const match = /^\/\/([^/]+)\/([^/]+)(\/.*)?$/.exec(remote.replaceAll('\\', '/'))
    if (!match || !validPath(match[3] ?? '') || ['.', '..'].includes(match[2])) return null
    protocol = 'SMB'
    server = authority(match[1])
    share = match[2]
    const prefixes = options.filter(option => option.startsWith('prefixpath='))
    const prefix = prefixes[0]?.slice(11).replaceAll('\\', '/') ?? ''
    if (prefixes.length > 1 || !validPath(prefix)) return null
    const base = path.posix.join('/', match[3] || prefix)
    if (match[3] && prefix && base !== path.posix.join('/', prefix)) return null
    relativePath = path.posix.join(base, relative).replace(/\/+$/, '') || '/'
  } else {
    if (!(type === 'nfs' && version === '3') && !/^4(?:\.[012])?$/.test(version)) return null
    const match = /^(\[[^\]]+\]|[^:]+):(\/.*)$/.exec(remote)
    if (!match) return null
    protocol = 'NFS'
    server = authority(match[1])
    share = path.posix.normalize(match[2]).replace(/\/+$/, '') || '/'
    relativePath = relative
  }
  if (!server) return null
  const port = options.find(option => option.startsWith('port='))?.slice(5)
  if (port && port !== (protocol === 'SMB' ? '445' : '2049')) {
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return null
    server += ':' + port
  }
  // Dialect is diagnostic. Renegotiating it does not change the share.
  const exportPath = protocol === 'SMB' ? '/' + share.toLowerCase() : share
  const source = protocol.toLowerCase() + '://' + server + exportPath + separator + relativePath
  return { source, storage: { protocol, version, server, share, relativePath } }
}

// A second mount may expose the same tree through a deeper export or bind.
// Compare whole components, including a trailing slash to distinguish A from AB.
export function shareDirectory(source: string): string {
  const split = source.indexOf(separator)
  const protocol = source.startsWith('smb://') ? 'smb' : source.startsWith('nfs://') ? 'nfs' : 'sshfs'
  const joined = protocol + '/' + path.posix.join(source.slice(0, split), source.slice(split + separator.length), '/')
  return source.startsWith('smb://') ? joined.toLowerCase() : joined
}
