import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { probeMountDirectory } from './networkProbe'
import { shareDirectory } from './networkSource'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { NetworkRootRequest } from '@shared/networkRoot'
import { closeDatabase, initDatabaseAtPath } from '@library/db/database'
import { removeVideoResourceRecord } from '@library/db/videoRepo'
import { createMediaLibrary, getMediaLibraryRoot } from '@library/db/mediaLibraryRepo'
import { configureLibraryHost, resetLibraryHostForTests } from '@library/runtime/host'
import { filesRenameDigest, hasFileMaintenanceJournal, previewRenameCatalogFile, recoverNetworkRenames } from '@library/catalog/catalogFileMaintenance'
import { ensureCatalogIdentity } from '@library/catalog/catalogIdentity'
import { beginCatalogMutation, readCatalogMutationIntent, readOperationReceipt } from '@library/catalog/catalogOperations'
import { writeCatalogSetting } from '@library/catalog/catalogSettings'
import { browseMediaMount, resolveLocalMountSelectionPath } from './mountSelection'
import { authorizeMediaLibraryRootFile } from './mediaLibraryRootFileGuard'
import { createScanCoordinator } from './scanCoordinator'
import { scanFolders, type ScanOptions } from './scanner'
import { commitNetworkRoot, createLibraryFromMounts, previewNetworkRoot, releaseNetworkPreviews } from './networkRootService'
import { checkNetworkRoot, networkStatus, parseMountInfo, probeNetworkPath, readNetworkBinding, releaseMountObservers, rootMarkerBody } from './networkMount'
import { maintenanceTaskGate } from './maintenanceTaskGate'

const local = '1 0 8:1 / / rw - ext4 /dev/disk rw'
const sshfs = (dir: string, id: number, remote = 'qa@nas:/movies', subpath = '/') =>
  `${local}\n${id} 1 0:3 ${subpath} ${dir} rw - fuse.sshfs ${remote} rw\n`
const posix = { skip: process.platform === 'win32' }

test('SSHFS proof includes the bind subpath, decodes escapes and rejects ambiguous sources', () => {
  const info = sshfs('/mnt/my\\040share', 7, 'qa@host:/videos', '/nested')
  assert.equal(parseMountInfo(info, '/mnt/my share/A').source, 'qa@host:/videos · /nested/A')
  assert.equal(parseMountInfo(info, '/mnt/my shares/A').source, null)
  assert.equal(parseMountInfo(sshfs('/media', 7, 'manual-name'), '/media').source, null)
  assert.equal(parseMountInfo(sshfs('/media', 7, 'nas:/../x'), '/media').source, null)
  assert.throws(() => parseMountInfo(info + info, '/mnt/my share/A'))
  assert.throws(() => parseMountInfo('', '/media'))
})

// Only the Linux mount namespace is simulated. All catalog transactions, files,
// markers, backup checks and scan/cleanup paths use the actual implementation.
function fixture(t: TestContext) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-network-')))
  const dir = path.join(tmp, 'A')
  const other = path.join(tmp, 'B')
  const healthy = path.join(tmp, 'local')
  for (const name of [dir, other, healthy]) fs.mkdirSync(name)
  const db = initDatabaseAtPath(path.join(tmp, 'catalog.db'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'linux' })
  configureLibraryHost({ userDataPath: () => tmp, mediaMounts: () => ({ media: tmp }) })
  const lib = createMediaLibrary({ name: 'Mixed', roots: [{ path: dir }, { path: healthy }] })
  const libraryId = lib.id
  const rootId = lib.roots[0].id
  const root = () => getMediaLibraryRoot(libraryId, rootId)!
  const marker = path.join(dir, '.javdex-root')
  fs.writeFileSync(marker, '')
  const file = path.join(dir, 'AAA-001.mp4')
  fs.writeFileSync(file, 'synthetic')
  fs.writeFileSync(path.join(healthy, 'BBB-002.mp4'), 'healthy')
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    releaseNetworkPreviews()
    releaseMountObservers()
    closeDatabase()
    resetLibraryHostForTests()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const mount = { id: 1, point: tmp, type: 'fuse.sshfs', version: '', remote: 'qa@nas:/movies', subpath: '/', readOnly: false, fdId: 0 }
  // macOS does not expose Linux directory descriptors through procfs.
  if (platform.value !== 'linux') {
    const directories = new Map<number, string>()
    for (const key of ['openSync', 'lstatSync', 'unlinkSync', 'truncateSync'] as const) {
      const original = fs[key]
      t.mock.method(fs, key, (name: string, ...args: unknown[]) => {
        const match = /^\/proc\/self\/fd\/(\d+)\/(.*)$/.exec(name)
        const target = match ? path.join(directories.get(Number(match[1]))!, match[2]) : name
        const result = Reflect.apply(original, fs, [target, ...args])
        if (key === 'openSync' && (target === dir || target === other)) directories.set(result, target)
        return result
      })
    }
  }
  const read = fs.readFileSync
  t.mock.method(fs, 'readFileSync', (name: string, ...args: unknown[]) => {
    if (name === '/proc/self/mountinfo') {
      if (mount.id === 1) return local
      const info = sshfs(mount.point, mount.id, mount.remote, mount.subpath)
        .replace('fuse.sshfs', mount.type).trimEnd() + (mount.version ? ',vers=' + mount.version : '')
      return mount.readOnly ? info.replace(' rw - ' + mount.type, ' ro - ' + mount.type) : info
    }
    if (String(name).startsWith('/proc/self/fdinfo/')) return 'mnt_id:\t' + (mount.fdId || mount.id)
    return Reflect.apply(read, fs, [name, ...args])
  })
  function request(action: NetworkRootRequest['action']): NetworkRootRequest {
    return action === 'add' ? { action, mountSelectionId: 'media', relativePath: 'B', libraryId } : { action, libraryId, rootId }
  }
  const preview = (action: NetworkRootRequest['action']) => previewNetworkRoot(request(action), 'admin')
  function apply(action: NetworkRootRequest['action'], plan = preview(action), fail = false, owner = 'admin') {
    assert.ok(plan.token, plan.blockers.join(' '))
    return commitNetworkRoot(request(action), plan.token, plan.revision, owner, work => db.transaction(() => {
      const value = work()
      if (fail) throw new Error('injected rollback')
      return value
    })())
  }
  function convert() {
    apply('register')
    mount.id = 2
    apply('bind')
  }
  const scan = (options: ScanOptions = {}) => createScanCoordinator({
    scanFolders: (req, progress, config) => scanFolders(req, progress, {
      ...config, readDurationSeconds: async () => 4000, autoImportLocalNfo: false, ...options
    })
  }).run({ libraryId })
  const resources = () => db.prepare('SELECT id, video_id, root_id, is_missing FROM video_resources ORDER BY id').all()
  return { tmp, dir, other, file, marker, db, mount, root, rootId, libraryId, preview, apply, convert, scan, resources }
}

test('ordinary directory selection cannot initialize a share as a local root', posix, t => {
  const f = fixture(t)
  const selection = { mountSelectionId: 'media', relativePath: 'B' }
  assert.equal(resolveLocalMountSelectionPath(selection), f.other)
  f.mount.id = 2
  assert.throws(() => resolveLocalMountSelectionPath(selection), { message: /网络存储/ })
  assert.deepEqual(fs.readdirSync(f.other), [])
})

function browse(relativePath: string) {
  return browseMediaMount({ mountSelectionId: 'media', relativePath, includeStorage: true }).current!.storage!
}

test('browsing resolves nested mounts independently and fails closed on changed or unverifiable directories', posix, t => {
  const f = fixture(t)
  const localStorage = browse('B')
  assert.equal(localStorage.kind, 'local')
  Object.assign(f.mount, { point: f.other, id: 2 })
  assert.equal(browse('').kind, 'local')
  const share = browse('B')
  assert.equal(share.kind, 'network')
  assert.equal(share.protocol, 'SSHFS')
  const selection = { mountSelectionId: 'media', relativePath: 'B', selectionRevision: localStorage.revision }
  assert.throws(() => resolveLocalMountSelectionPath(selection), { code: 'VERSION_CONFLICT' })
  assert.equal(browseMediaMount({ mountSelectionId: 'media', relativePath: 'B' }).current?.storage, undefined)
  f.mount.id++
  assert.throws(() => previewNetworkRoot({ action: 'add', libraryId: f.libraryId,
    mountSelectionId: 'media', relativePath: 'B', selectionRevision: share.revision }, 'admin'), { code: 'VERSION_CONFLICT' })
  f.mount.remote = 'hidden'
  assert.equal(browse('B').kind, 'unavailable')
  f.mount.type = 'fuse.unknown'
  assert.equal(browse('B').kind, 'unavailable')
  f.mount.id = 1
  fs.renameSync(f.other, f.other + '-old')
  fs.mkdirSync(f.other)
  assert.throws(() => resolveLocalMountSelectionPath(selection), { code: 'VERSION_CONFLICT' })
})

test('local pools are selectable without treating unrecognized FUSE mounts as local disks', posix, t => {
  const f = fixture(t)
  for (const [type, remote] of [['fuse.shfs', 'shfs'], ['fuse.mergerfs', 'pool']]) {
    Object.assign(f.mount, { point: f.other, id: 2, type, remote })
    const storage = browse('B')
    assert.equal(storage.kind, 'local')
    assert.equal(resolveLocalMountSelectionPath({ mountSelectionId: 'media', relativePath: 'B', selectionRevision: storage.revision }), f.other)
  }
  Object.assign(f.mount, { type: 'fuse.unknown', remote: '/dev/fuse' })
  assert.equal(browse('B').kind, 'unavailable')
})

test('rollback leaves a replacement directory and its marker untouched', posix, t => {
  const f = fixture(t)
  const storage = browse('B')
  assert.equal(storage.kind, 'local')
  const replacement = rootMarkerBody(randomUUID())
  const marker = path.join(f.other, '.javdex-root')
  assert.throws(() => createLibraryFromMounts({ name: 'Rollback', remoteRoots: [
    { mountSelectionId: 'media', relativePath: 'B', selectionRevision: storage.revision }
  ] }, 'owner', createMediaLibrary, apply => f.db.transaction(() => {
    apply()
    assert.equal(fs.readFileSync(marker, 'utf8'), '')
    fs.renameSync(f.other, f.other + '-old')
    fs.mkdirSync(f.other)
    fs.writeFileSync(marker, replacement)
    throw new Error('receipt failed')
  })()), /receipt failed/)
  assert.equal(fs.readFileSync(marker, 'utf8'), replacement)
})

test('wizard confirms before creation, atomically initializes mixed roots and restores markers on failure', posix, t => {
  const f = fixture(t)
  Object.assign(f.mount, { point: f.other, id: 2 })
  const localPath = path.join(f.tmp, 'new-local')
  fs.mkdirSync(localPath)
  const localStorage = browse('new-local')
  const share = browse('B')
  assert.equal(localStorage.kind, 'local')
  assert.equal(share.kind, 'network')
  const selected = { mountSelectionId: 'media', relativePath: 'B', selectionRevision: share.revision }
  const preview = previewNetworkRoot({ action: 'create', ...selected }, 'owner')
  assert.equal(preview.token, undefined)
  assert.ok(preview.networkConfirmation)
  const marker = path.join(f.other, '.javdex-root')
  const localMarker = path.join(localPath, '.javdex-root')
  const count = () => f.db.prepare("SELECT count(*) FROM media_libraries WHERE name='Wizard'").pluck().get()
  assert.equal(count(), 0)
  assert.equal(fs.existsSync(marker), false)
  const create = (owner: string, fail = false, networkConfirmation = preview.networkConfirmation) =>
    createLibraryFromMounts({ name: 'Wizard', remoteRoots: [
      { ...selected, networkConfirmation },
      { mountSelectionId: 'media', relativePath: 'new-local', selectionRevision: localStorage.revision }
    ] }, owner, createMediaLibrary, apply => f.db.transaction(() => {
      const value = apply()
      if (fail) throw new Error('receipt failed')
      return value
    })())
  assert.throws(() => create('another-owner'), { code: 'VERSION_CONFLICT' })
  assert.throws(() => create('owner', false, '0'.repeat(64)), { code: 'VERSION_CONFLICT' })
  fs.writeFileSync(marker, rootMarkerBody(randomUUID()))
  assert.throws(() => create('owner'), { code: 'VERSION_CONFLICT' })
  fs.unlinkSync(marker)
  assert.throws(() => create('owner', true), /receipt failed/)
  assert.equal(count(), 0)
  for (const file of [marker, localMarker]) assert.equal(fs.existsSync(file), false)
  const library = create('owner')
  assert.equal(count(), 1)
  assert.equal(library.activeRootCount, 2)
  assert.equal(library.revision, 1)
  const [network, disk] = library.roots
  assert.equal(network.path, f.other)
  assert.equal(networkStatus(network).storage?.protocol, 'SSHFS')
  assert.equal(networkStatus(network).state, 'online', 'a new library must not schedule a recovery scan')
  assert.equal(networkStatus(network).verifiedAt, null, 'a new mount has not been scanned')
  f.mount.id++
  assert.equal(networkStatus(getMediaLibraryRoot(library.id, network.id)!).state, 'recovering')
  assert.equal(readNetworkBinding(network.id)?.root_uuid, JSON.parse(fs.readFileSync(marker, 'utf8')).rootUuid)
  assert.equal(readNetworkBinding(disk.id), undefined)
  assert.equal(fs.statSync(localMarker).size, 0)
})

test('a remounted share can finish a moved rename without replaying the physical operation', posix, async t => {
  const f = fixture(t)
  ensureCatalogIdentity({ catalogId: randomUUID() })
  await f.scan()
  f.convert()
  const target = { libraryId: f.libraryId, location: { rootId: f.rootId, relativePath: path.basename(f.file) }, newFileName: 'AAA-001-new.mp4' }
  const { expectedVersions, ...plan } = previewRenameCatalogFile(target)
  const operationId = randomUUID()
  const request = { operationId, operation: 'files.rename', writerEpoch: 0, expectedVersions, input: { ...target, ...plan } }
  beginCatalogMutation(request)
  const newPath = path.join(f.dir, target.newFileName)
  const networkBinding = f.root().networkBinding
  fs.renameSync(f.file, newPath)
  writeCatalogSetting('catalog-file-maintenance:' + operationId, {
    request, operationId, operation: request.operation, phase: 'moved', oldPath: f.file, newPath,
    rootId: f.rootId, networkBinding, remoteSafe: true
  })
  releaseMountObservers()
  const recover = () => recoverNetworkRenames(new Set([f.rootId]), () => false)
  assert.notEqual(networkBinding?.instance, f.root().networkBinding?.instance)
  const original = newPath + '.saved'
  fs.renameSync(newPath, original)
  fs.writeFileSync(newPath, 'different file')
  await recover()
  assert.ok(hasFileMaintenanceJournal(operationId))
  fs.renameSync(original, newPath)
  fs.writeFileSync(f.file, 'another file')
  await recover()
  assert.equal(fs.readFileSync(f.file, 'utf8'), 'another file')
  assert.ok(hasFileMaintenanceJournal(operationId))
  fs.unlinkSync(f.file)
  await recover()
  assert.equal(hasFileMaintenanceJournal(operationId), false)
  assert.equal(readCatalogMutationIntent(operationId), null)
  assert.equal(readOperationReceipt(operationId)?.status, 'applied')
  assert.equal(fs.readFileSync(newPath, 'utf8'), 'synthetic')
})

test('a missing primary cannot promote a network copy with a mismatched marker', posix, async t => {
  const f = fixture(t)
  await f.scan()
  f.convert()
  const localFile = path.join(f.tmp, 'local', 'BBB-002.mp4')
  const video = f.db.prepare('SELECT video_id FROM video_resources WHERE locator=?').pluck().get(localFile)
  f.db.prepare("UPDATE video_resources SET video_id=?, is_primary=0, version_key='alternate' WHERE locator=?").run(video, f.file)
  fs.unlinkSync(localFile)
  fs.writeFileSync(f.marker, rootMarkerBody(randomUUID()))
  const result = await f.scan()
  assert.deepEqual(result.offlineFolders, [f.dir])
  assert.equal(f.db.prepare('SELECT is_primary FROM video_resources WHERE locator=?').pluck().get(f.file), 0)
  assert.equal(f.db.prepare('SELECT count(*) FROM video_resources WHERE locator=?').pluck().get(localFile), 0)
})

test('preview is read-only and one-use, bound to owner, configuration and mount, and excludes competing work', posix, t => {
  const f = fixture(t)
  const preview = f.preview('register')
  assert.equal(fs.statSync(f.marker).size, 0)
  assert.equal(readNetworkBinding(f.rootId), undefined)
  assert.throws(() => f.apply('register', preview, false, 'another admin'), { message: /重新预览/ })
  assert.throws(() => f.apply('register', preview), { message: /过期/ })
  assert.equal(fs.existsSync(path.join(f.tmp, 'network-root-backups')), false)
  const old = f.preview('register')
  f.db.prepare('UPDATE media_libraries SET revision=revision+1 WHERE id=?').run(f.libraryId)
  assert.throws(() => f.apply('register', old), { message: /重新预览/ })
  maintenanceTaskGate.runSync('scan', () => assert.throws(() => f.apply('register'), { message: /任务/ }))
  f.mount.id = 3
  assert.throws(() => f.preview('register'), { message: /原本地挂载/ })
  assert.ok(f.preview('bind').blockers.length)
  f.mount.id = 1
  f.apply('register')
  f.mount.id = 4
  const plan = f.preview('bind')
  f.mount.id = 5
  assert.throws(() => f.apply('bind', plan), { message: /重新预览/ })
  assert.equal(readNetworkBinding(f.rootId)?.source, null)
  assert.ok(fs.readdirSync(path.join(f.tmp, 'network-root-backups')).length)
})

test('failed marker I/O and failed transaction leave old binding usable, with explicit rollback after conversion', posix, t => {
  const f = fixture(t)
  const sync = t.mock.method(fs, 'fsyncSync', () => { throw new Error('injected fsync') })
  assert.throws(() => f.apply('register'), /injected fsync/)
  sync.mock.restore()
  assert.equal(fs.statSync(f.marker).size, 0)
  assert.throws(() => f.apply('register', f.preview('register'), true), /injected rollback/)
  assert.equal(fs.statSync(f.marker).size, 0)
  assert.equal(f.root().networkBinding, undefined)
  f.apply('register')
  const original = readNetworkBinding(f.rootId)!
  f.mount.id = 2
  assert.throws(() => checkNetworkRoot(f.root()))
  assert.throws(() => f.apply('bind', f.preview('bind'), true), /injected rollback/)
  assert.deepEqual(readNetworkBinding(f.rootId), original)
  f.apply('bind')
  assert.throws(() => f.preview('restoreLocal'), { message: /原本地挂载/ })
  f.mount.id = 1
  assert.throws(() => checkNetworkRoot(f.root()))
  f.apply('restoreLocal')
  assert.equal(networkStatus(f.root()).state, 'registered')
  assert.equal(readNetworkBinding(f.rootId)?.root_uuid, original.root_uuid)
  assert.deepEqual(f.db.prepare('SELECT action FROM catalog_network_root_history ORDER BY id').pluck().all(),
    ['register', 'bind', 'restoreLocal'])
})

test('network add supports pre-provisioned read-only roots, prevents duplicates and never regenerates lost markers', posix, t => {
  const f = fixture(t)
  f.convert()
  const marker = path.join(f.other, '.javdex-root')
  f.mount.readOnly = true
  assert.ok(f.preview('add').blockers.length)
  assert.equal(fs.existsSync(marker), false)
  fs.copyFileSync(f.marker, marker)
  assert.match(f.preview('add').blockers.join(''), /其他目录/)
  fs.writeFileSync(marker, rootMarkerBody(randomUUID()))
  const added = f.apply('add')
  assert.notEqual(added.id, f.rootId)
  assert.equal(networkStatus(added).canRestoreLocal, false)
  fs.unlinkSync(marker)
  assert.equal(networkStatus(added).state, 'conflict')
  assert.equal(fs.existsSync(marker), false)
  fs.symlinkSync(f.marker, marker)
  assert.throws(() => checkNetworkRoot(added))
})

test('an old SSHFS inode may be reused by a sibling but a second mount of its subtree is blocked', posix, t => {
  const f = fixture(t)
  f.convert()
  f.mount.remote = 'qa@nas:/movies/A'
  assert.match(f.preview('add').blockers.join(''), /同一共享目录/)
  f.mount.remote = 'qa@nas:/movies'
  // Simulate a cold mount where B is allocated the inode previously stored for A.
  const oldA = fs.statSync(f.other, { bigint: true })
  f.db.prepare('UPDATE media_library_roots SET device_id=?, inode=? WHERE id=?')
    .run(String(oldA.dev), String(oldA.ino), f.rootId)
  const sibling = f.apply('add')
  assert.notEqual(sibling.id, f.rootId)
  checkNetworkRoot(f.root())
  checkNetworkRoot(sibling)
})

test('same inode cannot authorize a different source or child mount, old file plans expire on remount', posix, t => {
  const f = fixture(t)
  f.convert()
  const snapshot = f.root()
  const authorize = () => authorizeMediaLibraryRootFile(f.libraryId, f.rootId, f.file, snapshot)
  authorize()
  const input = { libraryId: f.libraryId, location: { rootId: f.rootId, relativePath: path.basename(f.file) }, newFileName: 'new.mp4' }
  const digest = filesRenameDigest(input)
  f.mount.remote = 'qa@other:/movies'
  assert.throws(authorize)
  assert.throws(() => filesRenameDigest(input))
  f.mount.remote = 'qa@nas:/movies'
  f.mount.subpath = '/wrong'
  assert.throws(authorize)
  f.mount.subpath = '/'
  f.mount.fdId = 99
  assert.throws(authorize)
  f.mount.fdId = 0
  f.mount.id++
  assert.throws(authorize)
  assert.notEqual(filesRenameDigest(input), digest)
  authorizeMediaLibraryRootFile(f.libraryId, f.rootId, f.file, f.root())
  const link = path.join(f.dir, 'escape.mp4')
  fs.symlinkSync(path.join(f.tmp, 'local', 'BBB-002.mp4'), link)
  assert.throws(() => authorizeMediaLibraryRootFile(f.libraryId, f.rootId, link, f.root()))
})

test('a detached SSHFS instance invalidates plans even when all mountinfo numbers are reused', posix, async t => {
  const f = fixture(t)
  const watchers: fs.FSWatcher[] = []
  const watch = fs.watch
  t.mock.method(fs, 'watch', (file: string, options: fs.WatchOptionsWithStringEncoding) => {
    const watcher = watch(file, options)
    watchers.push(watcher)
    return watcher
  })
  f.convert()
  await f.scan()
  const snapshot = f.root()
  const input = { libraryId: f.libraryId, location: { rootId: f.rootId, relativePath: path.basename(f.file) }, newFileName: 'new.mp4' }
  const digest = filesRenameDigest(input)
  watchers[0].emit('change', 'rename', 'other.mp4')
  assert.equal(filesRenameDigest(input), digest)
  watchers[0].emit('change', 'rename', path.basename(f.tmp))
  assert.throws(() => checkNetworkRoot(snapshot))
  assert.notEqual(filesRenameDigest(input), digest)
  assert.equal(networkStatus(f.root()).state, 'recovering')
  await f.scan()
  assert.equal(networkStatus(f.root()).state, 'online')
})

test('partial enumeration and a cold remount preserve network records and allow healthy local scans', posix, async t => {
  const f = fixture(t)
  const before = await f.scan()
  assert.equal(before.imported, 2)
  const resources = f.resources()
  f.convert()
  await f.scan()
  assert.deepEqual(f.resources(), resources)
  assert.equal(networkStatus(f.root()).state, 'online')
  const sub = path.join(f.dir, 'nested')
  fs.mkdirSync(sub)
  fs.renameSync(f.file, path.join(sub, path.basename(f.file)))
  for (const mode of ['io', 'swap']) {
    const run = await f.scan({ readDirectory: async dir => {
      if (dir === sub) {
        if (mode === 'io') throw Object.assign(new Error('injected'), { code: 'EIO' })
        f.mount.id++
      }
      return fs.promises.readdir(dir, { withFileTypes: true })
    } })
    assert.deepEqual(run.offlineFolders, [f.dir])
    assert.equal(run.scannedFiles, 1)
    assert.deepEqual(f.resources(), resources)
    assert.equal(networkStatus(f.root()).state, 'recovering')
  }
  await f.scan()
  assert.equal(networkStatus(f.root()).state, 'online')
  assert.deepEqual(f.resources(), resources)
})

test('SSHFS truncation preserves the original timestamp for resume but actual changes still refresh', posix, async t => {
  const f = fixture(t)
  const mtime = () => f.db.prepare('SELECT file_mtime_ms FROM video_resources WHERE root_id=?').pluck().get(f.rootId)
  fs.utimesSync(f.file, 1700000000, 1700000000.321)
  await f.scan()
  assert.equal(mtime(), 1700000000321)
  f.convert()
  fs.utimesSync(f.file, 1700000000, 1700000000)
  await f.scan()
  assert.equal(mtime(), 1700000000321)
  fs.appendFileSync(f.file, 'new data')
  fs.utimesSync(f.file, 1700000000, 1700000000)
  await f.scan()
  assert.equal(mtime(), 1700000000000)
  fs.utimesSync(f.file, 1700000000, 1700000010)
  await f.scan()
  assert.equal(mtime(), 1700000010000)
})

test('a disappearing network source cannot transfer its record to another root during discovery', posix, async t => {
  const f = fixture(t)
  f.convert()
  fs.writeFileSync(path.join(f.dir, 'CCC-003.mp4'), 'keep root non-empty')
  await f.scan()
  const original = f.db.prepare('SELECT id,root_id FROM video_resources WHERE locator=?').get(f.file)
  assert.ok(original)
  fs.renameSync(f.file, path.join(f.tmp, 'local', 'AAA-001.mp4'))
  let changed = false
  const result = await f.scan({ inspectPath: file => {
    if (file !== f.file) return 'present'
    f.mount.id++
    changed = true
    return 'missing'
  } })
  assert.ok(changed)
  assert.deepEqual(result.offlineFolders, [f.dir])
  assert.equal(result.relocated, 0)
  assert.deepEqual(f.db.prepare('SELECT id,root_id FROM video_resources WHERE locator=?').get(f.file), original)
})

test('a failure at the cleanup transaction boundary rolls back removal and survives the recovery scan', posix, async t => {
  const f = fixture(t)
  const extra = path.join(f.dir, 'CCC-003.mp4')
  fs.writeFileSync(extra, 'extra')
  f.convert()
  await f.scan()
  const before = f.resources()
  assert.equal(before.length, 3)
  fs.unlinkSync(extra)
  let removed = 0
  const coordinator = createScanCoordinator({
    scanFolders: (req, progress, options) => scanFolders(req, progress, {
      ...options, readDurationSeconds: async () => 4000, autoImportLocalNfo: false
    }),
    removeResourceRecord(libraryId, id) {
      removeVideoResourceRecord(libraryId, id)
      removed++
      f.mount.id++
    }
  })
  await assert.rejects(coordinator.run({ libraryId: f.libraryId }), /挂载/)
  assert.equal(removed, 1)
  assert.deepEqual(f.resources(), before)
  assert.equal(networkStatus(f.root()).state, 'recovering')
  fs.writeFileSync(extra, 'extra')
  await f.scan()
  assert.deepEqual(f.resources(), before)
  assert.equal(networkStatus(f.root()).state, 'online')
})

test('a lost or damaged marker fails closed across scan, playback and rebind without touching local records', posix, async t => {
  const f = fixture(t)
  f.convert()
  await f.scan()
  const before = f.resources()
  const body = fs.readFileSync(f.marker, 'utf8')
  fs.unlinkSync(f.marker)
  for (const contents of [null, '', 'damaged', rootMarkerBody(randomUUID())]) {
    if (contents != null) fs.writeFileSync(f.marker, contents)
    assert.equal(networkStatus(f.root()).state, 'conflict')
    assert.throws(() => authorizeMediaLibraryRootFile(f.libraryId, f.rootId, f.file))
    assert.equal(f.preview('bind').token, undefined)
    assert.deepEqual((await f.scan()).offlineFolders, [f.dir])
    assert.deepEqual(f.resources(), before)
    if (contents == null) assert.ok(!fs.existsSync(f.marker))
    else assert.equal(fs.readFileSync(f.marker, 'utf8'), contents)
  }
  fs.writeFileSync(f.marker, body)
  await f.scan()
  assert.equal(networkStatus(f.root()).state, 'online')
})

test('unexpected empty root requires explicit approval for that exact mount and inventory only', posix, async t => {
  const f = fixture(t)
  f.convert()
  await f.scan()
  const resources = f.resources()
  fs.unlinkSync(f.file)
  await f.scan()
  assert.equal(networkStatus(f.root()).state, 'empty')
  assert.deepEqual(f.resources(), resources)
  const original = f.preview('confirmEmpty')
  assert.equal(original.resourceCount, 1)
  f.db.prepare("UPDATE video_resources SET locator=locator || '.moved' WHERE root_id=?").run(f.rootId)
  assert.throws(() => f.apply('confirmEmpty', original), { message: /重新预览/ })
  f.apply('confirmEmpty')
  f.mount.id++
  await f.scan()
  assert.deepEqual(f.resources(), resources)
  f.apply('confirmEmpty')
  await f.scan()
  assert.equal(networkStatus(f.root()).state, 'online')
  assert.equal(f.resources().length, 1)
})

function mounted(type: string, remote: string, options: string, subpath = '/') {
  return parseMountInfo(local + '\n2 1 0:3 ' + subpath + ' /media rw - ' + type + ' ' + remote + ' rw,' + options, '/media/A')
}

test('SMB proof normalizes UNC, share and bind paths, excludes credentials and checks dialect', () => {
  const mount = mounted('cifs', '//NAS/Movies/Box\\040Sets', 'vers=3.1.1,username=private,password=secret', '/Series')
  assert.equal(mount.source, 'smb://nas/movies · /Box Sets/Series/A')
  assert.deepEqual(mount.storage, {
    protocol: 'SMB', version: '3.1.1', server: 'nas', share: 'Movies', relativePath: '/Box Sets/Series/A'
  })
  assert.doesNotMatch(JSON.stringify(mount), /private|secret/)
  const alternate = mounted('cifs', '//nas/movies', 'vers=2.1,prefixpath=Box\\040Sets', '/Series')
  assert.equal(alternate.source, mount.source)
  assert.notEqual(alternate.instance, mount.instance)
  assert.equal(parseMountInfo(local + '\n2 1 0:3 / /media rw - cifs //NAS/Movies/A rw,vers=3.0', '/media').source,
    mounted('cifs', '//nas/movies', 'vers=3.0').source)
  assert.equal(parseMountInfo(sshfs('/media', 3), '/media/Film · 2020').source, 'qa@nas:/movies · /Film · 2020')
  assert.equal(mounted('smb3', '//nas/movies', 'vers=3.0,ro').readOnly, true)
  assert.equal(mounted('cifs', '//nas/Movies', 'vers=3.02').source, 'smb://nas/movies · /A')
  assert.ok(shareDirectory('smb://NAS/movies · /a/sub').startsWith(shareDirectory('smb://nas/movies · /A')))
  assert.ok(!shareDirectory('smb://nas/movies · /AB').startsWith(shareDirectory('smb://nas/movies · /A')))
})

test('NFS proof preserves export and path case, supports IPv6, distinguishes protocol and custom port', () => {
  const mount = mounted('nfs4', '[2001:db8::1]:/Movies', 'vers=4.2,hard,proto=tcp', '/sub')
  assert.equal(mount.source, 'nfs://[2001:db8::1]/Movies · /sub/A')
  assert.deepEqual(mount.storage, {
    protocol: 'NFS', version: '4.2', server: '[2001:db8::1]', share: '/Movies', relativePath: '/sub/A'
  })
  assert.equal(mounted('nfs', 'NAS:/Movies/', 'vers=3').source, 'nfs://nas/Movies · /A')
  assert.equal(mounted('nfs4', 'NAS:/', 'vers=4.0,port=20490').source, 'nfs://nas:20490/ · /A')
  assert.notEqual(mounted('nfs4', 'nas:/movies', 'vers=4.1').source, mounted('nfs', 'nas:/Movies', 'vers=3').source)
  assert.equal(shareDirectory('nfs://nas/videos · /kids/A'), shareDirectory('nfs://nas/videos/kids · /A'))
  assert.notEqual(shareDirectory('nfs://nas/videos · /A'), shareDirectory('nfs:/nas/videos · /A'))
})

test('do not accept unknown protocols, ambiguous exports, credentials or unsupported versions', () => {
  for (const [type, remote, options] of [
    ['cifs', '//nas/movies', 'vers=1.0'], ['cifs', '//nas/movies', 'vers=2.0'],
    ['cifs', '//nas', 'vers=3.0'], ['cifs', '//nas/share', 'vers=3.0,vers=3.1.1'],
    ['smb3', '//user:pw@nas/share', 'vers=3.1.1'], ['cifs', '//nas/share/../A', 'vers=2.1'],
    ['cifs', '//nas/share/X', 'vers=3.0,prefixpath=Y'], ['cifs', '//nas/share', 'vers=3.0,prefixpath=..'],
    ['nfs', 'nas:/share', 'vers=2'], ['nfs4', 'nas:/share', 'vers=3'],
    ['nfs', 'nas:/share', ''], ['nfs', 'nas:relative', 'vers=3'], ['nfs4', 'qa@nas:/share', 'vers=4.2'],
    ['nfs4', 'nas:/../share', 'vers=4.1'], ['nfs4', 'nas:/share', 'vers=4.0,port=65536'],
    ['fuse.other', 'nas:/share', 'vers=4.0']
  ]) assert.equal(mounted(type, remote, options).source, null, type + ' ' + remote + ' ' + options)
})

test('network directory probes coalesce, bound waiting and work beyond the concurrency limit', posix, async t => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-probe-')))
  t.after(() => { releaseMountObservers(); fs.rmSync(tmp, { recursive: true }) })
  const mount = { id: '1', instance: 'shared', type: 'nfs4' }
  const first = probeMountDirectory(tmp, mount)
  assert.equal(first, probeMountDirectory(tmp, mount))
  assert.equal(await first, 'ready')
  assert.deepEqual(fs.readdirSync(tmp), [])
  assert.equal(await probeMountDirectory(tmp, mount, 1), 'timeout')
  assert.equal(await probeMountDirectory(path.join(tmp, 'missing'), mount), 'unavailable')
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => probeMountDirectory(tmp, { ...mount, instance: String(i) }, 10000)))
  assert.deepEqual(results, Array(12).fill('ready'))
})

// Subprocesses cannot see this test's simulated mount namespace.
function mockMountProbe(t: TestContext, unavailable = () => ''): void {
  t.mock.method(childProcess, 'spawn', (_cmd: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { unref() {}, kill() {} })
    queueMicrotask(() => child.emit('close', args.includes(unavailable()) ? 1 : 0))
    return child
  })
}

for (const [type, remote, version, protocol] of [
  ['cifs', '//nas/Movies', '3.1.1', 'SMB'], ['nfs', 'nas:/Movies', '3', 'NFS'], ['nfs4', 'nas:/Movies', '4.2', 'NFS']
]) {
  test(protocol + ' ' + version + ' can be the only root of a new library after verification', posix, async t => {
    const f = fixture(t)
    mockMountProbe(t)
    Object.assign(f.mount, { type, remote, version, id: 2, point: f.other })
    assert.ok(await probeNetworkPath(f.other))
    const storage = browse('B')
    assert.equal(storage.kind, 'network')
    const selection = { mountSelectionId: 'media', relativePath: 'B', selectionRevision: storage.revision }
    const { networkConfirmation } = previewNetworkRoot({ action: 'create', ...selection }, 'admin')
    assert.ok(networkConfirmation)
    assert.deepEqual(fs.readdirSync(f.other), [])
    const library = createLibraryFromMounts({
      name: 'NAS', remoteRoots: [{ ...selection, networkConfirmation }]
    }, 'admin', createMediaLibrary, apply => f.db.transaction(apply)())
    assert.equal(library.activeRootCount, 1)
    const status = networkStatus(library.roots[0])
    assert.equal(status.storage?.protocol, protocol)
    assert.equal(status.storage?.version, version)
    assert.ok(readNetworkBinding(library.roots[0].id)?.source)
  })

  test(protocol + ' ' + version + ' keeps the original catalog and rejects wrong shares and stale previews', posix, async t => {
    const f = fixture(t)
    let unavailable = ''
    mockMountProbe(t, () => unavailable)
    await f.scan()
    const original = f.resources()
    f.apply('register')
    Object.assign(f.mount, { type, remote, version, id: 2 })
    assert.throws(() => f.preview('bind'))
    assert.ok(await probeNetworkPath(f.dir))
    const storage = browse('A')
    assert.equal(storage.kind, 'network')
    assert.equal(storage.protocol, protocol)
    assert.equal(storage.version, version)
    const preview = f.preview('bind')
    assert.equal(preview.storage?.protocol, protocol)
    assert.equal(preview.storage?.version, version)
    assert.throws(() => f.preview('restoreLocal'), { message: /原本地挂载/ })
    f.mount.id++
    assert.ok(await probeNetworkPath(f.dir))
    assert.throws(() => f.apply('bind', preview), { message: /重新预览/ })
    f.apply('bind')
    await f.scan()
    assert.equal(networkStatus(f.root()).state, 'online')
    assert.deepEqual(f.resources(), original)
    const before = f.root()
    f.mount.remote = remote.replace('Movies', 'Other')
    assert.ok(await probeNetworkPath(f.dir))
    assert.equal(networkStatus(f.root()).state, 'conflict')
    assert.throws(() => authorizeMediaLibraryRootFile(f.libraryId, f.rootId, f.file, f.root()))
    assert.deepEqual((await f.scan()).offlineFolders, [f.dir])
    assert.deepEqual(f.resources(), original)
    f.mount.remote = remote
    assert.ok(await probeNetworkPath(f.dir))
    assert.throws(() => checkNetworkRoot(before))
    await f.scan()
    assert.ok(await probeNetworkPath(f.other))
    const sibling = f.apply('add')
    unavailable = f.dir
    assert.deepEqual((await f.scan()).offlineFolders, [f.dir])
    assert.equal(networkStatus(f.root()).state, 'offline')
    assert.equal(networkStatus(sibling).state, 'online')
    unavailable = ''
    await f.scan()
    assert.equal(networkStatus(f.root()).state, 'online')
    assert.deepEqual(f.resources(), original)
  })
}
