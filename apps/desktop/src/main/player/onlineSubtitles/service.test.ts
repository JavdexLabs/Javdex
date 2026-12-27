import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { discoverSubtitleFiles } from '@library/sidecarSubtitles'
import { structuredError } from '@shared/protocol/errors'
import type { CatalogBackend } from '../../application/catalogBackend'
import type { DesktopSettingsStore } from '../../application/desktopPorts'
import { createSubtitleStorage } from '../aiSubtitles/subtitleStorage'
import { playbackCatalogKey, type PlaybackSource } from '../playbackSource'
import { candidateMatch, createOnlineSubtitles } from './service'
import type { FileOffer } from './providers'

const content = Buffer.from('1\r\n00:00:01,000 --> 00:00:02,000\r\n测试')
const file: FileOffer = { url: 'https://example.invalid/sub.srt', format: 'srt', languages: ['zh-CN'], label: '简体中文', suffix: 'zh-CN' }
const target = { libraryId: 1, videoId: 2, resourceId: 3 }
const filename = 'ABC-123-CD2.zh-CN.srt'

async function fixture(t: TestContext, mode: 'local' | 'remote' | 'strm' = 'local') {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-online-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const media = path.join(root, mode === 'strm' ? 'ABC-123-CD2.strm' : 'ABC-123-CD2.mp4')
  await fs.writeFile(media, 'video')
  const prefs = { xunlei: true, subtitlecat: true }
  const state = { generation: 1, anchor: 'v1', legacy: false, personal: false, downloads: 0, refreshed: 0 }
  const queries: string[] = []
  const exports: Buffer[] = []
  const saved: Array<{ name: string; body: string; resourceId: number; anchorRevision: string }> = []
  const backend = {
    mode, get generation() { return state.generation }, identity: { mode, catalogId: 'one' },
    session: () => ({ state: 'available', writerEpoch: 1 }),
    libraries: { get: async () => ({ productionType: state.personal ? 'personal' : 'studio' }) },
    queries: { getVideo: async () => ({ activeLibraryId: 1, code: 'ABC-123', resources: [
      { id: 1, is_primary: 1, part_number: 2 }, { id: 3, is_primary: 0, part_number: 2, duration_seconds: 3600 }
    ] }) },
    supportsVideoSubtitleFiles: () => !state.legacy,
    assets: {
      listSubtitleFiles: async () => ({ anchorRevision: state.anchor, files: saved.map(row => ({ ...row, available: true })) }),
      attachSubtitleFile: async (input: typeof saved[number]) => {
        saved.push(input)
        if (saved.length === 1) throw structuredError('CONNECTION_UNAVAILABLE', '断线')
        return { name: input.name }
      }
    }
  } as unknown as CatalogBackend
  const source = { target, mode, locator: mode === 'local' ? media : 'https://example.invalid/private',
    identityKey: playbackCatalogKey(backend), mediaName: path.basename(media), revision: 'original' } as PlaybackSource
  const storage = createSubtitleStorage(backend)
  if (mode === 'strm') storage.localAnchor = async () => ({ file: media, revision: state.anchor })
  const deps: Parameters<typeof createOnlineSubtitles>[0] = {
    backend, storage, settings: { read: async () => ({ onlineSubtitleSources: prefs }) } as unknown as DesktopSettingsStore,
    resolve: async () => source, validate: async value => { assert.equal(value, source) },
    exportFile: async (_name, bytes) => { exports.push(bytes); return true },
    providers: {
      search: async (provider, keyword) => {
        queries.push(keyword)
        return [{ name: '../abc_123-disc-02.srt', duration: null, ...(provider === 'xunlei' ? { file } : { detail: file.url }) }]
      },
      languages: async () => [file],
      download: async () => { state.downloads++; return content }
    },
    refresh: async value => { assert.equal(value, source); state.refreshed++ },
    playback: () => null, use: async () => {}
  }
  const service = createOnlineSubtitles(deps)
  t.after(() => service.dispose())
  async function select() {
    const context = await service.open(target)
    const [hit] = await service.search(context.id, 'xunlei', 'query')
    assert.equal(JSON.stringify(hit).includes(file.url), false)
    return { id: context.id, key: hit.variants![0].id }
  }
  return { state, prefs, root, media, queries, exports, saved, service, select, deps }
}

test('code and disc hints share filename rules and skip code matching for personal videos', () => {
  for (const name of ['[abc_123] cd2.srt', 'ABC-123-Disc-02.ass', 'abc123.part_2.srt', 'ＡＢＣ １２３ (CD2)']) {
    assert.deepEqual(candidateMatch(name, 'ABC-123'), { codeMatch: true, disc: 2 })
  }
  assert.deepEqual(candidateMatch('FC2-PPV-123456', 'FC2-123456'), { codeMatch: true, disc: null })
  assert.deepEqual(candidateMatch('ABC-1234', 'ABC-123'), { codeMatch: false, disc: null })
  assert.deepEqual(candidateMatch('ABC-123-CD1', ''), { codeMatch: null, disc: 1 })
})

test('personal libraries do not prefill names or query on open and disabled providers cannot be invoked', async t => {
  const f = await fixture(t)
  f.state.personal = true
  f.prefs.xunlei = false
  const context = await f.service.open(target)
  assert.equal(context.code, '')
  assert.equal(context.version, '版本 2')
  assert.equal(context.disc, 2)
  assert.deepEqual(context.providers, ['subtitlecat'])
  await assert.rejects(f.service.search(context.id, 'xunlei', 'not sent'), /停用/)
  assert.deepEqual(f.queries, [])
  const [hit] = await f.service.search(context.id, 'subtitlecat', 'only this')
  assert.deepEqual(f.queries, ['only this'])
  assert.equal(hit.variants, null)
  const [variant] = await f.service.languages(context.id, hit.id)
  f.prefs.subtitlecat = false
  await assert.rejects(f.service.save(context.id, variant.id, 'download'), /停用/)
  assert.equal(f.state.downloads, 0)
  assert.deepEqual((await f.service.open(target)).providers, [])
})

test('local conflicts require an explicit decision and repeated copies preserve originals and AI files', async t => {
  const f = await fixture(t)
  const original = path.join(f.root, filename)
  const ai = path.join(f.root, 'ABC-123-CD2.zh-ja.ai.ass')
  await fs.writeFile(original, 'first')
  await fs.writeFile(ai, 'AI')
  const { id, key } = await f.select()
  await assert.rejects(f.service.save(id, key, 'keep-both'))
  assert.deepEqual(await f.service.save(id, key, 'download'), { status: 'conflict', name: filename })
  assert.equal(f.state.refreshed, 0)
  assert.equal((await fs.readdir(f.root)).length, 3)
  const copy = await f.service.save(id, key, 'keep-both')
  assert.ok(copy.status === 'saved' && !copy.existing)
  assert.match(copy.name, /^ABC-123-CD2\.zh-CN\.external-[a-f0-9]{12}\.srt$/)
  assert.equal(f.state.downloads, 1)
  assert.equal((await f.service.save(id, key, 'download')).status, 'conflict')
  assert.deepEqual(await f.service.save(id, key, 'keep-both'), { ...copy, existing: true })
  assert.equal((await discoverSubtitleFiles(f.media)).length, 3)
  assert.deepEqual(await fs.readFile(path.join(f.root, copy.name)), content)
  assert.equal(await fs.readFile(original, 'utf8'), 'first')
  assert.equal(await fs.readFile(ai, 'utf8'), 'AI')
})

test('closing cancels outstanding searches but already requested files stay bound to the original STRM', async t => {
  const f = await fixture(t, 'strm')
  const { id, key } = await f.select()
  const search = f.deps.providers.search
  f.deps.providers.search = async (_provider, _keyword, signal) => {
    f.service.close(id)
    assert.ok(signal.aborted)
    return []
  }
  const saving = f.service.save(id, key, 'download')
  await assert.rejects(f.service.search(id, 'subtitlecat', 'abc'), { name: 'AbortError' })
  assert.deepEqual(await saving, { status: 'saved', name: filename, existing: false })
  assert.deepEqual(await fs.readFile(path.join(f.root, filename)), content)
  f.deps.providers.search = search
  const next = await f.select()
  assert.deepEqual(await f.service.save(next.id, next.key, 'download'),
    { status: 'saved', name: filename, existing: true })
  await assert.rejects(f.service.save(id, key, 'download'), /失效/)
})

test('a replaced STRM, a changed catalog or a stale search cannot publish files', async t => {
  for (const change of ['anchor', 'catalog', 'search']) {
    const f = await fixture(t, 'strm')
    const { id, key } = await f.select()
    if (change === 'search') await f.service.search(id, 'xunlei', 'replacement')
    f.deps.providers.download = async () => {
      if (change === 'anchor') f.state.anchor = 'v2'
      if (change === 'catalog') f.state.generation++
      return content
    }
    await assert.rejects(f.service.save(id, key, 'download'), /变化|失效/)
    assert.deepEqual(await fs.readdir(f.root), [path.basename(f.media)])
  }
})

test('after a lost server reply retry submits identical bytes and anchor without downloading again', async t => {
  const f = await fixture(t, 'remote')
  const { id, key } = await f.select()
  assert.equal((await f.service.save(id, key, 'download')).status, 'uncertain')
  assert.equal(f.state.refreshed, 0)
  assert.deepEqual(await f.service.save(id, key, 'verify'), { status: 'saved', name: filename, existing: true })
  assert.equal(f.state.downloads, 1)
  assert.equal(f.state.refreshed, 1)
  assert.equal(f.saved[0].resourceId, target.resourceId)
  assert.equal(f.saved[0].anchorRevision, 'v1')
  assert.deepEqual(f.saved[0], f.saved[1])
  assert.deepEqual(Buffer.from(f.saved[0].body, 'base64'), content)
})

test('read-only mounts reuse only identical files with an unchanged revision and media anchor', async t => {
  for (const scenario of ['identical', 'different', 'revision', 'anchor']) {
    const f = await fixture(t, 'remote')
    let revision = 'r1'
    f.deps.storage.listManaged = async () => ({
      anchorRevision: f.state.anchor, files: [{ name: filename, available: true, revision }]
    })
    f.deps.storage.attachRemote = async () => { throw structuredError('READ_ONLY_MOUNT', '只读') }
    f.deps.storage.readManaged = async (_source, name, version) => {
      assert.equal(name, filename)
      assert.equal(version, 'r1')
      if (scenario === 'revision') revision = 'r2'
      if (scenario === 'anchor') f.state.anchor = 'v2'
      return scenario === 'different' ? Buffer.from('different') : content
    }
    const { id, key } = await f.select()
    const result = f.service.save(id, key, 'download')
    if (scenario === 'identical') assert.deepEqual(await result, { status: 'saved', name: filename, existing: true })
    else if (scenario === 'different') assert.equal((await result).status, 'conflict')
    else await assert.rejects(result, /变化/)
    assert.equal(f.state.refreshed, scenario === 'identical' ? 1 : 0)
    assert.deepEqual(f.saved, [])
  }
})

test('unsupported and read-only servers only export explicitly and never mark a file as associated', async t => {
  for (const legacy of [true, false]) {
    const f = await fixture(t, 'remote')
    f.state.legacy = legacy
    f.deps.storage.attachRemote = async () => { throw structuredError('READ_ONLY_MOUNT', '只读') }
    const { id, key } = await f.select()
    assert.equal((await f.service.save(id, key, 'download')).status, 'unavailable')
    assert.deepEqual(f.exports, [])
    assert.equal((await f.service.save(id, key, 'save-as')).status, 'exported')
    assert.deepEqual(f.exports, [content])
    assert.equal(f.state.refreshed, 0)
    await assert.rejects(f.service.use(id, key, 'one'), /失效/)
  }
})

test('a retry after a cache eviction rejects changed content and accepts the original bytes', async t => {
  const f = await fixture(t, 'remote')
  f.state.legacy = true
  f.deps.providers.search = async () => Array.from({ length: 5 }, (_, index) => ({ name: String(index), duration: null, file }))
  const { id } = await f.service.open(target)
  const rows = await f.service.search(id, 'xunlei', 'query')
  for (const hit of rows) assert.equal((await f.service.save(id, hit.variants![0].id, 'download')).status, 'unavailable')
  const key = rows[0].variants![0].id
  f.deps.providers.download = async () => Buffer.concat([content, Buffer.from('changed')])
  await assert.rejects(f.service.save(id, key, 'save-as'), /来源文件已变化/)
  assert.deepEqual(f.exports, [])
  f.deps.providers.download = async () => content
  assert.equal((await f.service.save(id, key, 'save-as')).status, 'exported')
  assert.deepEqual(f.exports, [content])
})

test('export rechecks the source after the native save dialog and cannot publish across catalog changes', async t => {
  for (const change of ['anchor', 'catalog', 'dispose']) {
    const f = await fixture(t, 'remote')
    f.deps.storage.attachRemote = async () => { throw structuredError('READ_ONLY_MOUNT', '只读') }
    const { id, key } = await f.select()
    assert.equal((await f.service.save(id, key, 'download')).status, 'unavailable')
    f.deps.exportFile = async (_name, bytes, validate) => {
      if (change === 'anchor') f.state.anchor = 'v2'
      if (change === 'catalog') f.state.generation++
      if (change === 'dispose') f.service.dispose()
      await validate()
      f.exports.push(bytes)
      return true
    }
    await assert.rejects(f.service.save(id, key, 'save-as'), /变化|aborted/)
    assert.deepEqual(f.exports, [])
  }
})
