import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readStreamRevision, SubtitleStreamError } from './strmSubtitleSource'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createSubtitleTasks } from './subtitleTasks'
import { SubtitleAudioError } from './subtitleAudioTimeline'
import type { SubtitleStorage } from './subtitleStorage'
import { subtitleTaskCommandSchema } from '../playbackSchemas'
import type { PlaybackSource } from '../playbackSource'
import type { AiRuntimePaths } from '../../services/localModels/runtimeInstaller'
import type { createOfflineSubtitleInference } from './offlineInference'
import { discoverSubtitleFiles } from '@library/sidecarSubtitles'
import { subtitleOutputPath, publishSubtitleFile, inspectSubtitleOutput } from './subtitleFiles'
import { createBackgroundSubtitleDisplay } from './backgroundSubtitleDisplay'
import { createSubtitleDiscovery } from '../subtitleDiscovery'
import { renderSubtitleAss } from './subtitleDocument'
import type { AiSubtitleSnapshot } from '@shared/desktop/aiSubtitles'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import type { NativePlayback } from '../nativePlayback'

async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) { if (predicate()) return; await delay(10) }
  assert.fail('subtitle task did not reach expected state')
}
async function fixture(storage?: SubtitleStorage) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-subtitle-tasks-'))
  const source: PlaybackSource = { title: 'fixture', target: { libraryId: 1, videoId: 2, resourceId: 3 },
    mode: 'local', locator: path.join(root, 'ABC-123.mp4'), identityKey: 'catalog', revision: '1', resumeKey: 'file-v1', fileIdentity: 'physical-v1' }
  await fs.writeFile(source.locator, 'fixture')
  let recognizes = 0, translations = 0, leases = 0, changed = false, failTranslation = false
  let recognizeWait = async (signal: AbortSignal, _start: number, _quality: (value: 'partial' | 'estimated') => void): Promise<void> => { signal.throwIfAborted() }
  const paths = { asrVersion: 'asr1', translationVersion: 'tr1', kotoba: 'kotoba', translationModel: 'translation' } as AiRuntimePaths
  const dependencies = { root: path.join(root, 'tasks'), cacheRoot: path.join(root, 'old-cache'), storage,
    resolve: async () => ({ ...source, ...(changed ? { resumeKey: 'new-file' } : {}) }),
    validate: async () => { if (changed) throw new Error('resource changed') },
    runtime: { installed: async () => true, paths: () => paths },
    acquireRuntime: async () => { leases++; return () => { leases-- } },
    inference: (() => ({
      probe: async () => ({ index: 1, identity: 'audio1' }),
      recognize: async (_locator, _index, start, end, signal, quality) => {
        recognizes++; await recognizeWait(signal, start, quality!); return [{ start, end, japanese: '原文' }]
      },
      translate: async cues => { translations++; if (failTranslation) throw new Error('translation failed'); return cues.map(cue => ({ ...cue, chinese: '译文' })) },
      close: async () => {}, translateText: async () => ''
    })) as typeof createOfflineSubtitleInference }
  let jobs = createSubtitleTasks(dependencies)
  return { root, source, paths, get jobs() { return jobs }, recognizes: () => recognizes, translations: () => translations, leases: () => leases,
    waitRecognition: (fn: typeof recognizeWait) => { recognizeWait = fn }, failTranslation: (value: boolean) => { failTranslation = value },
    changeSource: () => { changed = true }, restart: async (beforeOpen?: () => Promise<void>) => {
      await jobs.close(); await beforeOpen?.(); jobs = createSubtitleTasks(dependencies); await jobs.ready
    },
    cleanup: async () => { await jobs.close(); await fs.rm(root, { recursive: true, force: true }) } }
}

test('single remote STRM generation uses the checkpoint queue and retains results when a saved file is deleted', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-remote-strm-queue-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  let holdProbe = false, finishProbe: (() => void) | undefined
  const server = createServer((_, res) => {
    const reply = () => res.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes 1-1/100' }).end('x')
    if (holdProbe) finishProbe = reply
    else reply()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  t.after(() => { server.close(); server.closeAllConnections() })
  const source: PlaybackSource = { title: 'STRM', mediaName: 'MOVIE.strm', target: { libraryId: 1, videoId: 2, resourceId: 3 },
    mode: 'strm', locator: 'http://127.0.0.1:' + address.port + '/get?signature=private', identityKey: 'remote', revision: '1', resumeKey: 'strm-v1' }
  const audioReads: string[] = [], publications: string[] = []
  let disconnected = false, anchorRevision = 'a'.repeat(64), changeDuringProbe = false
  let state = ''
  const tasks = createSubtitleTasks({ root, cacheRoot: path.join(root, 'cache'), resolve: async () => {
    if (disconnected) throw new Error('服务端已断开')
    return source
  }, validate: async () => {},
    storage: {
      inspect: async () => ({ files: {}, anchorRevision }),
      readSaved: async () => [],
      publishRemote: async (_source, output, anchor, content) => {
        assert.equal(output, 'bilingual')
        assert.equal(anchor, 'a'.repeat(64))
        publications.push(content)
        return { name: 'MOVIE.zh-ja.ai.ass' }
      }
    },
    runtime: { installed: async () => true, paths: () => ({ asrVersion: 'asr', translationVersion: 'translate' }) as AiRuntimePaths },
    acquireRuntime: async () => () => {},
    inference: ((_paths, _work, options) => {
      assert.equal(options?.strmInput, true)
      return {
        probe: async (url: string) => {
          audioReads.push(url)
          if (changeDuringProbe) anchorRevision = 'c'.repeat(64)
          return { index: 1, identity: 'audio', streamRevision: await readStreamRevision(url, AbortSignal.timeout(5000)) }
        },
        recognize: async (url: string, _index: number, start: number, end: number) => {
          audioReads.push(url)
          return [{ start, end, japanese: '日本語' }]
        },
        translate: async cues => cues.map(cue => ({ ...cue, chinese: '中文' })),
        close: async () => {}, translateText: async () => ''
      }
    }) as typeof createOfflineSubtitleInference
  })
  tasks.subscribe(() => { void tasks.snapshot().then(snapshot => { state = snapshot.tasks[0]?.status ?? '' }) })
  try {
    tasks.observe(true, null, 0)
    const start = (audio = 1, current = () => true) => tasks.startForPlayback(source, audio, 4, current)
    await assert.rejects(start(1, () => false), /播放会话或音轨已变化/)
    assert.equal((await tasks.snapshot()).tasks.length, 0)
    const [id, repeated] = await Promise.all([start(), start()])
    assert.ok(id)
    assert.equal(repeated, id)
    holdProbe = true
    const pending = start()
    await until(() => !!finishProbe)
    await tasks.action(id, 'pause')
    holdProbe = false
    finishProbe!()
    assert.equal(await pending, id)
    assert.equal(tasks.state(id)?.job.status, 'paused', 'a slow probe must not undo a later pause')
    assert.equal(await start(), id)
    assert.deepEqual((await tasks.snapshot()).tasks.map(task => [task.id, task.status]), [[id, 'queued']])
    await tasks.action(id, 'pause')
    assert.equal(await tasks.startForPlayback(source, 1, 4, () => true, undefined, null), id)
    assert.deepEqual((await tasks.snapshot()).tasks.map(task => [task.id, task.status]), [[id, 'paused']])
    anchorRevision = 'b'.repeat(64)
    const changed = await start()
    assert.ok(changed && changed !== id)
    changeDuringProbe = true
    tasks.observe(true, changed, 0)
    await until(() => tasks.state(changed)?.job.status === 'failed')
    assert.match(tasks.state(changed)?.job.error ?? '', /STRM 文件已变化/)
    assert.deepEqual(audioReads.splice(0), [source.locator], 'stop before reading the first interval of the changed resource')
    changeDuringProbe = false
    tasks.observe(true, null, 0)
    await tasks.action(changed, 'remove')
    anchorRevision = 'a'.repeat(64)
    assert.deepEqual((await tasks.snapshot()).tasks.map(task => [task.id, task.status]), [[id, 'paused']])
    await tasks.action(id, 'resume')
    tasks.observe(false, null, 0)
    await until(() => state === 'completed')
    assert.deepEqual(audioReads, [source.locator, source.locator])
    assert.match(publications[0], /日本語.*中文|中文.*日本語/)
    await tasks.deleteRemoteFile(source, 'MOVIE.zh-ja.ai.ass', async () => {})
    assert.equal((await tasks.snapshot()).tasks[0].status, 'awaiting-save')
    assert.equal(await start(), id)
    assert.equal(tasks.state(id)?.job.status, 'awaiting-save')
    tasks.observe(true, null, 0)
    const japanese = await tasks.enqueue(source, 2, 2, 'japanese')
    await tasks.action(japanese, 'pause')
    assert.equal(await start(2), japanese)
    assert.equal(tasks.state(japanese)?.job.status, 'queued')
    assert.equal(tasks.state(japanese)?.job.duration, 4)
    const queued = JSON.parse(await fs.readFile(path.join(root, 'tasks.json'), 'utf8')).jobs[1]
    assert.equal(queued.streamRevision, await readStreamRevision(source.locator, AbortSignal.timeout(5000)))
    await tasks.action(japanese, 'remove')
    tasks.observe(false, null, 0)
    disconnected = true
    const filename = path.join(root, 'export.ass')
    await tasks.action(id, 'retry-save', { filename, replace: true })
    assert.equal(await fs.readFile(filename, 'utf8'), publications[0])
    assert.equal((await tasks.snapshot()).tasks[0].status, 'completed')
  } finally { await tasks.close() }
  assert.doesNotMatch(await fs.readFile(path.join(root, 'tasks.json'), 'utf8'), /signature|media\.invalid/)
})

test('resource snapshots isolate identical target IDs across catalog identities', async () => {
  const f = await fixture()
  try {
    f.jobs.observe(true, null, 0)
    const id = await f.jobs.enqueue(f.source, 1, 15)
    const original = await f.jobs.snapshot(f.source.target)
    assert.deepEqual(original.tasks.map(task => task.id), [id])
    f.changeSource()
    assert.deepEqual((await f.jobs.snapshot(f.source.target)).tasks, [])
    assert.deepEqual((await f.jobs.snapshot()).tasks.map(task => task.id), [id])
  } finally { await f.cleanup() }
})

test('batch overwrite survives restart and replaces only the selected output after generation succeeds', async () => {
  const f = await fixture()
  try {
    f.jobs.observe(true, null, 0)
    const dest = subtitleOutputPath(f.source.locator, 'bilingual')
    const other = subtitleOutputPath(f.source.locator, 'japanese')
    await fs.writeFile(dest, 'old')
    await fs.writeFile(other, 'original')
    const add = (existingPolicy: 'skip' | 'overwrite') =>
      f.jobs.enqueueBatchItem(f.source, 1, 15, 'bilingual', { title: 'fixture', existingPolicy })
    assert.equal((await add('skip')).outcome, 'skipped')
    const { id } = await add('overwrite')
    assert.ok(id)
    assert.equal((await add('overwrite')).outcome, 'skipped')
    await f.restart()
    f.waitRecognition(async () => { throw new SubtitleStreamError('源文件暂时离线') })
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'failed' && !f.leases())
    assert.equal(await fs.readFile(dest, 'utf8'), 'old')
    await fs.writeFile(dest, 'edited while paused')
    f.waitRecognition(async () => {})
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    assert.equal(f.jobs.state(id)?.job.saveConflict, undefined)
    assert.match(await fs.readFile(dest, 'utf8'), /译文/)
    assert.equal(await fs.readFile(other, 'utf8'), 'original')
  } finally { await f.cleanup() }
})

test('batch skip never takes ownership of a subtitle that appears during generation', async () => {
  const f = await fixture()
  try {
    const dest = subtitleOutputPath(f.source.locator, 'japanese')
    f.waitRecognition(async () => { await fs.writeFile(dest, 'external') })
    const { id } = await f.jobs.enqueueBatchItem(f.source, 1, 15, 'japanese', { title: 'fixture', existingPolicy: 'skip' })
    assert.ok(id)
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    await f.restart()
    const job = f.jobs.state(id)?.job
    assert.equal(job?.skippedExisting, true)
    assert.deepEqual(await f.jobs.matchingJobs(f.source), [])
    assert.equal(job?.saveConflict, undefined)
    assert.equal(job?.canDeleteOutput, false)
    await assert.rejects(f.jobs.action(id, 'delete-output'), /没有已保存的字幕/)
    assert.equal(await fs.readFile(dest, 'utf8'), 'external')
  } finally { await f.cleanup() }
})

test('batch overwrite rechecks a file created between output inspection and publication', async t => {
  const f = await fixture()
  try {
    const dest = subtitleOutputPath(f.source.locator, 'japanese')
    const link = fs.link
    let raced = false
    t.mock.method(fs, 'link', async (...args: Parameters<typeof fs.link>) => {
      if (args[1] === dest) { raced = true; await fs.writeFile(dest, 'external') }
      return link(...args)
    })
    const { id } = await f.jobs.enqueueBatchItem(f.source, 1, 15, 'japanese', { title: 'fixture', existingPolicy: 'overwrite' })
    assert.ok(id)
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    assert.equal(raced, true)
    assert.match(await fs.readFile(dest, 'utf8'), /原文/)
  } finally { await f.cleanup() }
})

test('batch overwrite never replaces a directory or requests overwrite confirmation for it', async () => {
  const f = await fixture()
  try {
    const dest = subtitleOutputPath(f.source.locator, 'japanese')
    f.waitRecognition(async () => { await fs.mkdir(dest) })
    const { id } = await f.jobs.enqueueBatchItem(f.source, 1, 15, 'japanese', { title: 'fixture', existingPolicy: 'overwrite' })
    assert.ok(id)
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save' && !f.leases())
    assert.equal(f.jobs.state(id)?.job.saveConflict, undefined)
    assert.match(f.jobs.state(id)?.job.error ?? '', /普通文件/)
    assert.ok((await fs.stat(dest)).isDirectory())
  } finally { await f.cleanup() }
})

test('batch resume honors overwrite if a subtitle appeared after preview and retries only the save on persistent contention', async t => {
  const f = await fixture()
  try {
    f.jobs.observe(true, null, 0)
    const { id } = await f.jobs.enqueueBatchItem(f.source, 1, 15, 'japanese', { title: 'fixture', existingPolicy: 'skip' })
    assert.ok(id)
    await f.jobs.action(id, 'pause')
    const dest = subtitleOutputPath(f.source.locator, 'japanese')
    await fs.writeFile(dest, 'external')
    const resumed = await f.jobs.enqueueBatchItem(f.source, 1, 15, 'japanese', { title: 'fixture', existingPolicy: 'overwrite', resumeId: id })
    assert.equal(resumed.outcome, 'resumed')
    const rename = fs.rename
    let attempts = 0
    const busy = t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
      if (args[1] === dest) {
        attempts++
        throw Object.assign(new Error('changed'), { code: 'ESTALE' })
      }
      return rename(...args)
    })
    f.jobs.observe(false, null, 0)
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save' && !f.leases())
    assert.equal(attempts, 2)
    assert.equal(f.jobs.state(id)?.job.saveConflict, undefined)
    assert.match(f.jobs.state(id)?.job.error ?? '', /重试保存/)
    assert.equal(await fs.readFile(dest, 'utf8'), 'external')
    busy.mock.restore()
    await f.restart()
    assert.equal(f.jobs.state(id)?.job.saveConflict, undefined)
    await f.jobs.action(id, 'retry-save')
    assert.equal(f.jobs.state(id)?.job.status, 'completed')
    assert.match(await fs.readFile(dest, 'utf8'), /原文/)
    assert.equal(f.recognizes(), 1)
  } finally { await f.cleanup() }
})

test('remote batch overwrite uses the latest subtitle revision and the original media anchor', async () => {
  const anchorRevision = 'c'.repeat(64), name = 'ABC-123.ja.ai.ass'
  let current = 'a'.repeat(64)
  const revisions: Array<string | undefined> = []
  const f = await fixture({
    inspect: async () => ({ files: { japanese: { name, revision: current } }, anchorRevision }),
    readSaved: async () => [],
    publishRemote: async (_source, output, anchor, body, revision) => {
      assert.equal(anchor, anchorRevision)
      assert.equal(output, 'japanese')
      assert.match(body, /原文/)
      revisions.push(revision)
      return { name }
    }
  })
  try {
    f.waitRecognition(async () => { current = 'b'.repeat(64) })
    const { id } = await f.jobs.enqueueBatchItem(f.source, 1, 15, 'japanese', { title: 'fixture', existingPolicy: 'overwrite', anchorRevision })
    assert.ok(id)
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    assert.deepEqual(revisions, ['b'.repeat(64)])
  } finally { await f.cleanup() }
})

test('batch joins the device queue exactly once, respects user pauses and never replaces an existing sidecar', async () => {
  const f = await fixture()
  try {
    f.jobs.observe(true, null, 0)
    const add = (resumeId?: string) => f.jobs.enqueueBatchItem(f.source, 1, 42, 'bilingual', { title: 'ABC-123 · ABC-123.mp4', resumeId })
    const destination = subtitleOutputPath(f.source.locator, 'bilingual')
    await fs.writeFile(destination, 'user-owned')
    assert.equal((await add()).outcome, 'skipped')
    assert.equal((await f.jobs.snapshot()).tasks.length, 0)
    assert.equal(await fs.readFile(destination, 'utf8'), 'user-owned')
    await fs.unlink(destination)
    await fs.writeFile(path.join(f.root, 'ABC-123.zh.srt'), 'existing translation')
    const [first, duplicate] = await Promise.all([add(), add()])
    assert.equal(first.outcome, 'queued')
    assert.equal(duplicate.outcome, 'skipped')
    assert.equal(await f.jobs.enqueue(f.source, 1, 42), first.id)
    assert.equal((await f.jobs.snapshot()).tasks.length, 1)
    const [job] = await f.jobs.matchingJobs(f.source)
    assert.equal(job.status, 'queued')
    await f.jobs.action(job.id, 'pause')
    assert.equal((await add()).outcome, 'skipped')
    assert.equal((await add('stale-id')).outcome, 'skipped')
    assert.equal((await add(job.id)).outcome, 'resumed')
    await f.jobs.action(job.id, 'remove')
    assert.equal((await add(job.id)).outcome, 'skipped')
    assert.deepEqual(await f.jobs.matchingJobs(f.source), [])
    assert.equal(f.recognizes(), 0)
  } finally { await f.cleanup() }
})

test('bulk shortcuts stop the active worker, respect changed states and keep published subtitles on clear', async t => {
  const f = await fixture()
  try {
    const file = subtitleOutputPath(f.source.locator, 'japanese')
    let finishSave!: () => void
    const saving = new Promise<void>(resolve => { finishSave = resolve })
    const link = fs.link
    t.mock.method(fs, 'link', async (...args: Parameters<typeof fs.link>) => {
      if (args[1] === file) await saving
      return link(...args)
    })
    const saved = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    try {
      await until(() => f.jobs.state(saved)?.job.status === 'saving')
      await f.jobs.bulkAction('remove-active', [saved])
      await f.jobs.bulkAction('clear-completed', [saved])
      await assert.rejects(f.jobs.action(saved, 'remove'), /字幕正在保存/)
    } finally { finishSave() }
    await until(() => f.jobs.state(saved)?.job.status === 'completed' && f.leases() === 0)
    const original = await fs.readFile(file, 'utf8')
    f.jobs.observe(true, null, 0)
    const running = await f.jobs.enqueue(f.source, 1, 60)
    const waiting = await f.jobs.enqueue(f.source, 2, 60)
    f.waitRecognition(signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })))
    f.jobs.observe(false, null, 0)
    await until(() => f.jobs.state(running)?.job.status === 'running' && f.leases() === 1)
    const both = [running, waiting]
    const states = () => both.map(id => f.jobs.state(id)?.job.status)
    await f.jobs.bulkAction('pause', [saved, ...both])
    assert.deepEqual(states(), ['paused', 'paused'])
    assert.equal(f.leases(), 0)
    f.jobs.observe(true, null, 0)
    const later = await f.jobs.enqueue(f.source, 3, 60)
    await f.jobs.bulkAction('resume', both)
    assert.deepEqual(states(), ['queued', 'queued'])
    f.jobs.observe(true, running, 0)
    await until(() => f.jobs.state(running)?.job.status === 'running' && f.leases() === 1)
    await f.jobs.bulkAction('remove-active', [saved, ...both])
    assert.equal(f.leases(), 0)
    assert.deepEqual(states(), [undefined, undefined])
    assert.equal(f.jobs.state(saved)?.job.status, 'completed')
    assert.equal(f.jobs.state(later)?.job.status, 'queued')
    await f.jobs.bulkAction('clear-completed', [saved, later])
    assert.equal(f.jobs.state(saved), null)
    await f.restart(async () => {
      const filename = path.join(f.root, 'tasks', 'tasks.json')
      const manifest = JSON.parse(await fs.readFile(filename, 'utf8'))
      assert.deepEqual(manifest.jobs.map((job: { id: string }) => job.id), [later])
      Object.assign(manifest.jobs[0], { status: 'cancelled', recognizedSeconds: 30 })
      await fs.writeFile(filename, JSON.stringify(manifest))
    })
    assert.equal(f.jobs.state(later)?.job.status, 'paused')
    assert.equal(f.jobs.state(later)?.job.recognizedSeconds, 30)
    assert.equal(await fs.readFile(file, 'utf8'), original)
  } finally { await f.cleanup() }
})

test('explicit regeneration from a completed job recognizes and translates again, preserving its destination until success', async () => {
  const f = await fixture()
  try {
    const original = await f.jobs.enqueue(f.source, 1, 15)
    await until(() => f.jobs.state(original)?.job.status === 'completed' && f.leases() === 0)
    const japanese = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(japanese)?.job.status === 'completed' && f.leases() === 0)
    assert.equal(f.recognizes(), 1, 'ordinary jobs can share the original recognition')
    const dest = subtitleOutputPath(f.source.locator, 'bilingual')
    await fs.writeFile(dest, 'previous edit')
    const revision = (await inspectSubtitleOutput(dest))?.revision
    assert.ok(revision)
    f.jobs.observe(true, null, 0)
    const add = () => f.jobs.enqueueBatchItem(f.source, 1, 15, 'bilingual', { title: 'fixture', replaceRevision: revision })
    const [first, duplicate] = await Promise.all([add(), add()])
    assert.equal(first.outcome, 'queued'); assert.equal(duplicate.outcome, 'skipped')
    assert.deepEqual((await f.jobs.snapshot()).tasks.map(job => job.id), [original, japanese, first.id])
    const id = first.id!
    assert.notEqual(id, original)
    await f.restart()
    assert.equal(f.jobs.state(id)?.job.status, 'paused')
    f.failTranslation(true)
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save' && f.leases() === 0)
    assert.match(f.jobs.state(id)!.job.audioWarning!, /缺少译文/)
    assert.equal(await fs.readFile(dest, 'utf8'), 'previous edit')
    assert.equal(f.jobs.state(original)?.job.outputName, path.basename(dest))
    assert.equal(f.recognizes(), 2)
    f.failTranslation(false)
    await f.jobs.action(id, 'resume')
    await until(() => !!f.jobs.state(id)?.job.saveConflict && !f.leases())
    await f.jobs.resolveConflict(id, 'overwrite', revision)
    assert.equal(f.jobs.state(id)?.job.status, 'completed')
    assert.match(await fs.readFile(dest, 'utf8'), /译文/)
    assert.equal(f.jobs.state(original)?.job.outputName, null)
    const exported = path.join(f.root, 'original.srt')
    await f.jobs.action(original, 'retry-save', { filename: exported, replace: false, srt: true })
    assert.match(await fs.readFile(exported, 'utf8'), /原文/)
    assert.equal(f.recognizes(), 2)
    assert.equal(f.translations(), 4)
    await assert.rejects(add(), /覆盖目标已变化/)
  } finally { await f.cleanup() }
})

test('replacing from another audio track transfers ownership even when the output bytes match', async () => {
  const f = await fixture()
  try {
    const old = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(old)?.job.status === 'completed' && f.leases() === 0)
    const dest = subtitleOutputPath(f.source.locator, 'japanese')
    const previous = await fs.readFile(dest, 'utf8')
    const revision = (await inspectSubtitleOutput(dest))?.revision
    assert.ok(revision)
    const next = await f.jobs.enqueue(f.source, 2, 15, 'japanese', { replaceRevision: revision })
    await until(() => f.jobs.state(next)?.job.status === 'completed')
    assert.equal(f.jobs.state(old)?.job.outputName, null)
    await assert.rejects(f.jobs.action(old, 'delete-output'), /没有已保存的字幕/)
    assert.equal(await fs.readFile(dest, 'utf8'), previous)
  } finally { await f.cleanup() }
})

test('a volume without hard links saves new files exclusively, including when another writer wins the race', async t => {
  const f = await fixture()
  try {
    t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('link unavailable'), { code: 'ENOTSUP' }) })
    const file = subtitleOutputPath(f.source.locator, 'japanese')
    const id = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(id)?.job.status === 'completed')
    assert.match(await fs.readFile(file, 'utf8'), /原文/)
    const concurrent = subtitleOutputPath(f.source.locator, 'bilingual')
    await assert.rejects(publishSubtitleFile(concurrent, 'replacement', false, () => fs.writeFile(concurrent, 'user')), { code: 'EEXIST' })
    assert.equal(await fs.readFile(concurrent, 'utf8'), 'user')
    assert.ok(!(await fs.readdir(f.root)).some(file => file.endsWith('.tmp')))
  } finally { await f.cleanup() }
})

test('unwritable destinations and non-regular files never offer overwrite', async t => {
  const f = await fixture()
  try {
    t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('directory denied'), { code: 'EACCES' }) })
    const id = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save' && !f.leases())
    assert.equal(f.jobs.state(id)?.job.saveConflict, undefined)
    assert.match(f.jobs.state(id)?.job.error ?? '', /字幕保存失败.*写入权限/)
    const file = subtitleOutputPath(f.source.locator, 'japanese')
    await fs.mkdir(file)
    await assert.rejects(f.jobs.action(id, 'retry-save'), /不是普通文件/)
    assert.equal(f.jobs.state(id)?.job.saveConflict, undefined)
    assert.equal((await fs.stat(file)).isDirectory(), true)
  } finally { await f.cleanup() }
})

test('a conflicting save survives restart and only replaces the confirmed revision without new inference', async t => {
  const f = await fixture()
  try {
    t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('link unavailable'), { code: 'ENOTSUP' }) })
    const file = subtitleOutputPath(f.source.locator, 'bilingual')
    await fs.writeFile(file, 'old')
    const id = await f.jobs.enqueue(f.source, 1, 15)
    const state = () => f.jobs.state(id)!.job
    await until(() => state().status === 'awaiting-save' && !f.leases())
    const conflict = state().saveConflict
    assert.ok(conflict)
    assert.deepEqual(conflict, await inspectSubtitleOutput(file))
    assert.equal(state().error, null)
    await f.restart()
    assert.deepEqual(state().saveConflict, conflict)
    assert.equal(await fs.readFile(file, 'utf8'), 'old')
    const command = { action: 'resolve-conflict', id, decision: 'overwrite', revision: conflict.revision }
    assert.deepEqual(subtitleTaskCommandSchema.parse(command), command)
    assert.equal(subtitleTaskCommandSchema.safeParse({ ...command, revision: undefined }).success, false)
    assert.equal(subtitleTaskCommandSchema.safeParse({ ...command, filename: file }).success, false)
    await fs.writeFile(file, 'edited after confirmation')
    await f.jobs.resolveConflict(id, 'overwrite', conflict.revision)
    assert.equal(await fs.readFile(file, 'utf8'), 'edited after confirmation')
    const latest = state().saveConflict
    assert.ok(latest && latest.revision !== conflict.revision)
    assert.match(state().error ?? '', /重新确认/)
    await assert.rejects(f.jobs.resolveConflict(id, 'overwrite', conflict.revision), /已变化/)
    await f.jobs.resolveConflict(id, 'overwrite', latest.revision)
    assert.equal(state().status, 'completed')
    assert.equal(state().saveConflict, undefined)
    assert.match(await fs.readFile(file, 'utf8'), /译文/)
    assert.deepEqual([f.recognizes(), f.translations()], [1, 1])
    await assert.rejects(f.jobs.resolveConflict(id, 'discard', latest.revision), /已变化/)
  } finally { await f.cleanup() }
})

test('legacy link failures detect existing subtitles and discard only deletes this task and its checkpoints', async () => {
  const f = await fixture()
  try {
    const file = subtitleOutputPath(f.source.locator, 'japanese')
    await fs.writeFile(file, 'keep this')
    const id = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save' && !f.leases())
    await f.restart(async () => {
      const manifest = path.join(f.root, 'tasks', 'tasks.json')
      const parsed = JSON.parse(await fs.readFile(manifest, 'utf8'))
      delete parsed.jobs[0].saveConflict
      parsed.jobs[0].error = 'ENOTSUP: operation not supported on socket, link'
      await fs.writeFile(manifest, JSON.stringify(parsed))
    })
    const conflict = f.jobs.state(id)?.job.saveConflict
    assert.ok(conflict)
    assert.equal(f.jobs.state(id)?.job.error, null)
    await f.jobs.resolveConflict(id, 'discard', conflict.revision)
    await f.restart()
    assert.equal(f.jobs.state(id), null)
    await assert.rejects(fs.stat(path.join(f.root, 'tasks', id)), { code: 'ENOENT' })
    assert.equal(await fs.readFile(file, 'utf8'), 'keep this')
  } finally { await f.cleanup() }
})

test('remote publication races require consent for the newly reported server revision', async () => {
  const target = { name: 'remote.ja.ai.ass', revision: 'b'.repeat(64) }
  const revisions: Array<string | undefined> = []
  const f = await fixture({
    inspect: async () => ({ files: revisions.length ? { japanese: target } : {}, anchorRevision: 'c'.repeat(64) }),
    readSaved: async () => [],
    publishRemote: async (_source, _output, _anchor, _body, revision) => {
      revisions.push(revision)
      if (!revision) throw Object.assign(new Error('同名字幕已存在'), { code: 'VERSION_CONFLICT' })
      return { name: target.name }
    }
  })
  try {
    const id = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save')
    assert.deepEqual(f.jobs.state(id)?.job.saveConflict, target)
    await f.jobs.resolveConflict(id, 'overwrite', target.revision)
    assert.deepEqual(revisions, [undefined, target.revision])
    assert.equal(f.jobs.state(id)?.job.status, 'completed')
    assert.equal(f.jobs.state(id)?.job.saveConflict, undefined)
  } finally { await f.cleanup() }
})

test('an edit during generation goes to awaiting-save; retry never overwrites the edit without new consent', async () => {
  const f = await fixture()
  try {
    const dest = subtitleOutputPath(f.source.locator, 'japanese')
    await fs.writeFile(dest, 'old subtitles')
    const revision = (await inspectSubtitleOutput(dest))?.revision
    assert.ok(revision)
    f.jobs.observe(true, null, 0)
    const id = await f.jobs.enqueue(f.source, 1, 15, 'japanese', { replaceRevision: revision })
    await fs.writeFile(dest, 'edited after submission')
    f.jobs.observe(false, null, 0)
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save')
    await assert.rejects(f.jobs.action(id, 'retry-save'), /原字幕已变化/)
    assert.equal(await fs.readFile(dest, 'utf8'), 'edited after submission')
    const copy = path.join(f.root, 'saved-as.ass')
    await f.jobs.action(id, 'retry-save', { filename: copy, replace: false })
    assert.match(await fs.readFile(copy, 'utf8'), /原文/)
    assert.equal(await fs.readFile(dest, 'utf8'), 'edited after submission')
  } finally { await f.cleanup() }
})

test('finished bilingual jobs publish beside media, deduplicate, survive restart and task removal keeps output', async () => {
  const f = await fixture()
  try {
    const id = await f.jobs.enqueue(f.source, 1, 60)
    await until(() => f.jobs.state(id)?.job.status === 'completed' && f.leases() === 0)
    const filename = subtitleOutputPath(f.source.locator, 'bilingual')
    assert.match(await fs.readFile(filename, 'utf8'), /译文\\N/)
    assert.equal(await f.jobs.enqueue(f.source, 1, 60), id)
    assert.equal(f.recognizes(), 2)
    await f.restart()
    assert.equal((await f.jobs.snapshot()).tasks[0].status, 'completed')
    await f.jobs.action(id, 'remove')
    assert.match(await fs.readFile(filename, 'utf8'), /原文/)
    await assert.rejects(fs.stat(path.join(f.root, 'tasks', id)), { code: 'ENOENT' })
  } finally { await f.cleanup() }
})

test('the player reuses the saved sidecar after clearing task history and restores the previous track when switched off', async () => {
  const f = await fixture()
  const source = { ...f.source, locator: await fs.realpath(f.source.locator) }
  let selected: number | null = 1
  let sessionId = 'reopened'
  let modelsInstalled = false
  let audio: number | null = null
  const tracks = [{ id: 1, type: 'sub' as const, 'external-filename': undefined as string | undefined }]
  const playback = (): PlaybackSnapshot => ({ sessionId, target: source.target, title: source.title, source: 'local',
    presentation: 'expanded', presentationRevision: 1, seekable: modelsInstalled, duration: modelsInstalled ? 30 : null,
    phase: 'paused', paused: true, seeking: false, position: 0, volume: 100, muted: false, speed: 1,
    subtitleDelay: null, subtitleSize: null, chapters: [], error: null, resumePosition: null, recordingProgress: false, progressError: null,
    info: { videoCodec: null, audioCodec: null, width: null, height: null, hardwareDecoder: null, audioOutput: null, droppedFrames: null },
    tracks: tracks.map(track => ({ ...track, selected: track.id === selected, title: null, language: null, codec: null, channelCountHint: null })) })
  const native = { selectedAudioStream: () => audio,
    read: () => ({ 'track-list': JSON.stringify(playback().tracks) }) } as NativePlayback
  const discovery = createSubtitleDiscovery({ filename: path.join(f.root, 'selection.json'), native, playback,
    source: () => source, validate: async () => {},
    add: (_id, file) => { tracks.push({ id: tracks.length + 1, type: 'sub', 'external-filename': file }) },
    select: (_id, track) => { selected = track } })
  let display: ReturnType<typeof createBackgroundSubtitleDisplay> | undefined
  try {
    const id = await f.jobs.enqueue(f.source, 1, 30)
    await until(() => f.jobs.state(id)?.job.status === 'completed')
    await f.jobs.bulkAction('clear-completed', [id])
    await f.restart()
    await fs.writeFile(subtitleOutputPath(source.locator, 'japanese'), 'Japanese sidecar')
    const bilingual = subtitleOutputPath(source.locator, 'bilingual')
    const original = await fs.readFile(bilingual, 'utf8')
    display = createBackgroundSubtitleDisplay({ jobs: f.jobs, savedFiles: discovery, root: f.root, native, playback,
      source: () => source, base: () => ({ installed: modelsInstalled, supported: modelsInstalled }) as AiSubtitleSnapshot,
      changed: () => {}, exportFile: async () => {} })
    await discovery.refresh()
    display.tick(playback())
    assert.deepEqual(display.snapshot()?.savedSubtitle, { output: 'bilingual', active: false })

    for (const installed of [false, true]) {
      modelsInstalled = installed
      audio = installed ? 1 : null
      await display.start(sessionId)
      const enabled: AiSubtitleSnapshot = display.snapshot()!
      assert.equal(enabled.enabled, true)
      assert.equal(enabled.taskId, undefined)
      assert.deepEqual(enabled.savedSubtitle, { output: 'bilingual', active: true })
      assert.equal(tracks.find(track => track.id === selected)?.['external-filename'], bilingual)
      assert.equal((await f.jobs.snapshot()).tasks.length, 0)
      assert.equal(f.recognizes(), 1)
      if (installed) {
        audio = null
        display.tick(playback())
        assert.equal(display.snapshot()?.enabled, false)
      } else assert.equal((await display.command(sessionId, { action: 'stop' })).enabled, false)
      assert.equal(selected, 1)
    }
    assert.equal(await fs.readFile(bilingual, 'utf8'), original)

    await fs.unlink(bilingual)
    sessionId = 'another-open'
    await discovery.refresh()
    display.tick(playback())
    assert.equal(display.snapshot()?.sessionId, sessionId)
    await display.start(sessionId)
    assert.deepEqual(display.snapshot()?.savedSubtitle, { output: 'japanese', active: true })
    display.selectionChanged()
    selected = 1
    assert.equal(display.snapshot()?.enabled, false)
    await display.command(sessionId, { action: 'stop' })
    assert.equal(selected, 1, 'stopping AI leaves a manual track choice in place')
  } finally { await display?.close(); await discovery.close(); await f.cleanup() }
})

test('a byte-identical existing sidecar stays user-owned and save retry reuses recognition', async () => {
  const f = await fixture()
  try {
    const filename = subtitleOutputPath(f.source.locator, 'bilingual')
    const existing = renderSubtitleAss([{ start: 0, end: 15, japanese: '原文', chinese: '译文' }], 'bilingual')
    await fs.writeFile(filename, existing)
    const id = await f.jobs.enqueue(f.source, 1, 15)
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save' && f.leases() === 0)
    assert.equal(await fs.readFile(filename, 'utf8'), existing)
    await assert.rejects(f.jobs.action(id, 'delete-output'), /没有已保存的字幕/)
    assert.equal(await fs.readFile(filename, 'utf8'), existing)
    await fs.unlink(filename)
    await f.jobs.action(id, 'retry-save')
    assert.equal(f.jobs.state(id)?.job.status, 'completed')
    assert.equal(f.recognizes(), 1)
    await fs.writeFile(filename, 'user edited')
    await assert.rejects(f.jobs.action(id, 'delete-output'), /外部修改/)
    assert.equal(await fs.readFile(filename, 'utf8'), 'user edited')
  } finally { await f.cleanup() }
})

test('deleting a file from the subtitle list preserves its AI task and allows resaving after restart', async () => {
  const f = await fixture()
  try {
    const filename = subtitleOutputPath(f.source.locator, 'japanese')
    const id = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(id)?.job.status === 'completed' && f.leases() === 0)
    const original = await fs.readFile(filename, 'utf8')
    await f.jobs.deleteFile(filename, () => fs.unlink(filename))
    await assert.rejects(fs.stat(filename), { code: 'ENOENT' })
    await f.restart()
    assert.equal(f.jobs.state(id)?.job.status, 'awaiting-save')
    assert.equal(f.jobs.state(id)?.job.outputName, null)
    await f.jobs.action(id, 'retry-save')
    assert.equal(f.recognizes(), 1)
    assert.equal(await fs.readFile(filename, 'utf8'), original)
  } finally { await f.cleanup() }
})

test('a failed first interval delivers the other cues and repairs only that gap after restart', async () => {
  const f = await fixture()
  try {
    f.waitRecognition(async (_signal, start) => { if (start === 0) throw new SubtitleAudioError('timeline') })
    const id = await f.jobs.enqueue(f.source, 1, 65)
    await until(() => f.jobs.state(id)?.job.status === 'partial' && !f.leases())
    const job = f.jobs.state(id)!.job
    assert.equal(job.translatedSeconds, 35)
    assert.equal(job.error, null)
    assert.match(job.audioWarning!, /1 段.*00:00:00–00:00:30/)
    const filename = subtitleOutputPath(f.source.locator, 'bilingual')
    const partial = await fs.readFile(filename, 'utf8')
    assert.equal(partial.match(/^Dialogue:/gm)?.length, 2)
    assert.match(partial, /0:00:30.00/)
    assert.equal(f.jobs.state(id)?.progress?.recognizedUntil, null)
    assert.equal(f.recognizes(), 4)
    await f.restart()
    assert.equal(f.jobs.state(id)?.job.audioWarning, job.audioWarning)
    const srt = path.join(f.root, 'partial.srt')
    await f.jobs.action(id, 'retry-save', { filename: srt, srt: true, replace: false })
    assert.equal((await fs.readFile(srt, 'utf8')).match(/-->/g)?.length, 2)
    f.waitRecognition(async () => {})
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    assert.equal(f.recognizes(), 5)
    assert.equal(f.translations(), 3)
    assert.equal(f.jobs.state(id)?.job.error, null)
    assert.equal(f.jobs.state(id)?.job.audioWarning, undefined)
    assert.equal(f.jobs.state(id)?.job.translatedSeconds, 65)
    await assert.rejects(f.jobs.action(id, 'mark-success'), /缺段/)
    assert.equal((await fs.readFile(filename, 'utf8')).match(/^Dialogue:/gm)?.length, 3)
  } finally { await f.cleanup() }
})

test('marking a saved partial result successful persists the gaps and leaves the file and checkpoints alone', async () => {
  const f = await fixture()
  try {
    f.waitRecognition(async (_signal, start) => { if (start === 0) throw new SubtitleAudioError('timeline') })
    const id = await f.jobs.enqueue(f.source, 1, 65)
    const command = { id, action: 'mark-success' }
    assert.deepEqual(subtitleTaskCommandSchema.parse(command), command)
    assert.equal(subtitleTaskCommandSchema.safeParse({ ...command, filename: 'other.ass' }).success, false)
    await until(() => f.jobs.state(id)?.job.status === 'partial' && !f.leases())
    await f.jobs.bulkAction('clear-completed', [id])
    await f.restart()
    const before = f.jobs.state(id)!.job
    assert.equal(before.status, 'partial')
    assert.ok(before.audioWarning)
    const filename = subtitleOutputPath(f.source.locator, 'bilingual')
    const original = await inspectSubtitleOutput(filename)
    await f.jobs.action(id, 'mark-success')
    assert.deepEqual(f.jobs.state(id)!.job, { ...before, status: 'completed' })
    await f.restart()
    assert.deepEqual(f.jobs.state(id)!.job, { ...before, status: 'completed' })
    assert.deepEqual(await inspectSubtitleOutput(filename), original)
    const srt = path.join(f.root, 'accepted.srt')
    await f.jobs.action(id, 'retry-save', { filename: srt, srt: true, replace: false })
    assert.equal((await fs.readFile(srt, 'utf8')).match(/-->/g)?.length, 2)
    assert.equal(f.recognizes(), 4)
    assert.equal(f.translations(), 2)
    f.waitRecognition(async () => {})
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    assert.equal(f.recognizes(), 5)
    assert.equal(f.jobs.state(id)!.job.audioWarning, undefined)
  } finally { await f.cleanup() }
})

test('partial generation and repair protect existing subtitles and later edits', async () => {
  const f = await fixture()
  try {
    const filename = subtitleOutputPath(f.source.locator, 'japanese')
    await fs.writeFile(filename, 'original')
    const revision = (await inspectSubtitleOutput(filename))!.revision!
    f.waitRecognition(async (_signal, start) => { if (start === 30) throw new SubtitleAudioError('limit') })
    const id = await f.jobs.enqueue(f.source, 1, 45, 'japanese', { replaceRevision: revision })
    await until(() => !!f.jobs.state(id)?.job.saveConflict && !f.leases())
    assert.match(f.jobs.state(id)!.job.audioWarning!, /00:00:30–00:00:45/)
    await assert.rejects(f.jobs.action(id, 'mark-success'), /缺段/)
    assert.equal(await fs.readFile(filename, 'utf8'), 'original')
    await f.jobs.resolveConflict(id, 'overwrite', revision)
    assert.equal(f.jobs.state(id)!.job.status, 'partial')
    await fs.writeFile(filename, 'edited')
    f.waitRecognition(async () => {})
    await f.jobs.action(id, 'resume')
    await until(() => !!f.jobs.state(id)?.job.saveConflict && !f.leases())
    assert.equal(f.recognizes(), 4)
    assert.equal(f.jobs.state(id)!.job.audioWarning, undefined)
    assert.equal(await fs.readFile(filename, 'utf8'), 'edited')
  } finally { await f.cleanup() }
})

test('repair never replaces an identical copy created outside the task', async () => {
  const f = await fixture()
  try {
    f.waitRecognition(async (_signal, start) => { if (start === 0) throw new SubtitleAudioError('timeline') })
    const id = await f.jobs.enqueue(f.source, 1, 45)
    await until(() => f.jobs.state(id)?.job.status === 'partial' && !f.leases())
    const filename = subtitleOutputPath(f.source.locator, 'bilingual')
    await fs.rename(filename, filename + '.original')
    await fs.copyFile(filename + '.original', filename)
    const copy = await inspectSubtitleOutput(filename)
    await f.restart()
    await assert.rejects(f.jobs.action(id, 'delete-output'), /外部修改/)
    f.waitRecognition(async () => {})
    await f.jobs.action(id, 'resume')
    await until(() => !!f.jobs.state(id)?.job.saveConflict && !f.leases())
    assert.equal(f.jobs.state(id)?.job.status, 'awaiting-save')
    assert.deepEqual(await inspectSubtitleOutput(filename), copy)
  } finally { await f.cleanup() }
})

test('no usable audio fails without a placeholder or a claim that subtitles were saved', async () => {
  const f = await fixture()
  try {
    f.waitRecognition(async () => { throw new SubtitleAudioError('timeline') })
    const id = await f.jobs.enqueue(f.source, 1, 45)
    await until(() => f.jobs.state(id)?.job.status === 'failed' && !f.leases())
    const job = f.jobs.state(id)!.job
    assert.match(job.error!, /全部 2 段.*00:00:00–00:00:30 音频提取失败.*时间戳.*0\/2 段/)
    assert.doesNotMatch(job.error!, /已生成字幕保留/)
    assert.equal(job.audioWarning, undefined)
    await assert.rejects(f.jobs.action(id, 'mark-success'), /缺段/)
    await assert.rejects(fs.stat(subtitleOutputPath(f.source.locator, 'bilingual')), { code: 'ENOENT' })
  } finally { await f.cleanup() }
})

test('translation outage saves Japanese, exports it after restart and resumes with no new recognition', async () => {
  const f = await fixture()
  try {
    f.failTranslation(true)
    const id = await f.jobs.enqueue(f.source, 1, 45)
    await until(() => f.jobs.state(id)?.job.status === 'partial' && !f.leases())
    assert.match(f.jobs.state(id)!.job.audioWarning!, /2 段缺少译文.*00:00:00–00:00:45/)
    const filename = subtitleOutputPath(f.source.locator, 'bilingual')
    assert.equal((await fs.readFile(filename, 'utf8')).match(/原文/g)?.length, 2)
    assert.equal(f.jobs.state(id)?.job.translatedSeconds, 0)
    await f.restart()
    const srt = path.join(f.root, 'partial.srt')
    await f.jobs.action(id, 'retry-save', { filename: srt, srt: true, replace: false })
    assert.equal((await fs.readFile(srt, 'utf8')).match(/原文/g)?.length, 2)
    f.failTranslation(false)
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    assert.equal(f.recognizes(), 2)
    assert.equal(f.jobs.state(id)?.job.translatedSeconds, 45)
    assert.equal((await fs.readFile(filename, 'utf8')).match(/译文/g)?.length, 2)
  } finally { await f.cleanup() }
})

test('mixed failures keep useful excerpts, distinguish estimated timing and repair only the affected chunks', async () => {
  const f = await fixture()
  try {
    f.waitRecognition(async (_signal, start, quality) => {
      if (start === 0) throw new SubtitleAudioError('extract')
      if (start === 30) throw new Error('sensitive model detail')
      if (start === 60) quality('partial')
      if (start === 90) quality('estimated')
    })
    f.failTranslation(true)
    const id = await f.jobs.enqueue(f.source, 1, 150)
    await until(() => f.jobs.state(id)?.job.status === 'partial' && !f.leases())
    const job = f.jobs.state(id)!.job
    assert.match(job.audioWarning!, /1 段音频未能提取.*1 段音频不完整.*1 段语音未能识别.*3 段缺少译文/)
    assert.doesNotMatch(job.audioWarning!, /sensitive/)
    assert.equal(job.estimatedSegments, 1)
    assert.equal(job.recognizedSeconds, 60)
    const filename = subtitleOutputPath(f.source.locator, 'bilingual')
    assert.equal((await fs.readFile(filename, 'utf8')).match(/原文/g)?.length, 3)
    await f.restart()
    assert.deepEqual(f.jobs.state(id)?.job, job)
    const srt = path.join(f.root, 'mixed.srt')
    await f.jobs.action(id, 'retry-save', { filename: srt, srt: true, replace: false })
    assert.equal((await fs.readFile(srt, 'utf8')).match(/原文/g)?.length, 3)
    const repaired: number[] = []
    f.waitRecognition(async (_signal, start) => { repaired.push(start) })
    f.failTranslation(false)
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    assert.deepEqual(repaired, [0, 30, 60])
    assert.equal(f.jobs.state(id)?.job.audioWarning, undefined)
    assert.equal(f.jobs.state(id)?.job.estimatedSegments, 1)
    assert.equal((await fs.readFile(filename, 'utf8')).match(/译文/g)?.length, 5)
  } finally { await f.cleanup() }
})

test('a lost checkpoint cannot silently widen a saved gap when exporting after restart', async () => {
  const f = await fixture()
  try {
    f.waitRecognition(async (_signal, start) => { if (!start) throw new SubtitleAudioError('incomplete') })
    const id = await f.jobs.enqueue(f.source, 1, 90)
    await until(() => f.jobs.state(id)?.job.status === 'partial' && !f.leases())
    const output = subtitleOutputPath(f.source.locator, 'bilingual')
    const saved = await fs.readFile(output, 'utf8')
    await f.restart(async () => {
      const chunks = path.join(f.root, 'tasks', id, 'chunks')
      const [key] = await fs.readdir(chunks)
      await fs.unlink(path.join(chunks, key, '1.json'))
    })
    const filename = path.join(f.root, 'lost.srt')
    await assert.rejects(f.jobs.action(id, 'retry-save', { filename, srt: true, replace: false }), /中间结果缺失/)
    await assert.rejects(fs.stat(filename), { code: 'ENOENT' })
    assert.equal(await fs.readFile(output, 'utf8'), saved)
    const repaired: number[] = []
    f.waitRecognition(async (_signal, start) => { repaired.push(start) })
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    assert.deepEqual(repaired, [0, 30])
    assert.equal((await fs.readFile(output, 'utf8')).match(/译文/g)?.length, 3)
  } finally { await f.cleanup() }
})

test('legacy missingAudio jobs remain exportable and repairable after migration', async () => {
  const f = await fixture()
  try {
    f.waitRecognition(async (_signal, start) => { if (!start) throw new SubtitleAudioError('incomplete') })
    const id = await f.jobs.enqueue(f.source, 1, 60)
    await until(() => f.jobs.state(id)?.job.status === 'partial' && !f.leases())
    await f.restart(async () => {
      const manifest = path.join(f.root, 'tasks', 'tasks.json')
      const data = JSON.parse(await fs.readFile(manifest, 'utf8'))
      data.jobs[0].missingAudio = [0]
      delete data.jobs[0].gaps
      await fs.writeFile(manifest, JSON.stringify(data))
    })
    assert.match(f.jobs.state(id)!.job.audioWarning!, /1 段.*00:00:00–00:00:30/)
    const filename = path.join(f.root, 'old.srt')
    await f.jobs.action(id, 'retry-save', { filename, srt: true, replace: false })
    assert.equal((await fs.readFile(filename, 'utf8')).match(/原文/g)?.length, 1)
    const calls = f.recognizes()
    f.waitRecognition(async () => {})
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'completed' && !f.leases())
    assert.equal(f.recognizes(), calls + 1)
  } finally { await f.cleanup() }
})

test('other playback pauses work, selected AI takes priority and application exit leaves resumable tasks', async () => {
  const f = await fixture()
  try {
    f.jobs.observe(true, null, 0)
    const id = await f.jobs.enqueue(f.source, 1, 60)
    await delay(30); assert.equal(f.recognizes(), 0)
    f.waitRecognition(signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })))
    f.jobs.observe(true, id, 35)
    await until(() => f.recognizes() === 1)
    await f.restart()
    assert.equal(f.leases(), 0)
    assert.equal(f.jobs.state(id)?.job.status, 'paused')
    f.waitRecognition(async () => {})
    await delay(30); assert.equal(f.recognizes(), 1)
    await f.jobs.action(id, 'resume')
    await until(() => f.jobs.state(id)?.job.status === 'completed')
  } finally { await f.cleanup() }
})

test('resource replacement prevents resuming stale tasks', async () => {
  const f = await fixture()
  try {
    f.jobs.observe(true, null, 0)
    const id = await f.jobs.enqueue(f.source, 1, 30)
    f.changeSource(); f.jobs.observe(false, null, 0)
    await until(() => f.jobs.state(id)?.job.status === 'failed')
    assert.equal(f.recognizes(), 0)
    assert.match(f.jobs.state(id)!.job.error!, /资源或资料库/)
  } finally { await f.cleanup() }
})

test('a new translation configuration reuses matching recognition while a new ASR configuration does not', async () => {
  const f = await fixture()
  try {
    const first = await f.jobs.enqueue(f.source, 1, 15)
    await until(() => f.jobs.state(first)?.job.status === 'completed' && f.leases() === 0)
    f.paths.translationVersion = 'tr2'
    const second = await f.jobs.enqueue(f.source, 1, 15)
    assert.notEqual(first, second)
    await until(() => f.jobs.state(second)?.job.status === 'awaiting-save' && f.leases() === 0)
    await f.jobs.action(second, 'retry-save', { filename: path.join(f.root, 'new-translation.ass'), replace: false })
    assert.equal(f.recognizes(), 1); assert.equal(f.translations(), 2)
    f.paths.asrVersion = 'asr2'
    const third = await f.jobs.enqueue(f.source, 1, 15)
    await until(() => f.jobs.state(third)?.job.status === 'awaiting-save' && f.leases() === 0)
    assert.equal(f.recognizes(), 2)
  } finally { await f.cleanup() }
})

test('recognition-only jobs finish without translation', async () => {
  const f = await fixture()
  try {
    const id = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(id)?.job.status === 'completed')
    assert.equal(f.translations(), 0)
    assert.match(await fs.readFile(subtitleOutputPath(f.source.locator, 'japanese'), 'utf8'), /原文/)
  } finally { await f.cleanup() }
})

test('exact-stem discovery isolates disc variants and atomic publication never truncates an existing file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-subtitle-files-'))
  try {
    for (const name of ['ABC-123.srt', 'ABC-123.zh-CN.ass', 'ABC-123.zh-ja.ai.ass', 'ABC-123-CD2.srt', 'ABC-1234.srt', 'ABC-123.preview.srt', 'ABC-123.mp4']) await fs.writeFile(path.join(root, name), name)
    assert.deepEqual((await discoverSubtitleFiles(path.join(root, 'ABC-123.mp4'))).map(file => path.basename(file)).sort(), ['ABC-123.srt', 'ABC-123.zh-CN.ass', 'ABC-123.zh-ja.ai.ass'].sort())
    const file = path.join(root, 'ABC-123.srt')
    await assert.rejects(publishSubtitleFile(file, 'replacement'), { code: 'EEXIST' })
    assert.equal(await fs.readFile(file, 'utf8'), 'ABC-123.srt')
    assert.ok(!(await fs.readdir(root)).some(file => file.endsWith('.tmp')))
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test('enabling AI after restart continues only the matching paused task and reuses its checkpoints', async t => {
  const f = await fixture()
  let display: ReturnType<typeof createBackgroundSubtitleDisplay> | undefined
  try {
    f.waitRecognition(async signal => {
      if (f.recognizes() === 2) await delay(10000, undefined, { signal })
    })
    const id = await f.jobs.enqueue(f.source, 1, 60)
    await until(() => f.recognizes() === 2)
    await f.jobs.action(id, 'pause')
    f.jobs.observe(true, null, 0)
    const other = await f.jobs.enqueue(f.source, 2, 60)
    await f.restart()
    const playback = { sessionId: 'one', seekable: true, duration: 60, position: 34, phase: 'playing',
      paused: false, tracks: [] } as unknown as PlaybackSnapshot
    const native = { selectedAudioStream: () => 1, generatedSubtitleSelected: () => true,
      updateGeneratedSubtitle: async () => {} } as unknown as NativePlayback
    display = createBackgroundSubtitleDisplay({ jobs: f.jobs, root: f.root, native, playback: () => playback,
      source: () => f.source, base: () => ({ installed: true }) as AiSubtitleSnapshot,
      changed: () => {}, exportFile: async () => {} })
    display.tick(playback)
    assert.equal(f.jobs.state(id)?.job.status, 'paused')
    const read = fs.readFile
    const interrupted = t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
      if (path.basename(String(args[0])) === '0.json') display!.selectionChanged()
      return read(...args)
    })
    await display.start('one')
    interrupted.mock.restore()
    assert.equal(display.snapshot()?.enabled, false)
    assert.equal(f.jobs.state(id)?.job.status, 'paused')
    await display.start('one')
    assert.equal(display.snapshot()?.taskId, id)
    assert.notEqual(display.snapshot()?.taskStatus, 'paused')
    await until(() => f.jobs.state(id)?.job.status === 'completed')
    assert.equal(f.jobs.state(id)?.job.error, null)
    assert.equal(f.jobs.state(other)?.job.status, 'paused')
    assert.equal((await f.jobs.snapshot()).tasks.length, 2)
    assert.equal(f.recognizes(), 3)
    assert.equal(f.translations(), 2)
  } finally { await display?.close(); await f.cleanup() }
})

test('closing the playback subscriber keeps generation running without late subtitle commands', async () => {
  const f = await fixture()
  let playback: PlaybackSnapshot | null = { sessionId: 'one', seekable: true, duration: 30, position: 0, phase: 'playing', paused: false, tracks: [] } as unknown as PlaybackSnapshot
  let updates = 0, selected = false
  const native = { selectedAudioStream: () => 1, generatedSubtitleSelected: () => selected,
    updateGeneratedSubtitle: async (_file: string, select: boolean) => { updates++; if (select) selected = true }, removeGeneratedSubtitle: async () => { selected = false } } as unknown as NativePlayback
  const display = createBackgroundSubtitleDisplay({ jobs: f.jobs, root: f.root, native, playback: () => playback,
    source: () => f.source, base: () => ({ installed: true, phase: 'idle', sessionId: null, enabled: false }) as AiSubtitleSnapshot,
    changed: () => {}, exportFile: async () => {} })
  try {
    f.waitRecognition(async signal => { await delay(30, undefined, { signal }) })
    await display.start('one')
    const id = display.snapshot()!.taskId!
    await until(() => f.recognizes() === 1)
    playback = null; await display.stop()
    const count = updates
    await until(() => f.jobs.state(id)?.job.status === 'completed')
    assert.equal(updates, count)
    assert.match(await fs.readFile(subtitleOutputPath(f.source.locator, 'bilingual'), 'utf8'), /译文/)
  } finally { await display.close(); await f.cleanup() }
})

test('a manual subtitle choice cancels a pending AI request before it creates or attaches a task', async () => {
  const f = await fixture()
  let resolve!: () => void
  const blocked = new Promise<void>(done => { resolve = done })
  let entered = false, updates = 0
  const jobs = { ...f.jobs, startForPlayback: async (...args: Parameters<typeof f.jobs.startForPlayback>) => {
    entered = true; await blocked; return f.jobs.startForPlayback(...args)
  } }
  const playback = { sessionId: 'one', seekable: true, duration: 30, position: 0, phase: 'playing', paused: false, tracks: [] } as unknown as PlaybackSnapshot
  const native = { selectedAudioStream: () => 1, updateGeneratedSubtitle: async () => { updates++ } } as unknown as NativePlayback
  const display = createBackgroundSubtitleDisplay({ jobs, root: f.root, native, playback: () => playback,
    source: () => f.source, base: () => ({ installed: true, phase: 'idle', sessionId: null, enabled: false }) as AiSubtitleSnapshot,
    changed: () => {}, exportFile: async () => {} })
  try {
    const starting = display.start('one')
    await until(() => entered)
    display.selectionChanged(); resolve(); await starting
    assert.equal(display.snapshot()?.enabled, false)
    assert.equal(updates, 0)
    assert.equal((await f.jobs.snapshot()).tasks.length, 0)
  } finally { resolve(); await display.close(); await f.cleanup() }
})

test('pausing the displayed task detaches it, restores the old track and allows explicit resume', async () => {
  const f = await fixture()
  const playback = { sessionId: 'one', seekable: true, duration: 30, position: 0, phase: 'playing', paused: false,
    tracks: [{ type: 'sub', id: 9, selected: true }] } as unknown as PlaybackSnapshot
  let selected = false, removed = 0, selections = 0
  let finishRemoval!: () => void
  const removalPending = new Promise<void>(resolve => { finishRemoval = resolve })
  const native = { selectedAudioStream: () => 1, generatedSubtitleSelected: () => selected,
    updateGeneratedSubtitle: async (_file: string, select: boolean) => { if (select) { selected = true; selections++ } },
    removeGeneratedSubtitle: async (_file: string, previous: number | null) => {
      assert.equal(previous, 9); selected = false; removed++
      if (removed === 2) await removalPending
    }
  } as unknown as NativePlayback
  const display = createBackgroundSubtitleDisplay({ jobs: f.jobs, root: f.root, native, playback: () => playback,
    source: () => f.source, base: () => ({ installed: true, phase: 'idle', sessionId: null, enabled: false }) as AiSubtitleSnapshot,
    changed: () => {}, exportFile: async () => {} })
  try {
    f.waitRecognition(signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })))
    await display.start('one')
    const id = display.snapshot()!.taskId!
    await until(() => f.recognizes() === 1 && selected)
    const other = await f.jobs.enqueue(f.source, 2, 30)
    await f.jobs.action(other, 'pause')
    assert.equal(display.snapshot()?.enabled, true)
    assert.equal(removed, 0)
    await f.jobs.action(id, 'pause')
    assert.equal(display.snapshot()?.enabled, false)
    assert.equal(display.snapshot()?.taskId, undefined)
    await until(() => removed === 1)
    display.tick(playback)
    assert.equal(f.jobs.state(id)?.job.status, 'paused')
    await display.start('one')
    await until(() => f.recognizes() === 2)
    assert.equal(display.snapshot()?.taskId, id)
    assert.equal(selections, 2)
    await f.jobs.bulkAction('pause', [id, other])
    await until(() => removed === 2)
    assert.equal(display.snapshot()?.enabled, false)
    await f.jobs.action(id, 'resume')
    assert.equal(f.jobs.state(id)?.job.status, 'queued', 'the hidden task must yield to playback during overlay cleanup')
    finishRemoval()
    display.tick(playback)
    assert.equal(display.snapshot()?.enabled, false)
    await display.start('one')
    await until(() => f.recognizes() === 3 && selected)
    await f.jobs.action(id, 'remove')
    await until(() => removed === 3)
    assert.equal(display.snapshot()?.enabled, false)
    assert.equal(display.snapshot()?.taskId, undefined)
    display.tick(playback)
    assert.equal(removed, 3)
  } finally { finishRemoval(); await display.close(); await f.cleanup() }
})

test('legacy STRM tasks use the current duration and pin the stream on resubmission', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-legacy-strm-'))
  const source: PlaybackSource = { title: 'STRM', mediaName: 'sample.strm', target: { libraryId: 1, videoId: 2, resourceId: 3 },
    mode: 'strm', locator: 'https://example.invalid/video', identityKey: 'test', revision: '1', resumeKey: 'stable' }
  const reads: number[] = []
  const tasks = createSubtitleTasks({ root, cacheRoot: path.join(root, 'cache'), resolve: async () => source,
    validate: async () => {}, acquireRuntime: async () => () => {},
    runtime: { installed: async () => true, paths: () => ({ asrVersion: 'asr', translationVersion: 'tr' }) as AiRuntimePaths },
    storage: { inspect: async () => ({ files: {}, anchorRevision: 'anchor' }), readSaved: async () => [],
      publishRemote: async () => assert.fail('must revalidate before writing') },
    inference: () => ({
      probe: async (_url, index) => ({ index, duration: 90, identity: 'audio', streamRevision: 'b'.repeat(64) }),
      recognize: async (_url, _index, start) => {
        reads.push(start)
        if (start === 60) throw new SubtitleStreamError('interrupted')
        return []
      },
      translate: async cues => cues, close: async () => {}, translateText: async () => ''
    })
  })
  t.after(async () => { await tasks.close(); await fs.rm(root, { recursive: true, force: true }) })
  tasks.observe(true, null, 0)
  const legacy = await tasks.enqueue(source, 1, 30, 'japanese')
  const resubmitted = await tasks.enqueue(source, 2, 30, 'japanese')
  await tasks.action(resubmitted, 'pause')
  const preview = await tasks.matchingJobs(source, 'a'.repeat(64))
  assert.equal(preview.find(job => job.id === resubmitted)?.status, 'paused')
  assert.equal(await tasks.enqueue(source, 2, 60, 'japanese', { anchorRevision: 'anchor', streamRevision: 'a'.repeat(64) }), resubmitted)
  tasks.observe(false, null, 0)
  await until(() => tasks.state(resubmitted)?.job.status === 'failed')
  assert.equal(tasks.state(legacy)?.job.duration, 90)
  assert.equal(tasks.state(resubmitted)?.job.duration, 60)
  assert.match(tasks.state(resubmitted)?.job.error ?? '', /内容已变化/)
  assert.deepEqual(reads, [0, 30, 60])
})

test('a resumed STRM job refuses new remote content under the same anchor and never publishes mixed cues', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-stream-revision-'))
  let version = 'old'
  const server = createServer((_, res) => {
    res.writeHead(206, { etag: '"' + version + '"', 'content-range': 'bytes 1-1/20000' }).end('x')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const source: PlaybackSource = { title: 'STRM', mediaName: 'sample.strm', target: { libraryId: 1, videoId: 2, resourceId: 3 },
    mode: 'strm', locator: 'http://127.0.0.1:' + address.port + '/entry?secret=test', identityKey: 'test', revision: '1', resumeKey: 'stable' }
  const publications: string[] = [], reads: number[] = []
  let interrupt = true
  const open = () => createSubtitleTasks({ root, cacheRoot: path.join(root, 'cache'), resolve: async () => source,
    validate: async () => {}, acquireRuntime: async () => () => {},
    runtime: { installed: async () => true, paths: () => ({ asrVersion: 'asr', translationVersion: 'tr' }) as AiRuntimePaths },
    storage: {
      inspect: async () => ({ files: {}, anchorRevision: 'same-anchor' }), readSaved: async () => [],
      publishRemote: async (_source, _output, _anchor, content) => {
        publications.push(content)
        return { name: 'sample.ja.ai.ass' }
      }
    },
    inference: () => ({
      probe: async (url, index, signal) => {
        const streamRevision = await readStreamRevision(url, signal)
        return { index, identity: 'same-track-' + streamRevision, streamRevision, duration: 60 }
      },
      recognize: async (_url, _index, start, end) => {
        if (start === 30 && interrupt) throw new SubtitleStreamError('interrupted')
        reads.push(start)
        return [{ start, end, japanese: version }]
      },
      translate: async cues => cues, close: async () => {}, translateText: async () => ''
    })
  })
  let tasks = open()
  t.after(async () => {
    await tasks.close()
    server.close(); server.closeAllConnections()
    await fs.rm(root, { recursive: true, force: true })
  })
  const id = await tasks.enqueue(source, 1, 60, 'japanese')
  await until(() => tasks.state(id)?.job.status === 'failed')
  assert.equal(tasks.state(id)?.job.recognizedSeconds, 30)
  await tasks.close()
  const manifest = await fs.readFile(path.join(root, 'tasks.json'), 'utf8')
  assert.doesNotMatch(manifest, /127\.0\.0\.1|secret|same-track|old/)
  assert.match(JSON.parse(manifest).jobs[0].streamRevision, /^[0-9a-f]{64}$/)
  tasks = open()
  version = 'new'
  interrupt = false
  await tasks.action(id, 'resume')
  await until(() => tasks.state(id)?.job.status === 'failed')
  assert.match(tasks.state(id)?.job.error ?? '', /内容已变化/)
  assert.deepEqual(reads, [0])
  assert.deepEqual(publications, [])
  version = 'old'
  await tasks.action(id, 'resume')
  await until(() => tasks.state(id)?.job.status === 'completed')
  assert.deepEqual(reads, [0, 30])
  assert.equal(publications.length, 1)
  assert.doesNotMatch(publications[0], /new/)
})

test('a lost remote acknowledgement retries the same result without replacing a new revision or running inference again', async () => {
  const name = 'ABC-123.ja.ai.ass'
  const sent: string[] = []
  const f = await fixture({
    inspect: async () => ({ anchorRevision: 'c'.repeat(64), files: sent.length ? { japanese: { name, revision: 'b'.repeat(64) } } : {} }),
    readSaved: async () => [],
    publishRemote: async (_source, _output, _anchor, body, revision) => {
      assert.equal(revision, undefined)
      sent.push(body)
      if (sent.length === 1) throw Object.assign(new Error('lost response'), { code: 'RECOVERY_REQUIRED' })
      return { name }
    }
  })
  try {
    const id = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save' && !f.leases())
    assert.match(f.jobs.state(id)?.job.error ?? '', /保存结果待核对/)
    await f.restart()
    await f.jobs.action(id, 'retry-save')
    assert.equal(f.jobs.state(id)?.job.status, 'completed')
    assert.equal(f.recognizes(), 1)
    assert.equal(sent.length, 2)
    assert.equal(sent[1], sent[0])
  } finally { await f.cleanup() }
})

test('remote write denial preserves generated cues for local Save As', async () => {
  const f = await fixture({
    inspect: async () => ({ anchorRevision: 'c'.repeat(64), files: {} }),
    readSaved: async () => [],
    publishRemote: async () => { throw new Error('共享只读') }
  })
  try {
    const id = await f.jobs.enqueue(f.source, 1, 15, 'japanese')
    await until(() => f.jobs.state(id)?.job.status === 'awaiting-save' && !f.leases())
    assert.match(f.jobs.state(id)?.job.error ?? '', /字幕已生成，未保存到影片目录/)
    const filename = path.join(f.root, 'saved.ass')
    await f.jobs.action(id, 'retry-save', { filename, replace: false })
    assert.match(await fs.readFile(filename, 'utf8'), /原文/)
    assert.equal(f.recognizes(), 1)
  } finally { await f.cleanup() }
})
