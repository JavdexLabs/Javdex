import childProcess, { type ChildProcess } from 'node:child_process'
import { JAVDEX_ROOT_MARKER } from './javdexRootMarker'

// A hard NFS mount can keep a syscall asleep even after the caller times out.
// Do not use the event loop or the shared libuv pool for this check. Count a
// timed-out child against the limit until it actually exits. No shell, secrets,
// marker writes or network client binaries are involved.
// NFSv4 can answer statfs and LOOKUP while OPEN still waits for server
// recovery. Exercise the actual marker read as well, without following links.
// Its contents are never returned or used for authorization by the probe.
const check = `
const fs = require('node:fs')
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK, O_NOCTTY } = fs.constants
const [dir, marker, id, type] = process.argv.slice(1)
if (fs.realpathSync.native(dir) !== dir) process.exit(1)
fs.statfsSync(dir)
try {
  fs.lstatSync(dir + '/.javdex-probe-' + require('node:crypto').randomUUID())
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
const file = dir + '/' + marker
const stat = fs.lstatSync(file, { throwIfNoEntry: false })
if (stat?.isFile() && stat.size <= 512) {
  // A deferred CIFS close can serve a stale handle after a NAS-side rename.
  // Check directory visibility and use different flags from the main reader
  // so that they cannot both reuse the same deferred open on affected clients.
  const smb = type === 'cifs' || type === 'smb3'
  if (smb) {
    const listing = fs.opendirSync(dir)
    try {
      let item
      do { item = listing.readSync() } while (item && item.name !== marker)
      if (!item?.isFile()) process.exit(1)
    } finally { listing.closeSync() }
  }
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | (smb ? O_NOCTTY : 0))
  try {
    const info = fs.readFileSync('/proc/self/fdinfo/' + fd, 'utf8')
    if (!info.includes('mnt_id:\\t' + id + '\\n') || !fs.fstatSync(fd).isFile()) process.exit(1)
    fs.readSync(fd, Buffer.alloc(513), 0, 513, 0)
  } finally {
    fs.closeSync(fd)
  }
}
`

type ProbeResult = 'ready' | 'unavailable' | 'timeout'
const pending = new Map<string, Promise<ProbeResult>>()
const children = new Set<ChildProcess>()
const queue = new Set<() => void>()
const cancellations = new Set<() => void>()
const limit = 8

function drain(): void {
  for (const start of queue) {
    if (children.size >= limit) return
    queue.delete(start)
    start()
  }
}

export function stopNetworkProbes(): void {
  for (const cancel of cancellations) cancel()
  for (const child of children) child.kill('SIGKILL')
}

export function probeMountDirectory(
  dir: string, mount: { id: string; instance: string; type: string }, timeoutMs = 3000
): Promise<ProbeResult> {
  const instance = mount.instance + '\0' + dir
  const existing = pending.get(instance)
  if (existing) return existing
  const result = new Promise<ProbeResult>(resolve => {
    let child: ChildProcess | undefined
    const finish = (state: ProbeResult) => {
      clearTimeout(timer)
      cancellations.delete(cancel)
      queue.delete(start)
      resolve(state)
    }
    const cancel = () => {
      finish('timeout')
      child?.kill('SIGKILL')
    }
    const timer = setTimeout(cancel, timeoutMs)
    const start = () => {
      try {
        const running = childProcess.spawn(process.execPath, ['-e', check, '--', dir, JAVDEX_ROOT_MARKER, mount.id, mount.type], {
          stdio: 'ignore', env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}, cwd: '/'
        })
        child = running
        children.add(running)
        running.unref()
        running.once('error', () => finish('unavailable'))
        running.once('close', code => {
          children.delete(running)
          finish(code === 0 ? 'ready' : 'unavailable')
          drain()
        })
      } catch { finish('unavailable') }
    }
    cancellations.add(cancel)
    queue.add(start)
    drain()
  }).finally(() => pending.delete(instance))
  pending.set(instance, result)
  return result
}
