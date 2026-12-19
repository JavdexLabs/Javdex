import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { CatalogBackend } from '../application/catalogBackend'
import type { VideoResource } from '@shared/videoTypes'
import { canPickCover } from '@shared/desktop/playback'
import { resourceLocatorRevision } from '@library/catalog/catalogPlay'
import { closeDatabase, initDatabaseAtPath } from '@library/db/database'
import { createMediaLibrary, updateMediaLibraryRoot } from '@library/db/mediaLibraryRepo'
import { createPlaybackSourceResolver } from './playbackSource'
import { PlaybackFailure } from './playbackFailure'
import { createResolutionProbe } from './resolutionProbe'
import { isDecoderStream } from './strmPlayback'
import { isPersonalCoverSource } from './personalCoverSource'

const target = { libraryId: 1, videoId: 2, resourceId: 3 }
function fixture(locator: string, mode: 'local' | 'remote' = 'local') {
  let row: VideoResource | null = {
    id: 3, library_id: 1, video_id: 2, root_id: null, kind: 'local', locator,
    resource_key: 'file:test', source_identity: null, strm_source_path: null,
    size_bytes: null, duration_seconds: null, file_mtime_ms: null, display_name: 'Test',
    is_primary: 1, add_time: '2026-10-03T00:00:00.000Z'
  }
  let epoch = 1
  let sessionState: 'available' | 'authInvalid' = 'available'
  let status = 'active'
  let queries = 0
  let grantId = 3
  let handle = 'https://server.invalid/play?token=secret'
  const grants: unknown[] = []
  const released: string[] = [], contexts: unknown[] = []
  let afterGrant = (): void => {}
  const backend = {
    mode, identity: { mode, catalogId: 'catalog-1', serverId: mode === 'remote' ? 'server-1' : undefined }, generation: 1,
    session: () => ({ state: sessionState, writerEpoch: epoch }),
    libraries: { get: async () => ({ status }) },
    queries: { getResource: async () => { queries++; return row } },
    assets: { grantPlayback: async (input: unknown, context: unknown) => { grants.push(input); contexts.push(context); afterGrant(); return { resourceId: grantId, playbackHandle: handle } } },
    releasePlayback: (value: string) => { released.push(value) }
  } as unknown as CatalogBackend
  return { resolver: createPlaybackSourceResolver(backend), backend, grants, released, contexts, queries: () => queries,
    afterGrant: (callback: () => void) => { afterGrant = callback },
    patch: (value: Partial<VideoResource> & { videoVersion?: { generation: number; revision: number } }) => { row = { ...row!, ...value } },
    epoch: (value: number) => { epoch = value }, status: (value: string) => { status = value },
    sessionState: (value: typeof sessionState) => { sessionState = value },
    grant: (resourceId: number, url: string) => { grantId = resourceId; handle = url } }
}

function managedFixture(t: TestContext) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-playback-managed-source-')))
  t.after(() => {
    closeDatabase()
    fs.rmSync(directory, { recursive: true, force: true })
  })
  initDatabaseAtPath(':memory:')
  const rootPath = path.join(directory, 'media')
  fs.mkdirSync(rootPath)
  const library = createMediaLibrary({ name: 'Playback source', roots: [{ path: rootPath }] })
  const root = library.roots[0]
  const file = path.join(rootPath, 'movie.mp4')
  fs.writeFileSync(file, 'synthetic managed movie')
  const f = fixture(file)
  f.patch({ library_id: library.id, root_id: root.id })
  return { ...f, directory, library, root, file, target: { ...target, libraryId: library.id } }
}

test('quality rejects a replaced local file or cancelled session before committing', async t => {
  const f = managedFixture(t)
  f.patch({ videoVersion: { generation: 1, revision: 2 } })
  const source = await f.resolver.resolve(f.target)
  const size = { width: 1280, height: 720 }
  let checks = 0
  assert.equal(await f.resolver.fillQuality(source, size, () => ++checks === 1), false)
  fs.writeFileSync(f.file, 'replaced')
  await assert.rejects(f.resolver.fillQuality(source, size, () => true),
    error => error instanceof PlaybackFailure && error.code === 'identity')
})

for (const mode of ['local', 'remote'] as const) {
  test(`quality uses only the opened ${mode} catalog identity, revision and dimensions for supported streams`, async () => {
    const size = { width: 3840, height: 1600 }
    const version = { generation: 2, revision: 5 }
    for (const kind of ['local', 'web', 'direct'] as const) {
      if (kind === 'local' && mode === 'local') continue
      const f = fixture(kind === 'local' ? 'movie.mp4' : 'https://example.test/play?token=private', mode)
      f.patch({ kind, videoVersion: version, projection: 'vr', strm_source_path: kind === 'web' ? 'movie.strm' : null })
      const writes: unknown[] = []
      f.backend.videos = { fillMissingResourceQuality: async (input, ctx) => {
        writes.push([input, ctx.expectedVersions])
        return true
      } } as CatalogBackend['videos']
      const source = await f.resolver.resolve(target)
      assert.equal(await f.resolver.fillQuality(source, size, () => true), true)
      assert.deepEqual(writes, [[{ ...target, locatorRevision: source.revision, ...size }, { V: version }]])
      assert.equal(f.queries(), 1)
      assert.equal(f.grants.length, kind === 'local' ? 1 : 0)
      f.patch({ quality: '自定义' })
      assert.equal((await f.resolver.resolve(target)).qualityVersion, undefined)
      f.sessionState('authInvalid')
      assert.equal(await f.resolver.fillQuality(source, size, () => true), false)
      assert.equal(writes.length, 1)
    }
  })
}

test('a moved managed file is missing while its authorized root remains accessible', async t => {
  const f = managedFixture(t)
  const source = await f.resolver.resolve(f.target)
  await f.resolver.validate(source)
  fs.renameSync(f.file, path.join(f.root.path, 'moved.mp4'))
  await assert.rejects(f.resolver.validate(source), error => error instanceof PlaybackFailure && error.code === 'missing')
  await assert.rejects(f.resolver.resolve(f.target), error => error instanceof PlaybackFailure && error.code === 'missing')
})

for (const state of ['offline', 'changed', 'disabled'] as const) {
  test(`managed sources reject roots that become ${state} on resolve and validate`, async t => {
    const f = managedFixture(t)
    const source = await f.resolver.resolve(f.target)
    if (state === 'disabled') {
      updateMediaLibraryRoot({ libraryId: f.library.id, rootId: f.root.id,
        expectedRevision: f.library.revision, patch: { state: 'disabled' } })
    } else {
      fs.renameSync(f.root.path, path.join(f.directory, 'retired'))
      if (state === 'changed') {
        fs.mkdirSync(f.root.path)
        fs.writeFileSync(f.file, 'replacement on another physical root')
      }
    }
    await assert.rejects(f.resolver.validate(source), error => error instanceof PlaybackFailure && error.code === 'root')
    await assert.rejects(f.resolver.resolve(f.target), error => error instanceof PlaybackFailure && error.code === 'root')
  })
}

test('managed sources do not classify unauthorized outside files as missing', async t => {
  const f = managedFixture(t)
  const outside = path.join(f.directory, 'outside.mp4')
  fs.writeFileSync(outside, 'outside the authorized root')
  f.patch({ locator: outside })
  await assert.rejects(f.resolver.resolve(f.target), error => error instanceof PlaybackFailure && error.code === 'root')
  fs.renameSync(outside, path.join(f.directory, 'moved-outside.mp4'))
  await assert.rejects(f.resolver.resolve(f.target), error => error instanceof PlaybackFailure && error.code === 'root')
  f.patch({ locator: `${f.root.path}${path.sep}..${path.sep}outside.mp4` })
  await assert.rejects(f.resolver.resolve(f.target), error => error instanceof PlaybackFailure && error.code === 'root')
})

test('a managed path beneath a regular file reports missing without losing root authorization', async t => {
  const f = managedFixture(t)
  f.patch({ locator: path.join(f.file, 'missing.mp4') })
  await assert.rejects(f.resolver.resolve(f.target), error => error instanceof PlaybackFailure && error.code === 'missing')
})

test('managed sources still reject canonical symlink escapes', { skip: process.platform === 'win32' }, async t => {
  const f = managedFixture(t)
  const outside = path.join(f.directory, 'outside.mp4')
  fs.writeFileSync(outside, 'outside the authorized root')
  const link = path.join(f.root.path, 'escape.mp4')
  fs.symlinkSync(outside, link)
  f.patch({ locator: link })
  await assert.rejects(f.resolver.resolve(f.target), error => error instanceof PlaybackFailure && error.code === 'root')
})

test('manual files are rechecked; revision fallback is consistent and physical changes isolate resume points', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-playback-source-'))
  try {
    const file = path.join(directory, 'movie.mp4')
    fs.writeFileSync(file, 'synthetic first version')
    const f = fixture(file)
    const source = await f.resolver.resolve(target)
    await f.resolver.validate(source)
    // Match the native canonical path contract; JS realpath can retain Windows 8.3 aliases.
    assert.equal(JSON.parse(source.fileIdentity!)[0], fs.realpathSync.native(file))
    assert.match(source.resumeKey, /^[a-f\d]{64}$/)
    fs.writeFileSync(file, 'synthetic replacement with another size')
    await assert.rejects(f.resolver.validate(source), error => error instanceof PlaybackFailure && error.code === 'identity')
    const replacement = await f.resolver.resolve(target)
    assert.notEqual(replacement.resumeKey, source.resumeKey)
    fs.unlinkSync(file)
    await assert.rejects(f.resolver.validate(replacement), error => error instanceof PlaybackFailure && error.code === 'missing')
  } finally { fs.rmSync(directory, { recursive: true, force: true }) }
})

test('ownership and archive checks run before granting or probing any locator', async () => {
  const f = fixture('/private/nonexistent.mp4')
  f.status('archived')
  await assert.rejects(f.resolver.resolve(target), error => error instanceof PlaybackFailure && error.code === 'library')
  assert.equal(f.queries(), 0)
  f.status('active'); f.patch({ video_id: 4 })
  await assert.rejects(f.resolver.resolve(target), error => error instanceof PlaybackFailure && error.code === 'resource')
  f.patch({ video_id: 2, kind: 'web' })
  await assert.rejects(f.resolver.resolve(target), error => error instanceof PlaybackFailure && error.code === 'unsupported')
  assert.equal(f.grants.length, 0)
})

test('STRM resolves the stored URL without an original-file grant and isolates resume after a rescan', async () => {
  const url = 'https://video.invalid/play?token=secret&video=1'
  const f = fixture(url)
  f.patch({ kind: 'web', strm_source_path: '/library/TEST-001.strm' })
  const source = await f.resolver.resolve(target)
  assert.equal(source.locator, url)
  assert.equal(source.mode, 'strm')
  assert.equal(source.fileIdentity, undefined)
  assert.match(source.resumeKey, /^[a-f\d]{64}$/)
  await f.resolver.validate(source)
  f.patch({ locator: 'https://video.invalid/play?token=other&video=2' })
  await assert.rejects(f.resolver.validate(source), { code: 'identity' })
  assert.notEqual((await f.resolver.resolve(target)).resumeKey, source.resumeKey)
  f.resolver.release(source)
  assert.deepEqual(f.grants, [])
  assert.deepEqual(f.released, [])
})

test('managed STRM plays directly from local and remote catalogs and rejects invalid HTTP targets', async () => {
  const f = fixture('file:///outside.mp4')
  f.patch({ kind: 'direct', strm_source_path: '/library/TEST-001.strm' })
  await assert.rejects(f.resolver.resolve(target), { code: 'strmUrl' })
  f.patch({ locator: 'http://user:secret@video.invalid/file.mp4' })
  await assert.rejects(f.resolver.resolve(target), error =>
    error instanceof PlaybackFailure && error.code === 'strmUrl' && !error.message.includes('secret'))
  const remote = fixture('https://video.invalid/play', 'remote')
  remote.patch({ kind: 'direct', strm_source_path: '/library/TEST-001.strm' })
  const source = await remote.resolver.resolve(target)
  assert.equal(source.mode, 'strm')
  assert.equal(source.mediaName, 'TEST-001.strm')
  assert.equal(source.locator, 'https://video.invalid/play')
  await remote.resolver.validate(source)
  assert.deepEqual(remote.grants, [])
})

test('remote playback remains valid when another device revocation advances only the shared epoch', async () => {
  const f = fixture('/server/movie.mkv', 'remote')
  const source = await f.resolver.resolve(target)
  assert.equal(source.locator, 'https://server.invalid/play?token=secret')
  assert.equal(source.revision, resourceLocatorRevision({ kind: 'local', locator: '/server/movie.mkv', source_identity: null,
    root_id: null, size_bytes: null, file_mtime_ms: null }))
  assert.deepEqual(f.grants, [{ ...target, locatorRevision: source.revision }])
  assert.deepEqual(f.contexts, [{ sessionBound: true }])
  await f.resolver.validate(source)
  assert.equal(f.grants.length, 1, 'validation never acquires another grant')
  f.epoch(2)
  await assert.doesNotReject(f.resolver.validate(source), 'this device is still authorized for the same catalog and resource')
  assert.equal(f.grants.length, 1, 'a fence refresh must not require another playback grant')
  f.grant(3, 'https://server.invalid/play?token=rotated')
  const rotated = await f.resolver.resolve(target)
  assert.equal(rotated.resumeKey, source.resumeKey)
  assert.ok(!rotated.resumeKey.includes('rotated'))
})

test('remote playback still rejects its own revoked authorization after an epoch change', async () => {
  const f = fixture('/server/movie.mkv', 'remote')
  const source = await f.resolver.resolve(target)
  f.epoch(2); f.sessionState('authInvalid')
  await assert.rejects(f.resolver.validate(source), error => error instanceof PlaybackFailure && error.code === 'authorization')
  assert.equal(f.grants.length, 1)
})

test('remote playback still rejects switching to a different catalog', async () => {
  const f = fixture('/server/movie.mkv', 'remote')
  const source = await f.resolver.resolve(target)
  f.backend.identity.catalogId = 'catalog-2'
  await assert.rejects(f.resolver.validate(source), error => error instanceof PlaybackFailure && error.code === 'identity')
  assert.equal(f.grants.length, 1)
})

test('mismatched resources, URL credentials and non-HTTP grants are rejected without exposing their values', async () => {
  const f = fixture('/server/movie.mkv', 'remote')
  for (const [id, url] of [[4, 'https://server.invalid/play?token=secret'], [3, 'https://user:secret@server.invalid/play'],
    [3, 'file:///private/movie.mp4'], [3, 'invalid grant']] as const) {
    f.grant(id, url)
    await assert.rejects(f.resolver.resolve(target), error => error instanceof PlaybackFailure && error.code === 'grant' && !error.message.includes('secret'))
  }
  assert.equal(f.released.length, 4, 'invalid returned routes cannot consume local capacity')
})

test('a catalog change while obtaining a grant releases the unadopted route', async () => {
  const f = fixture('/server/movie.mkv', 'remote')
  f.afterGrant(() => { f.backend.identity.catalogId = 'replacement' })
  await assert.rejects(f.resolver.resolve(target), error => error instanceof PlaybackFailure && error.code === 'identity')
  assert.deepEqual(f.released, ['https://server.invalid/play?token=secret'])
})

test('direct playback uses the stored HTTP URL and revalidates it without requesting file grants', async () => {
  const locator = 'https://video.invalid/download?signature=a%2Fb'
  for (const mode of ['local', 'remote'] as const) {
    const f = fixture(locator, mode)
    f.patch({ kind: 'direct' })
    const source = await f.resolver.resolve(target)
    assert.equal(source.mode, 'direct')
    assert.equal(source.locator, locator)
    assert.equal(source.mediaName, undefined)
    await f.resolver.validate(source)
    await assert.rejects(f.resolver.resolve(target, 'metadata'), { code: 'unsupported' })
    f.patch({ locator: 'https://video.invalid/new.mp4' })
    await assert.rejects(f.resolver.validate(source), { code: 'identity' })
    f.resolver.release(source)
    for (const invalid of ['file:///private/movie.mp4', 'https://user:secret@video.invalid/a', 'ftp://video.invalid/a']) {
      f.patch({ locator: invalid })
      await assert.rejects(f.resolver.resolve(target), error =>
        error instanceof PlaybackFailure && error.code === 'directUrl' && !error.message.includes('secret'))
    }
    assert.deepEqual(f.grants, [])
    assert.deepEqual(f.released, [])
  }
})

test('cover selection includes direct video and extensionless STRM but excludes ordinary pages, VR and missing media', () => {
  const direct = { kind: 'direct', strm_source_path: null } as const
  assert.ok(canPickCover(direct))
  for (const kind of ['direct', 'web'] as const) {
    const strm = { kind, strm_source_path: 'clip.strm' }
    assert.ok(canPickCover(strm))
    for (const projection of ['vr', 'vr180', 'vr360'] as const) {
      assert.equal(canPickCover({ ...strm, projection }), false)
    }
    assert.equal(canPickCover({ ...strm, is_missing: 1 }), false)
  }
  for (const kind of ['web', 'magnet', 'ed2k'] as const) {
    assert.equal(canPickCover({ kind, strm_source_path: null }), false)
  }
})

test('only the stream reader accepts signed HTTP video links and rejects embedded credentials', () => {
  const signed = 'https://example.test/stream?key=a%2Fb'
  assert.ok(isDecoderStream(signed))
  assert.equal(isPersonalCoverSource(signed), false)
  for (const invalid of ['file:///tmp/movie.mp4', '/tmp/movie.mp4', 'https://user:secret@example.test/movie',
    'ftp://example.test/movie', signed + '\nread', signed + 'a'.repeat(131072)]) {
    assert.equal(isDecoderStream(invalid), false)
  }
})

test('manual probes read HTTP resources without allowing ordinary web pages in the player', async () => {
  const locator = 'https://video.invalid/download?signature=a%2Fb'
  for (const mode of ['local', 'remote'] as const) {
    const f = fixture(locator, mode)
    const inputs: string[][] = []
    const size = { width: 3840, height: 2160 }
    const probe = createResolutionProbe(f.resolver, (url, reader) => {
      inputs.push([url, reader])
      return { close() {}, resolution: async () => size }
    })
    for (const kind of ['direct', 'web'] as const) {
      for (const strm_source_path of ['movie.strm', null]) {
        f.patch({ kind, strm_source_path })
        assert.deepEqual(await probe.run({ id: 'test', action: 'probe', target }), size)
        assert.deepEqual(inputs.pop(), [locator, 'streamProbe'])
        if (!strm_source_path && kind === 'web') await assert.rejects(f.resolver.resolve(target), { code: 'unsupported' })
      }
    }
    assert.deepEqual(f.grants, [])
    assert.deepEqual(f.released, [])
  }
})

test('manual probes reject missing files, download protocols and invalid URLs before opening a decoder', async () => {
  const f = fixture('https://example.invalid/movie.mp4', 'remote')
  let opened = false
  const probe = createResolutionProbe(f.resolver, () => { opened = true; throw new Error('unexpected decoder') })
  for (const row of [
    { kind: 'magnet' }, { kind: 'ed2k' },
    { kind: 'local', strm_source_path: 'movie.strm' },
    { kind: 'local', strm_source_path: null, is_missing: 1 },
    { kind: 'web', is_missing: 1 },
    { kind: 'web', is_missing: 0, locator: 'file:///private/movie.mp4' },
    { kind: 'direct', locator: 'https://user:password@video.invalid/movie.mp4' },
    { kind: 'direct', strm_source_path: 'movie.strm', locator: 'ftp://example.invalid/video' }
  ] as const) {
    f.patch(row)
    assert.equal(await probe.run({ id: 'test', action: 'probe', target }), null)
  }
  assert.equal(opened, false)
  assert.equal(f.grants.length, 0)
})

test('manual probes ignore a replaced link and close a cancelled network reader exactly once', async () => {
  for (const action of ['replace', 'cancel']) {
    const f = fixture('https://video.invalid/stream')
    f.patch({ kind: 'web' })
    let closed = 0
    const probe = createResolutionProbe(f.resolver, () => ({
      close() { closed++ },
      async resolution() {
        if (action === 'replace') f.patch({ locator: 'https://video.invalid/other' })
        else await probe.run({ id: 'test', action: 'cancel' })
        return { width: 1920, height: 1080 }
      }
    }))
    assert.equal(await probe.run({ id: 'test', action: 'probe', target }), null)
    assert.equal(closed, 1)
  }
})

test('manual probing discards dimensions after a file change and releases the grant exactly once', async () => {
  const f = fixture('/media/movie.mp4', 'remote')
  let closed = 0
  const probe = createResolutionProbe(f.resolver, () => ({
    close() { closed++ },
    async resolution() {
      f.patch({ locator: '/media/replaced.mp4' })
      return { width: 1920, height: 1080 }
    }
  }))
  assert.equal(await probe.run({ id: 'test', action: 'probe', target }), null)
  assert.equal(closed, 1)
  assert.equal(f.released.length, 1)
})

test('cancelling a probe during authorization releases the late grant without starting a decoder', async () => {
  const f = fixture('/media/movie.mp4', 'remote')
  let opened = false
  const probe = createResolutionProbe(f.resolver, () => { opened = true; throw new Error('unexpected decoder') })
  f.afterGrant(() => { void probe.run({ id: 'test', action: 'cancel' }) })
  assert.equal(await probe.run({ id: 'test', action: 'probe', target }), null)
  assert.equal(opened, false)
  assert.equal(f.released.length, 1)
})
