import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { CatalogBackend } from '../../application/catalogBackend'
import type { AiRuntimePaths } from '../../services/localModels/runtimeInstaller'
import { streamAccess } from '../streamAccess'
import { batchSubtitleSubmitArgs } from '../playbackSchemas'
import { createPlaybackSourceResolver } from '../playbackSource'
import { createBatchSubtitles, suggestedSubtitleAudio } from './batchSubtitles'
import { subtitleOutputPath } from './subtitleFiles'

const track = (index: number, language: string) => ({ index, language, label: language || '未知' })
test('a sole stream is selected regardless of language; multiple streams require one Japanese match', () => {
  for (const language of ['', 'und', 'eng', 'zho', 'jpn']) {
    assert.equal(suggestedSubtitleAudio([track(4, language)]), 4)
  }
  assert.equal(suggestedSubtitleAudio([track(0, 'eng'), track(2, 'jpn')]), 2)
  assert.equal(suggestedSubtitleAudio([track(0, 'ja-JP'), track(2, 'eng')]), 0)
  for (const tracks of [[], [track(0, 'eng'), track(1, 'zho')], [track(1, 'jpn'), track(3, 'ja')], [track(1, ''), track(3, '')]]) {
    assert.equal(suggestedSubtitleAudio(tracks), null)
  }
})

test('batch preview and commit use scoped identities, recheck files and tracks, and isolate per-film failures', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-batch-subtitles-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  function resource(id: number, video: number, name: string, primary = false, kind = 'local') {
    const locator = path.join(root, name)
    return { id, library_id: 1, video_id: video, kind, is_primary: Number(primary), root_id: null, locator, display_locator: locator }
  }
  const resources = [resource(10, 1, 'missing.mp4', true), resource(11, 1, 'disc-a.mp4'), resource(12, 1, 'disc-b.mp4'),
    resource(20, 2, 'second.mp4', true), resource(21, 2, 'alternate.mp4'), resource(30, 3, 'link.strm', true, 'url')]
  for (const row of resources.filter(r => [11, 12, 20, 21].includes(r.id))) await fs.writeFile(row.locator, 'fixture')
  const backend = { mode: 'local', generation: 1, identity: { mode: 'local', catalogId: 'test' },
    session: () => ({ state: 'available', writerEpoch: 1 }), libraries: { get: async () => ({ status: 'active' }) },
    queries: {
      getVideo: async ({ scope, videoId }: { scope: { libraryId: number }; videoId: number }) => {
        assert.equal(scope.libraryId, 1)
        const identity = videoId === 1 ? { code: '', title: '旅行' } : { code: 'CODE-' + videoId }
        return { id: videoId, ...identity, resources: resources.filter(r => r.video_id === videoId) }
      },
      getResource: async ({ resourceId }: { resourceId: number }) => resources.find(r => r.id === resourceId)
    }
  }
  const catalog = backend as unknown as CatalogBackend
  const enqueued: string[] = []
  const policies: Array<string | undefined> = []
  let leases = 0
  let mediaAudio = [track(1, 'eng'), track(2, 'jpn')]
  const service = createBatchSubtitles({ backend: catalog, resolver: createPlaybackSourceResolver(catalog),
    paths: () => ({ asrVersion: 'a', translationVersion: 't' }) as AiRuntimePaths,
    acquire: async () => { leases++; return () => { leases-- } },
    inspectMedia: async () => { assert.equal(leases, 1); return { duration: 10, audio: mediaAudio } },
    queue: { matchingJobs: async () => [], enqueueBatchItem: async (_s, _audio, _dur, _out, { title, existingPolicy }) => {
      assert.equal(leases, 1)
      enqueued.push(title)
      policies.push(existingPolicy)
      return { id: 'test', outcome: 'queued', message: '已加入队列' }
    } }
  })
  const ctx = await service.start()
  const preview = (videoId: number, resourceId: number | null = null) => service.preview(ctx, 1, videoId, resourceId)
  assert.equal((await preview(1)).resourceId, null)
  const selected = await preview(1, 12)
  assert.equal(selected.code, '旅行')
  assert.equal(selected.suggestedAudio, 2)
  assert.equal((await preview(1, 99)).resourceId, null)
  assert.match((await preview(3)).error ?? '', /没有可生成字幕/)
  const primary = await preview(2)
  assert.equal(primary.resourceId, 20)
  const first = { videoId: 1, resourceId: 12, signature: selected.signature, audioIndex: 2 }
  const second = { videoId: 2, resourceId: 20, signature: primary.signature, audioIndex: 2 }
  await fs.appendFile(resources[2].locator, 'replaced')
  const results = await service.submit(ctx, 1, 'bilingual', [first, second])
  assert.deepEqual(results.map(r => r.outcome), ['failed', 'queued'])
  assert.match(results[0].message, /文件已变化/)
  assert.deepEqual(enqueued, ['CODE-2 · second.mp4'])
  mediaAudio = [track(1, 'jpn')]
  assert.match((await service.submit(ctx, 1, 'japanese', [second]))[0].message, /音轨已变化/)
  await fs.writeFile(subtitleOutputPath(resources[3].locator, 'japanese'), 'existing')
  const existing = (await preview(2)).existingFiles.japanese
  assert.equal(existing?.name, 'second.ja.ai.ass')
  assert.ok(existing?.revision)
  assert.equal((await service.submit(ctx, 1, 'japanese', [second]))[0].outcome, 'skipped')
  const replace = { ...second, audioIndex: 1, replaceRevision: existing.revision }
  assert.equal((await service.submit(ctx, 1, 'japanese', [replace]))[0].outcome, 'queued')
  await fs.appendFile(subtitleOutputPath(resources[3].locator, 'japanese'), 'edited')
  assert.match((await service.submit(ctx, 1, 'japanese', [replace]))[0].message, /原字幕已变化/)
  assert.match((await service.submit(ctx, 1, 'bilingual', [replace]))[0].message, /原字幕已变化/)
  const overwrite = { ...second, audioIndex: 1, existingPolicy: 'overwrite' as const }
  assert.equal((await service.submit(ctx, 1, 'japanese', [{ ...overwrite, existingPolicy: 'skip' }]))[0].outcome, 'skipped')
  const args = batchSubtitleSubmitArgs.parse([ctx, 1, 'japanese', [overwrite]])
  assert.equal((await service.submit(...args))[0].outcome, 'queued')
  assert.deepEqual(policies, [undefined, undefined, 'overwrite'])
  for (const invalid of [{ ...overwrite, existingPolicy: 'other' }, { ...overwrite, replaceRevision: existing.revision }]) {
    assert.equal(batchSubtitleSubmitArgs.safeParse([ctx, 1, 'japanese', [invalid]]).success, false)
  }
  await fs.unlink(resources[1].locator)
  const personal = await preview(1)
  assert.equal(personal.resourceId, 12)
  const item = { ...first, signature: personal.signature, audioIndex: 1 }
  assert.equal((await service.submit(ctx, 1, 'bilingual', [item]))[0].outcome, 'queued')
  assert.equal(enqueued.at(-1), '旅行 · disc-b.mp4')
  backend.generation++
  await assert.rejects(preview(2), /已切换/)
  backend.mode = 'remote'
  assert.notEqual(await service.start(), ctx)
  assert.equal(leases, 0)
})

test('a paused STRM preview leaves the batch probe available to local files', async () => {
  const backend = { mode: 'local', identity: { mode: 'local', catalogId: 'test' }, session: () => ({ state: 'available' }),
    queries: { getVideo: async () => ({ id: 2, code: 'T', resources: [
      { id: 3, library_id: 1, kind: 'web', strm_source_path: 'T.strm', display_locator: 'T.strm' },
      { id: 4, library_id: 1, kind: 'local', display_locator: 'T.mp4' }
    ] }) } } as unknown as CatalogBackend
  const resolver = {
    resolve: async (target: { resourceId: number }) => ({ target, mode: target.resourceId === 3 ? 'strm' : 'local',
      locator: target.resourceId === 3 ? 'https://gateway.invalid/media' : 'T.mp4', resumeKey: String(target.resourceId) }),
    validate: async () => {}, release: () => {}
  } as unknown as ReturnType<typeof createPlaybackSourceResolver>
  const reads: string[] = []
  const service = createBatchSubtitles({ backend, resolver, paths: () => ({} as AiRuntimePaths),
    acquire: async () => () => {}, storage: { inspect: async () => ({ files: {} }) },
    inspectMedia: async (_, url) => { reads.push(url); return { duration: 60, audio: [track(1, 'ja')] } },
    queue: { matchingJobs: async () => [], enqueueBatchItem: async () => assert.fail() } })
  const ctx = await service.start()
  streamAccess.playback(true)
  const paused = service.preview(ctx, 1, 2, 3)
  const local = service.preview(ctx, 1, 2, 4)
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(reads, ['T.mp4'])
  } finally { streamAccess.playback(false) }
  assert.equal((await local).suggestedAudio, 1)
  assert.equal((await paused).suggestedAudio, 1)
  assert.deepEqual(reads, ['T.mp4', 'https://gateway.invalid/media'])
})

test('closing a batch inspection aborts its probe, releases its lease and never queues an item', async () => {
  const backend = { mode: 'local', identity: { mode: 'local', catalogId: 'test' }, session: () => ({ state: 'available' }),
    queries: { getVideo: async () => ({ id: 2, code: 'T', resources: [
      { id: 3, library_id: 1, kind: 'web', strm_source_path: '/media/T.strm', display_locator: 'T.strm', is_primary: 1 }
    ] }) } } as unknown as CatalogBackend
  const media = { target: { libraryId: 1, videoId: 2, resourceId: 3 }, mode: 'strm',
    locator: 'https://gateway.invalid/media', resumeKey: 'resume', mediaName: 'T.strm' }
  const resolver = { resolve: async () => media, validate: async () => {}, release: () => {} } as unknown as ReturnType<typeof createPlaybackSourceResolver>
  let leases = 0, began!: () => void
  const started = new Promise<void>(done => { began = done })
  const service = createBatchSubtitles({ backend, resolver, paths: () => ({} as AiRuntimePaths),
    acquire: async () => { leases++; return () => { leases-- } },
    storage: { inspect: async () => ({ files: {}, anchorRevision: 'a' }) },
    inspectMedia: async (_, _url, signal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
      began()
    }), queue: { matchingJobs: async () => [], enqueueBatchItem: async () => assert.fail() } })
  const ctx = await service.start()
  const controller = new AbortController()
  const result = service.preview(ctx, 1, 2, null, controller.signal)
  await started
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(leases, 0)
})
