import assert from 'node:assert/strict'
import { test } from 'node:test'
import { structuredError } from '@shared/protocol/errors'
import type { CatalogBackend } from '../application/catalogBackend'
import { createSubtitleStorage } from './aiSubtitles/subtitleStorage'
import type { PlaybackSource } from './playbackSource'
import { createSubtitleFileManagement } from './subtitleFileManagement'

test('native picker cancellation is a no-op; resource changes while picking reject association', async () => {
  const target = { libraryId: 1, videoId: 2, resourceId: 3 }
  const source = { target, mode: 'local', resumeKey: 'resource' } as PlaybackSource
  let deletions = 0
  let picked: string[] | null = null, invalid = false, associates = 0, changes = 0
  const files = { files: [], error: null }
  const management = createSubtitleFileManagement({
    resolve: async input => { assert.deepEqual(input, target); return source },
    files: async input => { assert.equal(input, source); return files },
    validate: async () => { if (invalid) throw new Error('resource changed') },
    choose: async () => picked,
    associate: async (input, paths) => { assert.equal(input, source); assert.deepEqual(paths, picked); associates++ },
    remove: async (input, revision) => { assert.equal(input, source); assert.equal(revision, 'a'.repeat(64)); deletions++ },
    changed: () => { changes++ }
  })
  assert.equal(await management.list(target), files)
  assert.equal(await management.add(target), null)
  assert.equal(associates, 0)
  picked = ['selected.srt']; invalid = true
  await assert.rejects(management.add(target), /resource changed/)
  assert.equal(associates, 0)
  invalid = false
  assert.equal(await management.add(target), files)
  assert.equal(associates, 1)
  assert.equal(changes, 1)
  assert.equal(await management.remove(target, 'a'.repeat(64)), files)
  assert.equal(deletions, 1)
})

test('remote video subtitle storage uses managed files on new packages and exposes generated files on older packages', async () => {
  const source = { target: { libraryId: 1, videoId: 2, resourceId: 3 }, revision: 'source-revision', mediaName: 'movie.mp4', mode: 'remote' } as PlaybackSource
  let available = false, operations = 0
  const subtitle = { name: 'movie.zh-ja.ai.ass', revision: 'generated' }
  const sidecar = { name: 'movie.en.srt', revision: 'managed', available: true }
  const storage = createSubtitleStorage({ mode: 'remote', supportsVideoSubtitleFiles: () => available, assets: {
    inspectSubtitles: async () => ({ anchorRevision: 'anchor', files: { bilingual: subtitle } }),
    readSubtitle: async () => ({ content: 'generated subtitle' }),
    listSubtitleFiles: async () => { operations++; return { anchorRevision: 'anchor', files: [sidecar] } },
    readSubtitleFile: async () => { operations++; return { body: Buffer.from('linked subtitle').toString('base64') } }
  } } as unknown as CatalogBackend)
  const signal = new AbortController().signal
  const older = await storage.listRemoteFiles(source)
  assert.equal(older.readOnly, true)
  assert.equal(older.files[0].deleteRevision, undefined)
  assert.equal((await storage.readSaved(source, signal))[0].output, 'bilingual')
  assert.equal(operations, 0)
  available = true
  const current = await storage.listRemoteFiles(source)
  assert.equal(current.readOnly, undefined)
  assert.equal(current.files[0].deleteRevision, 'managed')
  assert.equal((await storage.readSaved(source, signal))[0].content?.toString(), 'linked subtitle')
  assert.equal(operations, 3)
})

test('legacy packages without subtitle APIs expose an empty read-only list and an explicit compatibility error for generation', async () => {
  const source = { target: { libraryId: 1, videoId: 2, resourceId: 3 }, mode: 'strm' } as PlaybackSource
  const unavailable = async () => { throw structuredError('UNSUPPORTED_CAPABILITY', '旧业务包') }
  const storage = createSubtitleStorage({ mode: 'remote', assets: { listSubtitleFiles: unavailable, inspectSubtitles: unavailable } } as unknown as CatalogBackend)
  assert.deepEqual(await storage.listRemoteFiles(source), { serverSide: true, readOnly: true, error: null, files: [] })
  assert.deepEqual(await storage.readSaved(source, new AbortController().signal), [])
  await assert.rejects(storage.inspect(source), { code: 'UNSUPPORTED_CAPABILITY' })
})
