import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRemoteCatalogBackend } from './remoteCatalogBackend'
import { ManageHttpClient } from '@http/manageClient'

test('HTTP wire envelopes normalize to catalog values and local paths never cross the wire', async () => {
  const receipt = { operationId: 'operation', status: 'applied' }
  const versions = { V: { generation: 1, revision: 2 } }
  const metadata = { status: 'applied', target: { kind: 'video', id: 1 }, warnings: ['retained'], versions }
  const replies: Record<string, unknown> = {
    'handshake.get': {
      protocolVersion: 1, appVersion: '0.7.0', schemaVersion: 19,
      identity: { serverId: 'server', catalogId: 'catalog' }, writerEpoch: 1, ready: 'ready'
    },
    'catalog.storageInfo': { imagesDir: '/srv/javdex/images' },
    'videos.edit': { receipt, ok: false, versions },
    'videos.setPoster': { receipt, posterPath: null, versions },
    'directors.create': { receipt, id: 7 },
    'playlists.create': { receipt, playlistId: 9, versions: { P: versions.V } },
    'playlists.update': { receipt, playlistId: 9, versions: { P: versions.V } },
    'agentMetadata.apply': { receipt, data: metadata },
    'targetLists.create': { receipt, targetListId: 'targets', count: 3 }
  }
  const requests: string[] = []
  const server = createServer((req, res) => {
    const operation = (req.url ?? '').split('/').at(-1) ?? ''
    requests.push(operation)
    req.resume()
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(replies[operation] ?? {}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const backend = createRemoteCatalogBackend({
    baseUrl, appVersion: '0.7.0',
    credentials: {
      isAvailable: async () => true,
      readWriterSecret: async () => 'secret',
      writeWriterSecret: async () => {},
      deleteWriterSecret: async () => {}
    }
  })
  try {
    const raw = new ManageHttpClient({ baseUrl, appVersion: '0.7.0' })
    assert.deepEqual(await raw.post('videos.edit', {}), replies['videos.edit'])
    const context = { operationId: 'operation', expectedVersions: {} }
    assert.equal(await backend.videos.edit({ videoId: 1, fields: { title: 'title' } }, context), false)
    assert.equal(backend.session().remoteImagesDir, '/srv/javdex/images')
    assert.equal(await backend.videos.setPoster({ videoId: 1, image: { kind: 'clear' } }, context), true)
    assert.equal(await backend.classifications.createDirector({ mainName: 'Director' }, context), 7)
    assert.equal(await backend.playlists.create({ name: 'List' }, context), 9)
    assert.equal(await backend.playlists.update({ playlistId: 9, name: 'Renamed' }, context), true)
    assert.deepEqual(await backend.agentMetadata.apply({ draftId: 'draft', reviewToken: 'review' }, context), metadata)
    const before = requests.length
    await assert.rejects(async () => backend.videos.edit({ videoId: 1, fields: { coverSourcePath: '/private/image.jpg' } }, context), { code: 'INVALID_INPUT' })
    await assert.rejects(async () => backend.videos.setPoster({ videoId: 1, image: { kind: 'clear' }, posterPath: '/private/image.jpg' }, context), { code: 'INVALID_INPUT' })
    await assert.rejects(async () => backend.videos.importSamples({ videoId: 1, source: 'file', sourcePath: '/private/image.jpg' }, context), { code: 'INVALID_INPUT' })
    await assert.rejects(async () => backend.libraries.addRoot({ libraryId: 1, expectedRevision: 2, root: { path: '/private/media' } }, context), { code: 'INVALID_INPUT' })
    assert.equal(requests.length, before, 'invalid desktop inputs must fail before an HTTP request')
  } finally {
    await backend.dispose()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

test('preserves playlist query fields and maps library revisions without replacing explicit stale versions', async () => {
  const requests: Array<{ operation: string; body: { input: unknown; expectedVersions: unknown } }> = []
  const server = createServer(async (req, res) => {
    const operation = (req.url ?? '').split('/').at(-1) ?? ''
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ operation, body: JSON.parse(body) })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(operation === 'handshake.get' ? {
      protocolVersion: 1, appVersion: '0.7.1', schemaVersion: 19,
      identity: { serverId: 'server', catalogId: 'catalog' }, writerEpoch: 1, ready: 'ready'
    } : operation === 'actresses.listPage' ? {
      items: [], total: 0, limit: 200, offset: 0,
      statusCounts: { all: 0, success: 0, unscraped: 0, failed: 0 }
    } : operation === 'directors.page' || operation === 'series.page' ? {
      items: [], total: 0, limit: 60, offset: 0
    } : operation === 'libraries.browseMount' ? {
      mounts: [{ id: 'media', path: '/media' }],
      current: { mountSelectionId: 'media', relativePath: 'Films', path: '/media/Films',
        storage: { kind: 'local', revision: 'd'.repeat(64) } },
      directories: [], truncated: false
    } : operation === 'playlists.listPage' ? {
      items: [], total: 0, offset: 0, limit: 60, hasExactName: false
    } : operation.startsWith('playlists.') ? null : {}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const backend = createRemoteCatalogBackend({
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, appVersion: '0.7.1',
    credentials: { isAvailable: async () => true, readWriterSecret: async () => 'secret',
      writeWriterSecret: async () => {}, deleteWriterSecret: async () => {} }
  })
  try {
    const context = { operationId: '00000000-0000-4000-8000-000000000001', expectedVersions: {} }
    const actressQuery = { search: '', gender: 'female' as const, sortBy: 'video_count' as const,
      sortDir: 'desc' as const, limit: 200, offset: 0 }
    assert.equal((await backend.actresses.listPage(actressQuery)).total, 0)
    assert.deepEqual(requests.at(-1)?.body.input, actressQuery)
    const classificationQuery = { search: '', sortBy: 'video_count' as const,
      sortDir: 'desc' as const, limit: 60, offset: 0 }
    assert.equal((await backend.classifications.pageDirectors(classificationQuery)).total, 0)
    assert.deepEqual(requests.at(-1)?.body.input, classificationQuery)
    assert.equal((await backend.classifications.pageSeries(classificationQuery)).total, 0)
    assert.deepEqual(requests.at(-1)?.body.input, classificationQuery)
    for (const operation of ['get', 'metadata', 'getPage', 'videoPage'] as const) {
      const query = { playlistId: 9, sortBy: 'release_date' as const, sortDir: 'asc' as const }
      await backend.playlists[operation](query)
      assert.deepEqual(requests.at(-1)?.body.input, { ...query, ...(['getPage', 'videoPage'].includes(operation) ? { limit: 50, offset: 0 } : {}) })
    }
    await backend.playlists.listPage({ search: '', videoId: 3, locale: 'en', limit: 60, offset: 0 })
    assert.deepEqual(requests.at(-1)?.body.input, { search: '', videoId: 3, locale: 'en', limit: 60, offset: 0 })
    await backend.libraries.updateConfig({ libraryId: 1, expectedRevision: 3, patch: { autoImportLocalNfo: true } }, context)
    assert.deepEqual(requests.at(-1)?.body.input, { libraryId: 1, patch: { autoImportLocalNfo: true } })
    assert.deepEqual(requests.at(-1)?.body.expectedVersions, { C: { generation: 1, revision: 3 } })
    await backend.libraries.updateConfig({ libraryId: 1, expectedRevision: 3, patch: { autoImportLocalNfo: false } },
      { ...context, expectedVersions: { C: { generation: 1, revision: 2 } } })
    assert.deepEqual(requests.at(-1)?.body.expectedVersions, { C: { generation: 1, revision: 2 } })
    await backend.libraries.update({ libraryId: 1, expectedRevision: 4, patch: { name: 'Renamed' } }, context)
    assert.deepEqual(requests.at(-1)?.body.input, { libraryId: 1, name: 'Renamed' })
    assert.deepEqual(requests.at(-1)?.body.expectedVersions, { L: { generation: 1, revision: 4 } })
    const browsed = await backend.libraries.browseMount({ mountSelectionId: 'media', relativePath: 'Films', includeStorage: true })
    assert.equal(browsed.current?.path, '/media/Films')
    assert.equal(browsed.current?.storage?.kind, 'local')
    assert.deepEqual(requests.at(-1)?.body.input, { mountSelectionId: 'media', relativePath: 'Films', includeStorage: true })
    const root = { mountSelectionId: 'media', relativePath: 'Films', selectionRevision: browsed.current.storage.revision }
    const shared = { mountSelectionId: 'media', relativePath: 'NAS', selectionRevision: 'b'.repeat(64) }
    await backend.libraries.networkPreview({ action: 'create', ...shared })
    assert.deepEqual(requests.at(-1)?.body.input, { action: 'create', ...shared })
    const draft = { name: 'Mixed', remoteRoots: [root, { ...shared, networkConfirmation: 'c'.repeat(64) }] }
    await backend.libraries.create(draft, context)
    assert.deepEqual(requests.at(-1)?.body.input, draft)
    await backend.libraries.addRoot({ libraryId: 1, expectedRevision: 4, root } as Parameters<typeof backend.libraries.addRoot>[0], context)
    assert.deepEqual(requests.at(-1)?.body.input, { libraryId: 1, root })
    assert.deepEqual(requests.at(-1)?.body.expectedVersions, { L: { generation: 1, revision: 4 }, G: { generation: 1, revision: 1 } })
    await backend.libraries.removeRoot({
      libraryId: 1,
      rootId: 2,
      expectedRevision: 4,
      expectedImpactRevision: 'a'.repeat(64)
    }, context)
    assert.deepEqual(requests.at(-1)?.body.input, {
      libraryId: 1,
      rootId: 2,
      planId: context.operationId,
      planDigest: 'a'.repeat(64)
    })
    assert.deepEqual(requests.at(-1)?.body.expectedVersions, {
      L: { generation: 1, revision: 4 },
      G: { generation: 1, revision: 1 },
      R: { generation: 1, revision: 1 }
    })
    await backend.libraries.delete({
      libraryId: 1,
      expectedRevision: 4,
      expectedImpactRevision: 'b'.repeat(64)
    }, context)
    assert.deepEqual(requests.at(-1)?.body.input, {
      libraryId: 1,
      planId: context.operationId,
      planDigest: 'b'.repeat(64)
    })
    assert.deepEqual(requests.at(-1)?.body.expectedVersions, {
      L: { generation: 1, revision: 4 },
      G: { generation: 1, revision: 1 },
      R: { generation: 1, revision: 1 }
    })
  } finally {
    await backend.dispose()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})
