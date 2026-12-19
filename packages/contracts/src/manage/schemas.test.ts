import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MANAGE_OPERATIONS, type ManageOperationId } from './operations'
import { MANAGE_OPERATION_INPUTS } from './inputs'
import { parseManageInput, parseManageRequest } from './parse'

import { JSON_REQUEST_MAX_BYTES, PAGE_SIZE_MAX, UPLOAD_STREAM_MAX_BYTES } from '../protocol/limits'
import { jsonRequestByteLimit } from './primitives'

test('accepts structured Agent transfers and rejects desktop staging paths', () => {
  const candidate = {
    draftId: 'draft', target: { kind: 'video', id: 7 }, revision: 1,
    source: { requestedUrl: 'https://example.test', displayUrl: 'https://example.test' },
    payload: { kind: 'video', result: { code: 'ABC-007', title: 'new' },
      observedFields: ['title'], explicitlyEmptyFields: [], evidenceRefs: [] },
    resources: [], warnings: []
  }
  const selection = { kind: 'video', draftId: 'draft', expectedRevision: 1,
    fields: ['title'], mode: 'replace' }
  assert.equal(parseManageInput('agentMetadata.preview', { candidate, selection }).success, true)
  const transfer = { candidate, review: { kind: 'video', draftId: 'draft', revision: 1,
    token: 'token', selection }, uploads: [] }
  assert.equal(parseManageInput('agentMetadata.apply', {
    draftId: 'draft', reviewToken: 'token', transfer
  }).success, true)
  assert.equal(parseManageInput('agentMetadata.apply', {
    draftId: 'draft', reviewToken: 'token',
    transfer: { ...transfer, review: { ...transfer.review, impacts: [] } }
  }).success, false)
  assert.equal(parseManageInput('agentMetadata.preview', {
    candidate: { ...candidate, resources: [{ field: 'cover', position: 0,
      remoteUrl: null, stagedPath: 'C:\\private\\image.png', width: null, height: null,
      sizeBytes: 1, sha256: '0'.repeat(64) }] }, selection
  }).success, false)
  assert.equal(parseManageInput('agentMetadata.preview', {
    candidate: { ...candidate, payload: { ...candidate.payload, observedFields: ['unknown'] } }, selection
  }).success, false)
})

const operationId = '11111111-1111-4111-8111-111111111111'
const serverId = '22222222-2222-4222-8222-222222222222'
const catalogId = '33333333-3333-4333-8333-333333333333'
const version = { generation: 1, revision: 4 }

test('every manage operation has matching metadata and a strict input schema', () => {
  const operations = Object.keys(MANAGE_OPERATIONS) as ManageOperationId[]
  assert.equal(operations.length, Object.keys(MANAGE_OPERATION_INPUTS).length)
  for (const operation of operations) {
    assert.equal(MANAGE_OPERATION_INPUTS[operation].safeParse({ unexpected: true }).success, false, operation)
  }
})

test('playback quality writes accept only a scoped resource revision and bounded video dimensions', () => {
  const operation = 'videos.fillMissingResourceQuality'
  const input = { libraryId: 1, videoId: 2, resourceId: 3, locatorRevision: 'a'.repeat(64), width: 1920, height: 800 }
  assert.equal(parseManageInput(operation, input).success, true)
  for (const patch of [{ locatorRevision: '' }, { width: 0 }, { height: 65536 }, { width: 1.5 },
    { quality: '8K' }, { locator: 'https://example.test/video' }, { grouping_locked: 1 }]) {
    assert.equal(parseManageInput(operation, { ...input, ...patch }).success, false)
  }
})

test('organization reads accept the desktop picker and detail inputs', () => {
  assert.equal(parseManageInput('organizations.options', {}).success, true)
  assert.equal(parseManageInput('organizations.options', { search: 'Studio' }).success, true)
  assert.equal(parseManageInput('organizations.get', { organizationId: 1, role: 'maker' }).success, true)
  assert.equal(parseManageInput('organizations.mergeOptions', { search: 'Studio' }).success, true)
  assert.equal(parseManageInput('organizations.options', { role: 'maker' }).success, false)
})

test('actress conflict reads accept desktop queue anchors and group names', () => {
  assert.equal(parseManageInput('actressConflicts.queuePage', {
    limit: 50, offset: 0, anchorName: undefined
  }).success, true)
  assert.equal(parseManageInput('actressConflicts.queuePage', {
    limit: 50, offset: 0, anchorName: 'actor-name'
  }).success, true)
  assert.equal(parseManageInput('actressConflicts.get', { normalizedName: 'actor-name' }).success, true)
  assert.equal(parseManageInput('actressConflicts.get', { pendingId: 1 }).success, true)
  assert.equal(parseManageInput('actressConflicts.queuePage', { anchorName: '' }).success, false)
  assert.equal(parseManageInput('actressConflicts.get', { normalizedName: '', pendingId: 1 }).success, false)
})

test('actress detail pages accept the desktop filters and preserve page limits', () => {
  const video = parseManageInput('actresses.videoPage', {
    actressId: 1, limit: 60, offset: 0, withCover: false
  })
  assert.equal(video.success, true)
  const gallery = parseManageInput('actresses.galleryPage', {
    actressId: 1, limit: 60, offset: 0, localOnly: false, anchorId: 2
  })
  assert.equal(gallery.success, true)
  const defaultVideo = MANAGE_OPERATION_INPUTS['actresses.videoPage'].safeParse({ actressId: 1 })
  const defaultGallery = MANAGE_OPERATION_INPUTS['actresses.galleryPage'].safeParse({ actressId: 1 })
  assert.equal(defaultVideo.success, true)
  assert.equal(defaultGallery.success, true)
  if (defaultVideo.success) assert.equal(defaultVideo.data.limit, 60)
  if (defaultGallery.success) assert.equal(defaultGallery.data.limit, 60)
  assert.equal(parseManageInput('actresses.videoPage', {
    actressId: 1, limit: 240, withCover: true
  }).success, true)
  assert.equal(parseManageInput('actresses.galleryPage', {
    actressId: 1, limit: 100, localOnly: true
  }).success, true)
  assert.equal(parseManageInput('actresses.videoPage', {
    actressId: 1, limit: 241
  }).success, false)
  assert.equal(parseManageInput('actresses.galleryPage', {
    actressId: 1, limit: 101
  }).success, false)
  assert.equal(parseManageInput('actresses.galleryPage', {
    actressId: 1, localOnly: 'true'
  }).success, false)
})

test('video poster rejects desktop paths and unknown fields', () => {
  assert.equal(
    parseManageInput('videos.setPoster', {
      videoId: 1,
      image: { kind: 'upload', uploadId: operationId }
    }).success,
    true
  )
  assert.equal(
    parseManageInput('videos.setPoster', {
      videoId: 1,
      posterPath: 'C:\\covers\\a.jpg'
    }).success,
    false
  )
  assert.equal(
    parseManageInput('videos.setPoster', {
      videoId: 1,
      image: { kind: 'upload', uploadId: operationId },
      extra: true
    }).success,
    false
  )
})

test('manual file import rejects absolute host paths', () => {
  assert.equal(
    parseManageInput('files.importManual', {
      libraryId: 1,
      location: { rootId: 9, relativePath: 'new\\clip.mp4' },
      code: 'ABC-001',
      target: { kind: 'new' }
    }).success,
    true
  )
  assert.equal(
    parseManageInput('files.importManual', {
      libraryId: 1,
      path: 'D:\\media\\clip.mp4',
      code: 'ABC-001',
      target: { kind: 'new' }
    }).success,
    false
  )
})

test('manage writes require writer identity and reject browser cookies as a substitute', () => {
  const parsed = parseManageRequest('videos.edit', {
    operationId,
    serverId,
    catalogId,
    writerEpoch: 3,
    expectedVersions: { V: version },
    input: { videoId: 8, fields: { title: '标题' } }
  })
  assert.equal(parsed.success, true)
  const withoutWriter = parseManageRequest('videos.edit', {
    operationId,
    serverId,
    catalogId,
    expectedVersions: { V: version },
    input: { videoId: 8, fields: { title: '标题' } }
  })
  assert.equal(withoutWriter.success, false)
  const browserCookie = parseManageRequest('videos.edit', {
    cookie: 'browser-session',
    input: { videoId: 8, fields: { title: '标题' } }
  })
  assert.equal(browserCookie.success, false)
})

test('manage reads still require catalog identity and reject extra fields', () => {
  const ok = parseManageRequest('videos.list', {
    serverId,
    catalogId,
    input: { scope: { kind: 'library', libraryId: 1 }, query: { limit: 50 } }
  })
  assert.equal(ok.success, true)
  const extra = parseManageRequest('videos.list', {
    serverId,
    catalogId,
    writerToken: 'secret',
    input: { scope: { kind: 'library', libraryId: 1 } }
  })
  assert.equal(extra.success, false)
})

test('remote library filters validate the release, edition and playback feature independently', () => {
  const scope = { kind: 'library', libraryId: 1 }
  const accepts = (query: object) => parseManageInput('videos.list', { scope, query }).success
  assert.ok(accepts({ censorship: 'censored', edition: 'leaked', playback: 'flat' }))
  assert.ok(accepts({ censorship: 'unmarked' }))
  assert.ok(accepts({ playback: 'decensored' }))
  assert.ok(!accepts({ censorship: 'original' }))
  assert.ok(!accepts({ edition: 'unmarked' }))
})

test('pagination and upload limits reject oversized values instead of truncating', () => {
  assert.equal(
    parseManageInput('videos.list', {
      scope: { kind: 'library', libraryId: 1 },
      query: { limit: PAGE_SIZE_MAX + 1 }
    }).success,
    false
  )
  assert.equal(
    parseManageInput('videos.list', {
      scope: { kind: 'all', libraryIds: Array.from({ length: 201 }, (_, index) => index + 1) }
    }).success,
    false
  )
  assert.equal(UPLOAD_STREAM_MAX_BYTES, 32 * 1024 * 1024)
  assert.equal(
    jsonRequestByteLimit('{"title":"x"}', JSON_REQUEST_MAX_BYTES),
    true
  )
  assert.equal(jsonRequestByteLimit('x'.repeat(JSON_REQUEST_MAX_BYTES + 1), JSON_REQUEST_MAX_BYTES), false)
})

test('correct-import requires an explicit pending-scrape choice', () => {
  assert.equal(
    parseManageInput('videos.correctImport', { videoId: 1, code: 'ABC-001' }).success,
    false
  )
  assert.equal(
    parseManageInput('videos.correctImport', {
      videoId: 1,
      code: 'ABC-001',
      discardPendingScrape: true
    }).success,
    true
  )
})

test('C1-C7 contract expansions accept intended fields and reject unbounded dumps', () => {
  assert.equal(
    parseManageInput('pendingScan.queuePage', {
      libraryId: 3,
      anchor: { kind: 'group', id: 9 },
      limit: 50,
      offset: 0
    }).success,
    true
  )
  assert.equal(
    parseManageInput('pendingAudit.presence', {
      libraryId: 3,
      groupIds: [1, 2],
      scrapeIds: [8]
    }).success,
    true
  )
  assert.equal(
    parseManageInput('pendingAudit.presence', { libraryId: 3, groupIds: Array.from({ length: 101 }, (_, i) => i + 1) })
      .success,
    false
  )
  assert.equal(
    parseManageInput('scans.auditPage', {
      libraryId: 4,
      section: 'files',
      attention: true,
      limit: 20,
      offset: 5
    }).success,
    true
  )
  assert.equal(
    parseManageInput('scans.auditViewPage', {
      libraryId: 4,
      tab: 'failed',
      anchor: { kind: 'path', value: 'relative/ABC-001.mp4', rootId: 2 },
      limit: 20,
      offset: 0
    }).success,
    true
  )
  assert.equal(parseManageInput('videos.sources', { limit: 50, offset: 0 }).success, false)
  assert.equal(
    parseManageInput('videos.sources', {
      source: 'javlibrary',
      externalCode: 'ABC-001',
      limit: 50,
      offset: 0
    }).success,
    true
  )
  assert.equal(
    parseManageInput('files.renamePreview', {
      libraryId: 1,
      location: { rootId: 2, relativePath: 'clip.mp4' },
      newFileName: 'renamed.mp4'
    }).success,
    true
  )
  assert.equal(
    parseManageInput('files.rename', {
      libraryId: 1,
      location: { rootId: 2, relativePath: 'clip.mp4' },
      newFileName: 'renamed.mp4',
      planId: operationId,
      planDigest: 'a'.repeat(64)
    }).success,
    true
  )
  assert.equal(
    parseManageInput('playlists.applyImport', {
      name: 'list',
      videoIds: [11],
      libraryId: 1,
      videoLinks: [{ videoId: 11, label: 'source', url: 'https://example.test/abc-001' }]
    }).success,
    true
  )
  assert.equal(
    parseManageInput('targetLists.create', {
      kind: 'videos.ids',
      filterDigest: 'a'.repeat(64),
      ids: [1, 2]
    }).success,
    true
  )
  assert.equal(
    parseManageInput('targetLists.create', {
      kind: 'videos.filter',
      filterDigest: 'a'.repeat(64),
      videoFilter: { status: 0, missingFields: ['title'] }
    }).success,
    true
  )
  assert.equal(
    parseManageInput('pendingVideoScrapes.replace', {
      videoId: 8,
      selectedFields: ['title'],
      applicableFields: ['title'],
      updateMode: 'replace',
      sources: [
        {
          pluginName: 'Test',
          pluginSource: 'builtin',
          sourceName: 'Test',
          selectedFields: ['title'],
          candidates: [{ result: { code: 'ABC-001' } }]
        }
      ]
    }).success,
    true
  )
  assert.equal(
    parseManageInput('pendingVideoScrapes.existingIds', { scrapeIds: [1, 2] }).success,
    true
  )
  assert.equal(
    parseManageInput('pendingVideoScrapes.existingIds', { scrapeIds: [1], videoIds: [2] }).success,
    false
  )
})

test('scrape field queries validate entity fields and target counts are read-only', () => {
  assert.equal(MANAGE_OPERATIONS['targetLists.count'].auth, 'manageRead')
  assert.equal(MANAGE_OPERATIONS['scrape.fields'].auth, 'manageRead')
  assert.equal(parseManageInput('scrape.fields', {
    kind: 'actress', id: 1, fields: ['avatar']
  }).success, true)
  assert.equal(parseManageInput('scrape.fields', {
    kind: 'actress', id: 1, fields: ['title']
  }).success, false)
  assert.equal(parseManageInput('scrape.fields', {
    kind: 'video', id: 1, fields: ['source'], sourceName: 'Site'
  }).success, true)
  assert.equal(parseManageInput('targetLists.count', {
    kind: 'videos.ids', ids: Array.from({ length: 201 }, (_, i) => i + 1), filterDigest: 'a'.repeat(64)
  }).success, false)
})


test('resource import supports metadata-only registration and multiple resources from desktop', () => {
  const base = { libraryId: 1, code: 'TEST-001', target: { kind: 'new' } }
  assert.equal(parseManageInput('videos.importResource', base).success, true)
  const input = {
    ...base,
    resources: [{ url: 'https://example.test/video.mp4', kind: 'direct' }],
    links: [{ label: 'Details', url: 'https://example.test/details' }]
  }
  const parsed = parseManageInput('videos.importResource', input)
  assert.equal(parsed.success, true)
  if (parsed.success) assert.deepEqual(parsed.data, input)
  assert.equal(parseManageInput('videos.importResource', {
    ...input, resources: Array.from({ length: 21 }, () => input.resources[0])
  }).success, false)
  assert.equal(parseManageInput('videos.importResource', {
    ...input, resources: [{ url: 'https://example.test/video.mp4', sourcePath: '/private/video.mp4' }]
  }).success, false)
})
