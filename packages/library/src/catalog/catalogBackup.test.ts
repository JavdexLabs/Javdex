import { screenshotOrigin } from '@shared/videoNotes'
import sharp from 'sharp'
import { recoverCatalogImages } from './catalogImageRecovery'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { completeCatalogUploadFromBuffer, createCatalogUpload, sha256Buffer } from './catalogUploads'
import { createCatalogNote } from './catalogVideoNotes'
import { closeDatabase, initDatabaseAtPath } from '@library/db/database'
import { videoNoteService as notes } from './videoNoteService'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, test } from 'node:test'
import { backupControl, backupFile, beginBackupDownload, writeBackupChunk, recoverBackupOperations, type BackupHost } from './catalogBackup'
import { openIsolatedCatalog } from '@library/catalog/catalogSnapshot'
import { applyBackupTransforms } from './catalogBackupTransforms'
import { ensureCatalogIdentity, readCatalogIdentity } from './catalogIdentity'
import { insertTestVideoWithFile } from '@library/db/testVideoFixtures'
import {
  readEditionRecognition, readOriginalRecognition, setRecognitionOverrides
} from '@library/db/editionRecognitionSettings'
import { sha256File, unpackBackupArchive, packBackupArchive } from './catalogBackupArchive'
import { BACKUP_CHUNK_BYTES, BACKUP_MAX_BYTES, type BackupJob } from '@shared/protocol/backup'
import { authenticateWriter, issueOneTimeToken, claimWriter } from './catalogWriter'
import { configureLibraryHost } from '@library/runtime/host'
import { encryptPlain, isEncryptedBlob, resetAssetKeyCacheForTests } from '@library/assetCrypto'
import { setPathAlias } from '@library/assetPathAliases'
import { digestToken } from './catalogSecrets'
import { spawnSync } from 'node:child_process'
import Database from 'better-sqlite3'
import { CURRENT_SCHEMA_VERSION } from '@library/db/migrations'
import { BUILTIN_PLAYLISTS_SQL, CATALOG_TASK_SCHEMA_SQL, CATALOG_IMAGE_UPLOAD_SCHEMA_SQL, NETWORK_ROOT_SCHEMA_SQL, PENDING_RESOURCE_IDENTITIES_SCHEMA_SQL } from '@library/db/schema'

const cleanups: Array<() => void> = []
afterEach(() => { for (const clean of cleanups.splice(0).reverse()) clean() })

test('abrupt process termination before and after publication recovers a complete catalog', async t => {
  for (const stage of ['protecting', 'images', 'beforeCommit', 'committed']) {
    await t.test(stage, () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-backup-crash-'))
      cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
      const child = spawnSync(process.execPath, [
        '--require', './scripts/register-test-paths.cjs', '--import', 'tsx',
        '--import', './scripts/register-library-test-host.ts',
        'packages/library/src/catalog/__fixtures__/backupCrash.ts', dir, stage
      ], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30000 })
      assert.equal(child.status, 23, child.stderr || child.error?.message)
      const root = path.join(dir, 'target')
      const db = openIsolatedCatalog(path.join(root, 'library.db'))
      try {
        const host: BackupHost = { mode: 'local', appVersion: 'test', userDataPath: root, imagesDir: path.join(root, 'images') }
        recoverBackupOperations(host, db)
        const { id } = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8')) as { id: string }
        const job = backupControl(host, db, { action: 'status', id }).jobs[0]
        assert.equal(job.phase, stage === 'committed' ? 'completed' : 'failed')
        assert.equal(readCatalogIdentity(db)?.frozen, false)
        const row = db.prepare('SELECT code, cover_path FROM videos').get() as { code: string; cover_path: string }
        assert.equal(row.code, stage === 'committed' ? 'source' : 'target')
        assert.equal(fs.readFileSync(path.join(host.imagesDir!, row.cover_path), 'utf8'), row.code)
        assert.equal(fs.readFileSync(path.join(dir, 'source/images/covers/original.png'), 'utf8'), 'source')
      } finally { db.close() }
    })
  }
})
function fixture(mode: 'local' | 'remote' = 'local') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-backup-'))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const db = openIsolatedCatalog(path.join(dir, 'library.db'))
  cleanups.push(() => db.close())
  ensureCatalogIdentity({ serverId: mode === 'remote' ? randomUUID() : null }, db)
  const imagesDir = path.join(dir, 'images'); fs.mkdirSync(path.join(imagesDir, 'covers'), { recursive: true })
  const host: BackupHost = { mode, appVersion: 'test', userDataPath: dir, imagesDir }
  const request = (input: Parameters<typeof backupControl>[2]) => backupControl(host, db, input).jobs[0]
  return { host, db, dir, request }
}
async function wait(f: ReturnType<typeof fixture>, id: string, phase: BackupJob['phase']): Promise<BackupJob> {
  const polls = process.env.JAVDEX_NOTE_BULK === '1' ? 30_000 : 500
  for (let n = 0; n < polls; n++) {
    const job = f.request({ action: 'status', id })
    if (job.phase === phase) return job
    if (job.phase === 'completed') throw new Error('Expected ' + phase + ' but the job completed')
    if (job.phase === 'failed' || job.phase === 'recoveryRequired') throw new Error(job.error)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`timeout waiting for ${phase}`)
}
async function exported(f: ReturnType<typeof fixture>) {
  const id = randomUUID(); f.request({ action: 'create', id })
  const job = await wait(f, id, 'completed')
  return { job, file: backupFile(f.host, id, 'local') }
}
async function received(target: ReturnType<typeof fixture>, file: string) {
  const id = randomUUID(); const bytes = fs.readFileSync(file)
  target.request({ action: 'receive', id, bytes: bytes.length, sha256: sha256File(file) })
  for (let offset = 0; offset < bytes.length; offset += BACKUP_CHUNK_BYTES) writeBackupChunk(target.host, id, 'local', offset, bytes.subarray(offset, offset + BACKUP_CHUNK_BYTES))
  target.request({ action: 'inspect', id })
  await wait(target, id, 'ready')
  return id
}

// Synthetic historical fixtures: remove structures introduced after the requested version.
async function historicalBackup(source: ReturnType<typeof fixture>, version: number, edit?: (db: Database.Database, manifest: Record<string, unknown>) => void) {
  const { file } = await exported(source)
  const dir = path.join(source.dir, randomUUID()); const members = await unpackBackupArchive(file, dir)
  const manifestFile = path.join(dir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  const databaseFile = path.join(dir, 'catalog/library.db'); const db = new Database(databaseFile)
  try {
    const removeTables = (schema: string): void => {
      const added = new Database(':memory:')
      try {
        added.exec(schema)
        for (const row of added.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>) db.exec(`DROP TABLE ${row.name}`)
      } finally { added.close() }
    }
    if (version < 27) db.exec(`DROP TRIGGER video_note_source_added;
      DROP TRIGGER video_note_source_changed;
      DROP TABLE video_note_sources;
      DROP TABLE video_note_detached_sources;
      DROP TABLE video_note_review_offsets;
      DROP TABLE video_note_screenshots;
      DROP TABLE video_note_storage_history;
      DROP TABLE clip_playlist_notes;
      DROP TABLE clip_playlists;
      DROP TRIGGER video_note_review_position;
      DROP TRIGGER video_note_detach_clip;
      DROP TRIGGER video_note_detach_film;
      DROP TABLE video_note_tag;
      DROP TABLE video_notes;`)
    if (version < 25) removeTables(NETWORK_ROOT_SCHEMA_SQL)
    if (version < 23) {
      db.exec(`
        DROP TRIGGER personal_single_library;
        DROP TRIGGER personal_forbid_code;
        DROP TRIGGER personal_no_transfer;
        DROP TRIGGER personal_cleanup_after_detach;
        DROP INDEX idx_playback_member;
        ALTER TABLE media_libraries DROP COLUMN production_type;
        ALTER TABLE videos DROP COLUMN original_censorship;
      `)
      for (const column of ['version_key', 'version_label', 'edition', 'projection', 'part_number', 'quality', 'grouping_locked', 'is_missing']) {
        db.exec(`ALTER TABLE video_resources DROP COLUMN ${column}`)
      }
      db.exec(PENDING_RESOURCE_IDENTITIES_SCHEMA_SQL)
    }
    if (version < 26) db.exec('ALTER TABLE video_external_stats DROP COLUMN source_url')
    if (version < 22) db.exec('ALTER TABLE media_library_configs DROP COLUMN use_filename_as_code')
    if (version < 27) {
      db.exec("DELETE FROM playlists WHERE system_kind IS NOT NULL; DROP INDEX idx_playlists_system_kind; ALTER TABLE playlists DROP COLUMN system_kind; ALTER TABLE playlists DROP COLUMN default_sort;")
      if (version >= 20) db.exec(BUILTIN_PLAYLISTS_SQL)
    }
    if (version < 20) db.exec('ALTER TABLE video_external_stats DROP COLUMN is_default')
    if (version < 19) removeTables(CATALOG_TASK_SCHEMA_SQL)
    if (version < 18) {
      removeTables(CATALOG_IMAGE_UPLOAD_SCHEMA_SQL)
      for (const table of ['actresses', 'organizations', 'directors', 'series', 'playlists']) {
        db.exec(`ALTER TABLE ${table} DROP COLUMN generation`)
        if (table !== 'actresses') db.exec(`ALTER TABLE ${table} DROP COLUMN revision`)
      }
    }
    manifest.counts.playlists = (db.prepare("SELECT COUNT(*) AS n FROM playlists").get() as { n: number }).n
    db.pragma(`user_version = ${version}`)
    manifest.schemaVersion = version; manifest.appVersion = '0.7.1'
    edit?.(db, manifest)
  } finally { db.close() }
  const databaseEntry = manifest.files.find((entry: { name: string }) => entry.name === 'catalog/library.db')
  databaseEntry.bytes = fs.statSync(databaseFile).size; databaseEntry.sha256 = sha256File(databaseFile)
  fs.writeFileSync(manifestFile, JSON.stringify(manifest))
  const output = path.join(source.dir, `${randomUUID()}.backup`)
  await packBackupArchive(members.files.map(name => ({ name, absPath: path.join(dir, name) })), output)
  return output
}

test('omitting a file preserves the chosen edition or promotes only an available first disc', () => {
  const { db } = fixture()
  for (const keepDefault of [false, true]) {
    const { videoId, fileId } = insertTestVideoWithFile(db, {
      code: 'OMIT-' + Number(keepDefault), filePath: '/old/' + keepDefault + '.mp4', libraryId: 1
    })
    if (keepDefault) db.prepare('UPDATE video_resources SET is_primary=0 WHERE id=?').run(fileId)
    const add = db.prepare(`INSERT INTO video_resources
      (library_id, video_id, kind, locator, resource_key, part_number, is_missing, is_primary)
      VALUES (1, ?, 'direct', @url, @url, @part, @missing, @primary)`)
    const link = (name: string, part: number, missing = 0, primary = 0) =>
      add.run(videoId, { url: `https://example.test/${videoId}/${name}`, part, missing, primary })
    link('cd2', 2)
    link('missing', 1, 1)
    const fallback = link('first', 1)
    const chosen = link('chosen', 1, 0, Number(keepDefault))
    applyBackupTransforms(db, [], {}, process.platform, [])
    assert.equal(db.prepare('SELECT id FROM video_resources WHERE video_id=? AND is_primary=1').pluck().get(videoId),
      (keepDefault ? chosen : fallback).lastInsertRowid)
  }
})

test('restores studio recognition overrides without copying orphan or malformed settings', async () => {
  const source = fixture()
  const target = fixture('remote')
  const rules = { enabled: false, unmatched: 'unmarked' as const, decensoredTags: [], leakedTags: ['LX'] }
  source.db.exec(`INSERT INTO media_libraries (id,name,position,production_type) VALUES (2,'Other',1,'studio'),(3,'Private',2,'personal');
    INSERT INTO media_library_configs (library_id) VALUES (2),(3)`)
  const settings = { editionRecognition: rules, uncensoredPrefixes: ['ABC'], originalRecognitionEnabled: false }
  setRecognitionOverrides(source.db, 1, settings)
  setRecognitionOverrides(source.db, 2, { uncensoredPrefixes: [] })
  setRecognitionOverrides(source.db, 3, settings)
  setRecognitionOverrides(source.db, 999, settings)
  source.db.prepare('INSERT INTO catalog_settings(key,value_json,updated_at) VALUES(?,?,?)')
    .run('library.editionRecognition.1.extra', '{}', new Date().toISOString())
  const { file } = await exported(source)
  const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [] }).preview!
  target.request({ action: 'restore', id, digest: preview.digest })
  await wait(target, id, 'completed')
  assert.deepEqual(readEditionRecognition(target.db, 1), rules)
  assert.deepEqual(readOriginalRecognition(target.db, 1), { enabled: false, prefixes: ['ABC'] })
  assert.deepEqual(readOriginalRecognition(target.db, 2), { enabled: true, prefixes: [] })
  assert.deepEqual(target.db.prepare('SELECT key FROM catalog_settings ORDER BY key').pluck().all(),
    ['library.editionRecognition.1', 'library.originalRecognitionEnabled.1', 'library.uncensoredPrefixes.1', 'library.uncensoredPrefixes.2'])
})

test('restores the personal cleanup opt-out without carrying over runtime or unrelated settings', async () => {
  const source = fixture()
  const target = fixture('remote')
  source.db.exec("UPDATE media_libraries SET production_type = 'personal' WHERE id = 1")
  const key = 'library.removeMissingPersonalResources.1'
  const put = source.db.prepare('INSERT INTO catalog_settings(key,value_json,updated_at) VALUES(?,?,?)')
  const discs = 'library.autoDetectPersonalDiscs.1'
  for (const name of [key, discs, discs + '.other', key + '0', key + '.other', 'desktop.personalCover.1', 'play-token:abc', 'other']) {
    put.run(name, 'false', new Date().toISOString())
  }
  const { file } = await exported(source)
  const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [] }).preview!
  target.request({ action: 'restore', id, digest: preview.digest })
  await wait(target, id, 'completed')
  assert.deepEqual(target.db.prepare('SELECT key,value_json FROM catalog_settings ORDER BY key').all(), [
    { key: discs, value_json: 'false' }, { key, value_json: 'false' }
  ])
})

test('older format-1 backups upgrade isolated copies through existing migrations and restore locally and remotely', async t => {
  for (const version of [17, 18, 21, 22, 23, 24, 25, 26, CURRENT_SCHEMA_VERSION]) for (const mode of ['local', 'remote'] as const) await t.test(`${version} -> ${CURRENT_SCHEMA_VERSION}, ${mode}`, async () => {
    const source = fixture(); const target = fixture(mode)
    target.host.appVersion = '0.8.0-beta.1'
    const video = insertTestVideoWithFile(source.db, { code: 'OLD-BACKUP', filePath: '/source/old.avi', libraryId: 1 })
    source.db.prepare('UPDATE videos SET cover_path = ? WHERE id = ?').run('covers/test.png', video.videoId)
    fs.writeFileSync(path.join(source.host.imagesDir!, 'covers/test.png'), 'image')
    source.db.prepare('INSERT INTO playlists (name) VALUES (?)').run('保留清单')
    source.db.prepare(`INSERT INTO video_external_stats(video_id,source,rating_average,source_url)
      VALUES (?, 'A', 4, 'https://rating.test/a'), (?, 'B', 3, NULL)`).run(video.videoId, video.videoId)
    source.db.prepare(`INSERT INTO video_sources(video_id,source,external_code,url)
      VALUES (?, 'B', 'OLD-BACKUP', 'https://rating.test/b')`).run(video.videoId)
    source.db.prepare('UPDATE media_library_configs SET use_filename_as_code = 1 WHERE library_id = 1').run()
    const file = await historicalBackup(source, version, (_db, manifest) => { manifest.optionalDescription = '未知可选字段不会影响格式 1 的读取' })
    const checksum = sha256File(file); const oldIdentity = readCatalogIdentity(target.db)!
    const id = await received(target, file); const job = target.request({ action: 'status', id })
    assert.equal(job.summary!.appVersion, '0.7.1')
    assert.equal(job.summary!.schemaVersion, version)
    assert.equal(job.upgrade?.toSchemaVersion, version < CURRENT_SCHEMA_VERSION ? CURRENT_SCHEMA_VERSION : undefined)
    assert.equal((target.db.prepare('SELECT count(*) AS n FROM videos').get() as { n: number }).n, 0)
    const preview = target.request({ action: 'preview', id, mappings: [], omitUnrooted: true }).preview!
    target.request({ action: 'restore', id, digest: preview.digest }); await wait(target, id, 'completed')
    assert.equal((target.db.prepare('SELECT code FROM videos').get() as { code: string }).code, 'OLD-BACKUP')
    assert.deepEqual(target.db.prepare('SELECT source,source_url FROM video_external_stats ORDER BY source').all(), [
      { source: 'A', source_url: version >= 26 ? 'https://rating.test/a' : null },
      { source: 'B', source_url: version >= 26 ? null : 'https://rating.test/b' }
    ])
    assert.equal((target.db.prepare('SELECT name FROM playlists WHERE system_kind IS NULL').get() as { name: string }).name, '保留清单')
    assert.deepEqual(target.db.prepare('SELECT use_filename_as_code FROM media_library_configs WHERE library_id = 1').get(), {
      use_filename_as_code: version < 22 ? 0 : 1
    })
    const cover = (target.db.prepare('SELECT cover_path FROM videos').get() as { cover_path: string }).cover_path
    assert.equal(fs.readFileSync(path.join(target.host.imagesDir!, cover), 'utf8'), 'image')
    assert.equal(readCatalogIdentity(target.db)!.serverId, oldIdentity.serverId)
    assert.equal(sha256File(file), checksum)
    assert.equal(source.db.pragma('user_version', { simple: true }), CURRENT_SCHEMA_VERSION)
  })
})

test('a same-version backup with incomplete notes reports a schema mismatch before reading its images', async () => {
  const source = fixture()
  const target = fixture('remote')
  target.host.appVersion = '0.10.2'
  const file = await historicalBackup(source, CURRENT_SCHEMA_VERSION, db => db.exec('DROP TABLE video_note_screenshots'))
  const checksum = sha256File(file)
  const identity = readCatalogIdentity(target.db)
  target.db.prepare('INSERT INTO playlists(name) VALUES (?)').run('保留清单')

  await assert.rejects(() => received(target, file), /备份数据库结构与当前版本不一致/)
  assert.equal(sha256File(file), checksum)
  assert.deepEqual(readCatalogIdentity(target.db), identity)
  assert.ok(target.db.prepare('SELECT 1 FROM playlists WHERE name=?').get('保留清单'))
})


test('incompatible or inconsistent old backups fail before changing the target', async t => {
  const cases: Array<{ name: string; edit: (db: Database.Database, manifest: Record<string, unknown>) => void; error: RegExp }> = [
    { name: 'newer app', edit: (_db, m) => { m.appVersion = '0.8.0' }, error: /更高版本/ },
    { name: 'newer schema', edit: (_db, m) => { m.schemaVersion = CURRENT_SCHEMA_VERSION + 1 }, error: /数据库版本高于/ },
    { name: 'unknown format', edit: (_db, m) => { m.formatVersion = 2 }, error: /formatVersion/ },
    { name: 'version mismatch', edit: db => { db.pragma('user_version = 17') }, error: /实际版本/ },
    { name: 'invalid summary', edit: (_db, m) => { (m.counts as { videos: number }).videos = 999 }, error: /摘要/ },
    { name: 'unsupported old schema', edit: (_db, m) => { m.schemaVersion = 16 }, error: /过旧/ },
    { name: 'migration failure', edit: db => { db.exec('CREATE TABLE catalog_tasks (wrong TEXT)') }, error: /column/ },
    { name: 'withdrawn schema', edit: db => { db.exec('DROP TABLE catalog_image_uploads') }, error: /unreleased/ }
  ]
  for (const item of cases) await t.test(item.name, async () => {
    const source = fixture(); const target = fixture(); target.host.appVersion = '0.8.0-beta.1'
    const file = await historicalBackup(source, 18, item.edit); const checksum = sha256File(file)
    const before = readCatalogIdentity(target.db)
    await assert.rejects(() => received(target, file), item.error)
    assert.deepEqual(readCatalogIdentity(target.db), before)
    assert.equal(sha256File(file), checksum)
    assert.equal((target.db.prepare('SELECT count(*) AS n FROM videos').get() as { n: number }).n, 0)
  })
})
test('backup does not freeze the source permanently; overwrite preserves target ownership and publishes images with the database', async () => {
  const source = fixture(); const target = fixture('remote')
  const video = insertTestVideoWithFile(source.db, { code: 'TEST-1', title: 'Source', filePath: path.join(source.dir, 'test.avi'), libraryId: 1 })
  source.db.prepare('UPDATE videos SET cover_path = ? WHERE id = ?').run('covers/原图.png', video.videoId)
  fs.writeFileSync(path.join(source.host.imagesDir!, 'covers/原图.png'), 'original-image')
  insertTestVideoWithFile(target.db, { code: 'OLD-1', title: 'Old target', filePath: path.join(target.dir, 'old.mp4'), libraryId: 1 })
  const token = issueOneTimeToken('initialBind', {}, target.db)
  const secret = 'a'.repeat(64)
  claimWriter({ kind: 'initialBind', oneTimeToken: token.oneTimeToken, candidate: { claimId: randomUUID(), secretDigest: digestToken(secret) } }, {}, target.db)
  const oldIdentity = readCatalogIdentity(target.db)!
  const { file } = await exported(source)
  assert.equal(readCatalogIdentity(source.db)?.frozen, false)
  const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [], omitUnrooted: true }).preview!
  target.request({ action: 'restore', id, digest: preview.digest })
  const result = await wait(target, id, 'completed')
  assert.notEqual(result.newCatalogId, oldIdentity.catalogId)
  assert.equal(target.request({ action: 'restore', id, digest: preview.digest }).phase, 'completed')
  assert.throws(() => target.request({ action: 'inspect', id }))
  assert.equal(readCatalogIdentity(target.db)?.frozen, false)
  const newIdentity = readCatalogIdentity(target.db)!
  authenticateWriter(secret, { serverId: oldIdentity.serverId!, catalogId: newIdentity.catalogId, writerEpoch: oldIdentity.writerEpoch }, target.db)
  const row = target.db.prepare('SELECT code, cover_path FROM videos').get() as { code: string; cover_path: string }
  assert.equal(row.code, 'TEST-1')
  assert.match(row.cover_path, /restore-/)
  assert.equal(fs.readFileSync(path.join(target.host.imagesDir!, row.cover_path), 'utf8'), 'original-image')
  assert.equal(fs.readFileSync(path.join(source.host.imagesDir!, 'covers/原图.png'), 'utf8'), 'original-image')
  assert.ok(fs.existsSync(backupFile(target.host, result.automaticBackupId!, 'local')))
  assert.equal((source.db.prepare('SELECT count(*) AS n FROM videos').get() as { n: number }).n, 1)
})
test('chunk retries are idempotent and reject inconsistent bytes, offsets and other owners', () => {
  const f = fixture(); const id = randomUUID()
  f.request({ action: 'receive', id, bytes: 8, sha256: 'a'.repeat(64) })
  assert.equal(writeBackupChunk(f.host, id, 'local', 0, Buffer.from('1234')), 4)
  assert.equal(writeBackupChunk(f.host, id, 'local', 0, Buffer.from('1234')), 4)
  assert.throws(() => writeBackupChunk(f.host, id, 'local', 0, Buffer.from('xxxx')))
  assert.throws(() => writeBackupChunk(f.host, id, 'local', 6, Buffer.from('12')))
  assert.throws(() => writeBackupChunk(f.host, id, 'stranger', 4, Buffer.from('5678')))
})
test('changed target invalidates preview before any restore write', async () => {
  const source = fixture(); const target = fixture()
  const { file } = await exported(source); const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [], omitUnrooted: true }).preview!
  target.db.prepare("UPDATE media_libraries SET name = 'changed' WHERE id = 1").run()
  assert.throws(() => target.request({ action: 'restore', id, digest: preview.digest }), /./)
  assert.equal(readCatalogIdentity(target.db)?.frozen, false)
})
test('restart completes a committed restore journal before releasing maintenance', () => {
  const f = fixture(); const id = randomUUID(); const nextId = randomUUID()
  const before = readCatalogIdentity(f.db)!
  f.request({ action: 'receive', id, bytes: 4, sha256: 'a'.repeat(64) })
  const journal = path.join(f.dir, 'backups', 'operations', id, 'job.json')
  fs.writeFileSync(journal, JSON.stringify({ ...JSON.parse(fs.readFileSync(journal, 'utf8')), phase: 'applying', newCatalogId: nextId }))
  f.db.prepare('UPDATE catalog_identity SET catalog_id = ?, frozen = 1').run(nextId)
  recoverBackupOperations(f.host, f.db)
  assert.equal(f.request({ action: 'status', id }).phase, 'completed')
  assert.equal(readCatalogIdentity(f.db)?.frozen, false)
  assert.notEqual(before.catalogId, nextId)
})


test('unrooted resources require explicit omission and disable automatic cleanup without deleting videos', async () => {
  const source = fixture(); const target = fixture()
  insertTestVideoWithFile(source.db, { code: 'NO-ROOT', filePath: path.join(source.dir, 'clip.avi'), libraryId: 1 })
  source.db.prepare('UPDATE media_library_configs SET remove_resource_less_memberships = 1').run()
  const { file } = await exported(source); const id = await received(target, file)
  assert.throws(() => target.request({ action: 'preview', id, mappings: [] }))
  const preview = target.request({ action: 'preview', id, mappings: [], omitUnrooted: true }).preview!
  assert.equal(preview.removedResources, 1)
  target.request({ action: 'restore', id, digest: preview.digest }); await wait(target, id, 'completed')
  assert.equal((target.db.prepare('SELECT count(*) AS n FROM videos').get() as { n: number }).n, 1)
  assert.equal((target.db.prepare('SELECT remove_resource_less_memberships AS n FROM media_library_configs').get() as { n: number }).n, 0)
})

test('server restore checks for network mounts at preview and again before writing a local marker', {
  skip: process.platform === 'win32'
}, async t => {
  const source = fixture()
  const target = fixture('remote')
  const root = fs.realpathSync(source.dir)
  source.db.prepare('INSERT INTO media_library_roots (id, library_id, path, normalized_path) VALUES (1,1,?,?)').run(root, root)
  const { file } = await exported(source)
  const id = await received(target, file)
  const dest = path.join(fs.realpathSync(target.dir), 'movies')
  fs.mkdirSync(dest)
  configureLibraryHost({ userDataPath: () => target.dir, mediaMounts: () => ({ movies: dest }) })
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'linux' })
  t.after(() => { Object.defineProperty(process, 'platform', platform) })
  let remote = true
  const read = fs.readFileSync
  t.mock.method(fs, 'readFileSync', (file: string, ...args: unknown[]) => {
    if (file !== '/proc/self/mountinfo') return Reflect.apply(read, fs, [file, ...args])
    return '1 0 8:1 / / rw - ext4 /dev/disk rw\n' + (remote ? `2 1 0:3 / ${dest} rw - fuse.sshfs qa@nas:/movies rw\n` : '')
  })
  const mappings = [{ sourceRootId: 1, target: { kind: 'mount' as const, mountSelectionId: 'movies', relativePath: '' } }]
  const previous = readCatalogIdentity(target.db)
  assert.throws(() => target.request({ action: 'preview', id, mappings }), { code: 'INVALID_INPUT', message: /网络存储/ })
  remote = false
  const preview = target.request({ action: 'preview', id, mappings }).preview!
  remote = true
  target.request({ action: 'restore', id, digest: preview.digest })
  await wait(target, id, 'failed')
  assert.equal(readCatalogIdentity(target.db)?.catalogId, previous?.catalogId)
  assert.equal(readCatalogIdentity(target.db)?.frozen, false)
  assert.deepEqual(fs.readdirSync(dest), [])
})

test('personal restore rechecks the mapped file after preview before replacing the catalog', async () => {
  const source = fixture()
  const target = fixture()
  const root = fs.realpathSync(source.dir)
  const filePath = path.join(root, 'camera.mp4')
  fs.writeFileSync(filePath, 'media')
  const first = insertTestVideoWithFile(source.db, { code: '', filePath, libraryId: 1 })
  source.db.prepare("UPDATE media_libraries SET production_type='personal' WHERE id=1").run()
  source.db.prepare('INSERT INTO media_library_roots (id, library_id, path, normalized_path) VALUES (1,1,?,?)').run(root, root)
  source.db.prepare('UPDATE video_resources SET root_id=1 WHERE video_id=?').run(first.videoId)
  const knownMissing = insertTestVideoWithFile(source.db, { code: '', filePath: path.join(root, 'previously-missing.mp4'), rootId: 1 })
  source.db.prepare('UPDATE video_resources SET is_missing=1 WHERE id=?').run(knownMissing.fileId)
  openNotes(source).create({ videoId: knownMissing.videoId, title: '保留此片' })
  closeDatabase()
  const { file } = await exported(source)
  const id = await received(target, file)
  const mappings = [{ sourceRootId: 1, target: { kind: 'local' as const, path: root } }]
  const previous = readCatalogIdentity(target.db)
  for (const path of [filePath, filePath + '.missing']) {
    assert.throws(() => target.request({
      action: 'preview', id, mappings: [{ sourceRootId: 1, target: { kind: 'local', path } }]
    }), { code: 'INVALID_INPUT', message: /本机目录/ })
  }
  const preview = target.request({ action: 'preview', id, mappings }).preview!
  assert.equal(preview.missingResources, 1)
  fs.unlinkSync(filePath)
  target.request({ action: 'restore', id, digest: preview.digest })
  const result = await wait(target, id, 'failed')
  assert.match(result.error ?? '', /个人拍摄影片/)
  assert.equal(readCatalogIdentity(target.db)?.catalogId, previous?.catalogId)
  assert.equal(readCatalogIdentity(target.db)?.frozen, false)
  assert.equal(target.db.prepare('SELECT id FROM videos').get(), undefined)
})

test('mapping handles Chinese/space Windows paths, missing resources, and duplicate target directories', {
  skip: process.platform !== 'win32' ? 'requires Windows source path semantics' : false
}, async () => {
  const source = fixture(); const target = fixture()
  const first = insertTestVideoWithFile(source.db, { code: 'MAP-1', filePath: 'C:\\来源 目录\\电影.avi', libraryId: 1 })
  source.db.prepare("INSERT INTO media_library_roots (id, library_id, path, normalized_path) VALUES (1,1,?,?)").run('C:\\来源 目录', 'source-one')
  source.db.prepare('UPDATE video_resources SET root_id=1 WHERE video_id=?').run(first.videoId)
  source.db.prepare("INSERT INTO media_library_roots (id, library_id, path, normalized_path) VALUES (2,1,?,?)").run('D:\\第二目录', 'source-two')
  // The fixture runs on Windows. This is also exercised with win32 sourcePlatform in Linux Docker smoke.
  const { file } = await exported(source); const id = await received(target, file)
  const dir = path.join(target.dir, '资源 子目录'); fs.mkdirSync(dir)
  const mapping = { sourceRootId: 1, target: { kind: 'local' as const, path: dir } }
  assert.throws(() => target.request({ action: 'preview', id, mappings: [mapping] }))
  assert.throws(() => target.request({ action: 'preview', id, mappings: [mapping, { ...mapping, sourceRootId: 2 }] }))
  const preview = target.request({ action: 'preview', id, mappings: [mapping, { sourceRootId: 2, target: { kind: 'omit' } }] }).preview!
  assert.equal(preview.missingResources, 1)
  assert.equal(preview.removedResources, 0)
  target.request({ action: 'restore', id, digest: preview.digest }); await wait(target, id, 'completed')
  // Mapping canonicalizes the existing directory, including Windows 8.3 aliases.
  // The missing resource itself cannot be passed to realpath.
  assert.equal((target.db.prepare('SELECT locator FROM video_resources').get() as { locator: string }).locator, path.join(fs.realpathSync.native(dir), '电影.avi'))
})

test('encrypted official images and classification covers export in plaintext without changing source files', async () => {
  const source = fixture(); const target = fixture()
  configureLibraryHost({ userDataPath: () => source.dir, assets: { assetEncryption: () => true, mediaAssetsPath: () => source.host.imagesDir! } })
  resetAssetKeyCacheForTests()
  const rel = 'covers/encrypted.avpk'; const plain = Buffer.from('portable original image')
  const encrypted = encryptPlain(plain, '.png')
  fs.writeFileSync(path.join(source.host.imagesDir!, rel), encrypted)
  setPathAlias(rel, 'covers/解密图片.png')
  source.db.prepare('INSERT INTO directors (main_name, image_path) VALUES (?,?)').run('导演', rel)
  const { file } = await exported(source)
  assert.ok(isEncryptedBlob(fs.readFileSync(path.join(source.host.imagesDir!, rel))))
  resetAssetKeyCacheForTests()
  const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [] }).preview!
  target.request({ action: 'restore', id, digest: preview.digest }); await wait(target, id, 'completed')
  const restored = (target.db.prepare('SELECT image_path FROM directors').get() as { image_path: string }).image_path
  assert.deepEqual(fs.readFileSync(path.join(target.host.imagesDir!, restored)), plain)
})

test('tampered manifest is rejected and target remains writable', async () => {
  const source = fixture(); const target = fixture()
  const { file } = await exported(source)
  const unpack = path.join(source.dir, 'tamper'); const members = await unpackBackupArchive(file, unpack)
  const manifestPath = path.join(unpack, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); manifest.counts.videos = 999
  fs.writeFileSync(manifestPath, JSON.stringify(manifest))
  const tampered = path.join(source.dir, 'tampered.backup')
  await packBackupArchive(members.files.map(name => ({ name, absPath: path.join(unpack, name) })), tampered)
  await assert.rejects(() => received(target, tampered), /摘要/)
  assert.equal(readCatalogIdentity(target.db)?.frozen, false)
})

test('failed image preparation keeps complete old database and verified automatic backup', async () => {
  const source = fixture(); const target = fixture()
  const video = insertTestVideoWithFile(source.db, { code: 'NEW', filePath: '/new.avi', libraryId: 1 })
  source.db.prepare("UPDATE videos SET cover_path='covers/new.png' WHERE id=?").run(video.videoId)
  fs.writeFileSync(path.join(source.host.imagesDir!, 'covers/new.png'), 'image')
  insertTestVideoWithFile(target.db, { code: 'OLD', filePath: '/old.avi', libraryId: 1 })
  const { file } = await exported(source); const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [], omitUnrooted: true }).preview!
  const badDir = path.join(target.dir, 'not-a-directory'); fs.writeFileSync(badDir, '')
  target.host.imagesDir = badDir
  target.request({ action: 'restore', id, digest: preview.digest })
  await assert.rejects(() => wait(target, id, 'completed'))
  assert.equal((target.db.prepare('SELECT code FROM videos').get() as { code: string }).code, 'OLD')
  assert.equal(readCatalogIdentity(target.db)?.frozen, false)
  assert.ok(fs.existsSync(backupFile(target.host, target.request({ action: 'status', id }).automaticBackupId!, 'local')))
})

test('isolated local exporter releases SQLite write lock and leaves source unfrozen', async () => {
  const f = fixture(); f.host.isolatedSource = true
  const { file } = await exported(f)
  assert.ok(fs.existsSync(file))
  assert.equal(readCatalogIdentity(f.db)?.frozen, false)
  f.db.exec('BEGIN IMMEDIATE; ROLLBACK;')
})


test('disk space preflight and cancellation leave the source writable without publishing a backup', async () => {
  const f = fixture()
  const statfs = fs.statfsSync
  fs.statfsSync = (() => ({ ...statfs(f.dir), bavail: 0, bsize: 4096 })) as unknown as typeof fs.statfsSync
  try {
    assert.throws(() => f.request({ action: 'create', id: randomUUID() }), error => (error as { code?: string }).code === 'LIMIT_EXCEEDED')
    assert.equal(readCatalogIdentity(f.db)?.frozen, false)
  } finally { fs.statfsSync = statfs }
  const id = randomUUID()
  f.request({ action: 'create', id }); f.request({ action: 'cancel', id })
  await wait(f, id, 'cancelled')
  assert.equal(readCatalogIdentity(f.db)?.frozen, false)
  assert.throws(() => backupFile(f.host, id, 'local'))
  f.db.exec('BEGIN IMMEDIATE; ROLLBACK;')
})


test('automatic backup failure stops overwrite and leaves no running protection task', async () => {
  const source = fixture(); const target = fixture()
  const video = insertTestVideoWithFile(target.db, { code: 'OLD', filePath: '/old.avi', libraryId: 1 })
  target.db.prepare("UPDATE videos SET cover_path='covers/missing.png' WHERE id=?").run(video.videoId)
  const { file } = await exported(source); const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [] }).preview!
  target.request({ action: 'restore', id, digest: preview.digest })
  await assert.rejects(() => wait(target, id, 'completed'), /缺少.*图片/)
  const job = target.request({ action: 'status', id })
  assert.equal(target.request({ action: 'status', id: job.automaticBackupId! }).phase, 'failed')
  assert.equal((target.db.prepare('SELECT code FROM videos').get() as { code: string }).code, 'OLD')
  assert.equal(readCatalogIdentity(target.db)?.frozen, false)
})

test('record deletion is persistent, owner-scoped and keeps backup files and restore receipts', async () => {
  const source = fixture(); const target = fixture('remote')
  const { job, file } = await exported(source); const checksum = sha256File(file)
  assert.throws(() => backupControl(source.host, source.db, { action: 'removeRecord', id: job.id }, 'another-writer'))
  source.request({ action: 'removeRecord', id: job.id })
  assert.deepEqual(backupControl(source.host, source.db, { action: 'list' }).jobs, [])
  source.request({ action: 'removeRecord', id: job.id })
  recoverBackupOperations(source.host, source.db)
  assert.deepEqual(backupControl(source.host, source.db, { action: 'list' }).jobs, [])
  assert.equal(sha256File(backupFile(source.host, job.id, 'local')), checksum)
  const id = await received(target, file)
  assert.throws(() => target.request({ action: 'removeRecord', id }), { message: /任务结束/ })
  const preview = target.request({ action: 'preview', id, mappings: [] }).preview!
  target.request({ action: 'restore', id, digest: preview.digest }); const completed = await wait(target, id, 'completed')
  target.request({ action: 'removeRecord', id })
  assert.equal(target.request({ action: 'restore', id, digest: preview.digest }).phase, 'completed')
  assert.ok(fs.existsSync(backupFile(target.host, completed.automaticBackupId!, 'local')))
  assert.equal(backupControl(target.host, target.db, { action: 'list' }).jobs.some(job => job.id === id), false)
})

test('unfinished records cannot be removed, while cancelled records can', () => {
  const f = fixture(); const id = randomUUID()
  f.request({ action: 'receive', id, bytes: 8, sha256: 'a'.repeat(64) })
  assert.throws(() => f.request({ action: 'removeRecord', id }), { message: /任务结束/ })
  f.request({ action: 'cancel', id }); f.request({ action: 'removeRecord', id })
  assert.deepEqual(backupControl(f.host, f.db, { action: 'list' }).jobs, [])
})

test('missing images need explicit confirmation, survive archive inspection as warnings, and never change the source', async () => {
  const f = fixture(); const target = fixture()
  const video = insertTestVideoWithFile(f.db, { code: 'MISSING', filePath: '/test.avi', libraryId: 1 })
  f.db.prepare("UPDATE videos SET cover_path='covers/缺失.png' WHERE id=?").run(video.videoId)
  f.db.prepare("INSERT INTO video_assets (video_id,type,local_path,remote_url) VALUES (?, 'sample', 'samples/missing.jpg', 'https://example.com/sample.jpg')").run(video.videoId)
  const id = randomUUID(); f.request({ action: 'create', id })
  const pending = await wait(f, id, 'awaitingImages')
  assert.deepEqual(pending.missingImages?.paths, ['covers/缺失.png', 'samples/missing.jpg'])
  assert.equal(readCatalogIdentity(f.db)?.frozen, false)
  assert.throws(() => backupFile(f.host, id, 'local'))
  assert.throws(() => f.request({ action: 'confirmMissingImages', id, digest: '0'.repeat(64) }))
  f.request({ action: 'confirmMissingImages', id, digest: pending.missingImages!.digest })
  const completed = await wait(f, id, 'completed')
  assert.deepEqual(completed.summary?.missingImages, pending.missingImages!.paths)
  assert.equal((f.db.prepare('SELECT cover_path FROM videos').get() as { cover_path: string }).cover_path, 'covers/缺失.png')
  const restoreId = await received(target, backupFile(f.host, id, 'local'))
  assert.deepEqual(target.request({ action: 'status', id: restoreId }).summary?.missingImages, pending.missingImages!.paths)
  const preview = target.request({ action: 'preview', id: restoreId, mappings: [], omitUnrooted: true }).preview!
  target.request({ action: 'restore', id: restoreId, digest: preview.digest })
  await wait(target, restoreId, 'completed')
  assert.equal((target.db.prepare('SELECT cover_path FROM videos').get() as { cover_path: null }).cover_path, null)
  assert.deepEqual(target.db.prepare('SELECT local_path,remote_url FROM video_assets').get(), { local_path: null, remote_url: 'https://example.com/sample.jpg' })
})

test('newly missing images require renewed confirmation; cancelling preflight releases the catalog', async () => {
  const f = fixture()
  const video = insertTestVideoWithFile(f.db, { code: 'CHANGE', filePath: '/test.avi', libraryId: 1 })
  f.db.prepare("UPDATE videos SET cover_path='covers/missing.png' WHERE id=?").run(video.videoId)
  const id = randomUUID(); f.request({ action: 'create', id })
  const first = await wait(f, id, 'awaitingImages')
  f.db.prepare("UPDATE videos SET poster_path='covers/new.png' WHERE id=?").run(video.videoId)
  f.request({ action: 'confirmMissingImages', id, digest: first.missingImages!.digest })
  const next = await wait(f, id, 'awaitingImages')
  assert.equal(next.missingImages!.paths.length, 2)
  assert.notEqual(next.missingImages!.digest, first.missingImages!.digest)
  f.request({ action: 'cancel', id })
  assert.equal(f.request({ action: 'status', id }).phase, 'cancelled')
  assert.equal(readCatalogIdentity(f.db)?.frozen, false)
})

test('export reports real stages and counters and handles cancellation at image checkpoints', async () => {
  const f = fixture()
  const video = insertTestVideoWithFile(f.db, { code: 'PROGRESS', filePath: '/test.avi', libraryId: 1 })
  f.db.prepare("UPDATE videos SET cover_path='covers/original.png' WHERE id=?").run(video.videoId)
  fs.writeFileSync(path.join(f.host.imagesDir!, 'covers/original.png'), 'original')
  const updates: NonNullable<BackupJob['progress']>[] = []
  f.host.onProgress = job => { if (job.progress) updates.push({ ...job.progress }) }
  await exported(f)
  for (const stage of ['checking', 'database', 'copying', 'decrypting', 'paths', 'checksums', 'packing']) {
    assert.ok(updates.some(update => update.stage === stage), stage)
  }
  assert.ok(updates.some(update => update.stage === 'copying' && update.total === 1 && update.completed === 1))
  const id = randomUUID()
  f.host.onProgress = job => {
    if (job.progress?.stage === 'copying') f.request({ action: 'cancel', id })
  }
  f.request({ action: 'create', id })
  await wait(f, id, 'cancelled')
  assert.equal(readCatalogIdentity(f.db)?.frozen, false)
  assert.equal(fs.readFileSync(path.join(f.host.imagesDir!, 'covers/original.png'), 'utf8'), 'original')
  assert.throws(() => backupFile(f.host, id, 'local'))
})


test('confirmed cleanup removes only managed files, preserves the receipt, and is idempotent on both hosts', async t => {
  for (const mode of ['local', 'remote'] as const) await t.test(mode, async () => {
    const f = fixture(mode)
    const { job, file } = await exported(f)
    const savedCopy = path.join(f.dir, '用户另存 备份.javdex-backup')
    fs.copyFileSync(file, savedCopy)
    const sourceHash = sha256File(savedCopy)
    const plan = backupControl(f.host, f.db, { action: 'previewRemoval', id: job.id }).removal!
    assert.ok(plan.bytes > fs.statSync(file).size, 'includes staging database and files')
    assert.ok(plan.fileCount > 1)
    assert.equal(plan.host, mode)
    assert.throws(() => f.request({ action: 'removeRecord', id: job.id, deleteFiles: true }), { message: /重新核对/ })
    const input = { action: 'removeRecord' as const, id: job.id, deleteFiles: true, digest: plan.digest }
    f.request(input); f.request(input)
    assert.equal(fs.existsSync(file), false)
    assert.equal(sha256File(savedCopy), sourceHash)
    const journal = path.join(f.dir, 'backups/operations', job.id, 'job.json')
    assert.ok(JSON.parse(fs.readFileSync(journal, 'utf8')).filesDeletedAt)
    assert.deepEqual(fs.readdirSync(path.dirname(journal)), ['job.json'])
    assert.throws(() => backupFile(f.host, job.id, 'local'))
    recoverBackupOperations(f.host, f.db)
    assert.equal(backupControl(f.host, f.db, { action: 'list' }).jobs.length, 0)
  })
})

test('restore record cleanup retains the source archive, protective backup and completed restore receipt', async () => {
  const source = fixture(); const target = fixture('remote')
  const { file } = await exported(source)
  const id = await received(target, file)
  const impact = target.request({ action: 'preview', id, mappings: [] }).preview!
  target.request({ action: 'restore', id, digest: impact.digest })
  const result = await wait(target, id, 'completed')
  const plan = backupControl(target.host, target.db, { action: 'previewRemoval', id }).removal!
  assert.equal(plan.retainedAutomaticBackup, true)
  target.request({ action: 'removeRecord', id, deleteFiles: true, digest: plan.digest })
  assert.ok(fs.existsSync(file))
  assert.ok(fs.existsSync(backupFile(target.host, result.automaticBackupId!, 'local')))
  assert.equal(target.request({ action: 'restore', id, digest: impact.digest }).phase, 'completed')
  const protection = backupControl(target.host, target.db, { action: 'previewRemoval', id: result.automaticBackupId! }).removal!
  assert.equal(protection.automaticBackup, true)
})

test('cleanup validates its preview, refuses active downloads and protects unfinished restore dependencies', async () => {
  const f = fixture(); const { job, file } = await exported(f)
  const plan = backupControl(f.host, f.db, { action: 'previewRemoval', id: job.id }).removal!
  fs.writeFileSync(`${file}.partial`, 'new data')
  assert.throws(() => f.request({ action: 'removeRecord', id: job.id, deleteFiles: true, digest: plan.digest }), { message: /已变化/ })
  const lease = beginBackupDownload(f.host, job.id, 'local')
  try { assert.throws(() => f.request({ action: 'removeRecord', id: job.id, deleteFiles: true, digest: plan.digest }), { message: /下载/ }) }
  finally { lease.release() }

  const other = fixture(); const protectedJob = await exported(other)
  const restoreId = randomUUID()
  other.request({ action: 'receive', id: restoreId, bytes: 4, sha256: 'a'.repeat(64) })
  const journal = path.join(other.dir, 'backups/operations', restoreId, 'job.json')
  const restore = JSON.parse(fs.readFileSync(journal, 'utf8'))
  fs.writeFileSync(journal, JSON.stringify({ ...restore, automaticBackupId: protectedJob.job.id, phase: 'recoveryRequired' }))
  const protection = backupControl(other.host, other.db, { action: 'previewRemoval', id: protectedJob.job.id }).removal!
  assert.match(protection.blockedReason!, /恢复任务/)
  assert.throws(() => other.request({ action: 'removeRecord', id: protectedJob.job.id, deleteFiles: true, digest: protection.digest }), { message: /恢复任务/ })
  assert.ok(fs.existsSync(protectedJob.file))
})

test('partially failed cleanup remains visible and resumes safely after reopening the host', async t => {
  const f = fixture(); const { job, file } = await exported(f)
  const plan = backupControl(f.host, f.db, { action: 'previewRemoval', id: job.id }).removal!
  const original = fs.rmSync
  let calls = 0
  const replacement = t.mock.method(fs, 'rmSync', (...args: Parameters<typeof fs.rmSync>) => {
    if (++calls === 2) throw new Error('模拟磁盘权限错误')
    return original(...args)
  })
  const input = { action: 'removeRecord' as const, id: job.id, deleteFiles: true, digest: plan.digest }
  assert.throws(() => f.request(input), /清理未完成/)
  replacement.mock.restore()
  assert.equal(fs.existsSync(file), false)
  assert.ok(backupControl(f.host, f.db, { action: 'list' }).jobs.some(item => item.id === job.id))
  recoverBackupOperations(f.host, f.db)
  assert.equal(backupControl(f.host, f.db, { action: 'previewRemoval', id: job.id }).removal!.cleanupStarted, true)
  assert.throws(() => f.request({ action: 'removeRecord', id: job.id }), { message: /清理尚未完成/ })
  f.request(input)
  assert.equal(backupControl(f.host, f.db, { action: 'list' }).jobs.length, 0)
})

test('cleanup never follows links out of the managed directory', async () => {
  const f = fixture(); const { job, file } = await exported(f)
  const outside = path.join(f.dir, '原始文件'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep')
  const link = path.join(f.dir, 'backups/operations', job.id, 'outside-link')
  fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  const plan = backupControl(f.host, f.db, { action: 'previewRemoval', id: job.id }).removal!
  assert.match(plan.blockedReason!, /链接|越界/)
  assert.throws(() => f.request({ action: 'removeRecord', id: job.id, deleteFiles: true, digest: plan.digest }), /链接|越界/)
  assert.ok(fs.existsSync(file))
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep')
})

function openNotes(host: ReturnType<typeof fixture>) {
  closeDatabase()
  initDatabaseAtPath(path.join(host.dir, 'library.db'))
  cleanups.push(closeDatabase)
  return notes
}

test('a protected personal file missing before backup can restore with its notes and trash intact', async () => {
  const source = fixture()
  const target = fixture()
  const root = fs.realpathSync(source.dir)
  source.db.exec("UPDATE media_libraries SET production_type='personal' WHERE id=1")
  source.db.prepare('INSERT INTO media_library_roots (id, library_id, path, normalized_path) VALUES (1,1,?,?)').run(root, root)
  const film = insertTestVideoWithFile(source.db, { code: '', rootId: 1, filePath: path.join(root, 'missing.mp4') })
  source.db.prepare('UPDATE video_resources SET is_missing = 1 WHERE id = ?').run(film.fileId)
  const service = openNotes(source)
  const saved = service.create({ videoId: film.videoId, resourceId: film.fileId, startMs: 0, endMs: 400, tags: ['旅行'] })
  const deleted = service.trash(service.create({ videoId: film.videoId, body: '已删除' }))
  closeDatabase()
  const { file } = await exported(source)
  const id = await received(target, file)
  const mappings = [{ sourceRootId: 1, target: { kind: 'local' as const, path: root } }]
  const preview = target.request({ action: 'preview', id, mappings }).preview!
  assert.equal(preview.missingResources, 1)
  target.request({ action: 'restore', id, digest: preview.digest })
  await wait(target, id, 'completed')
  const restored = openNotes(target)
  assert.equal(restored.get(saved.id)?.status, 'missing')
  assert.deepEqual(restored.get(saved.id)?.tags, ['旅行'])
  assert.equal(restored.list({ section: 'trash' }).items[0].id, deleted.id)
})

test('restore previews only clips affected by an omitted studio root and preserves film and other disc notes', async () => {
  const source = fixture()
  const target = fixture()
  const firstRoot = fs.realpathSync(source.dir)
  const otherRoot = path.join(firstRoot, 'second')
  fs.mkdirSync(otherRoot)
  const root = source.db.prepare('INSERT INTO media_library_roots (id, library_id, path, normalized_path) VALUES (?,1,?,?)')
  root.run(1, firstRoot, firstRoot)
  root.run(2, otherRoot, otherRoot)
  const first = insertTestVideoWithFile(source.db, { code: 'B-123', rootId: 1, filePath: path.join(firstRoot, 'first.mp4') })
  const second = Number(source.db.prepare(`INSERT INTO video_resources
    (library_id,video_id,root_id,kind,locator,resource_key,source_identity,part_number)
    VALUES(1,?,2,'local',?,'two','two',2)`).run(first.videoId, path.join(otherRoot, 'second.mp4')).lastInsertRowid)
  const service = openNotes(source)
  service.create({ videoId: first.videoId, body: '整片' })
  service.create({ videoId: first.videoId, resourceId: first.fileId, startMs: 150 })
  const clip = service.create({ videoId: first.videoId, resourceId: second, startMs: 280 })
  closeDatabase()
  const { file } = await exported(source)
  const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [
    { sourceRootId: 1, target: { kind: 'local', path: firstRoot } }, { sourceRootId: 2, target: { kind: 'omit' } }
  ] }).preview!
  assert.equal(preview.detachedNotes, 1)
  target.request({ action: 'restore', id, digest: preview.digest })
  await wait(target, id, 'completed')
  const restored = openNotes(target)
  assert.equal(restored.list({}).total, 2)
  assert.equal(restored.list({ section: 'detached' }).items[0].id, clip.id)
  assert.equal(restored.get(clip.id)?.partNumber, 2)
})

test('film notes, favorite disc ranges and trash round trip through server and desktop backups', async () => {
  const source = fixture()
  const server = fixture('remote')
  const desktop = fixture()
  const { videoId, fileId } = insertTestVideoWithFile(source.db, {
    code: 'ROUND-001', title: '回程', filePath: 'https://example.test/disc2.mp4'
  })
  source.db.prepare("UPDATE video_resources SET kind='direct', source_identity=NULL, version_label='双盘', part_number=2 WHERE id=?").run(fileId)
  const service = openNotes(source)
  const film = service.create({ videoId, body: '**影片**' })
  const range = service.create({ videoId, resourceId: fileId, startMs: 1030, endMs: 4760, coverMs: 2200, tags: ['取景'] })
  const favorite = service.update({ id: range.id, revision: range.revision, patch: { favorite: true } })
  const removed = service.trash(service.create({ videoId, title: '备忘' }))
  closeDatabase()

  for (const [from, to] of [[source, server], [server, desktop]]) {
    const { file } = await exported(from)
    const id = await received(to, file)
    const preview = to.request({ action: 'preview', id, mappings: [] }).preview!
    assert.equal(preview.detachedNotes, 0)
    to.request({ action: 'restore', id, digest: preview.digest })
    await wait(to, id, 'completed')
    const restored = openNotes(to)
    assert.deepEqual(restored.get(film.id), film)
    assert.deepEqual(restored.list({ favorite: true }).items, [favorite])
    assert.deepEqual(restored.list({ section: 'trash' }).items, [removed])
    closeDatabase()
  }
})

test('smart rules and frozen clip order round trip through server and desktop backups', async () => {
  const source = fixture()
  const server = fixture('remote')
  const desktop = fixture()
  const { videoId, fileId } = insertTestVideoWithFile(source.db, {
    code: 'ROUND-002', filePath: 'https://example.test/train.mp4'
  })
  source.db.prepare("UPDATE video_resources SET kind='direct', source_identity=NULL WHERE id=?").run(fileId)
  const service = openNotes(source)
  const disc = { videoId, resourceId: fileId, startMs: 0, tags: ['转场'] }
  const first = service.create({ ...disc, endMs: 100 })
  const last = service.create({ ...disc, endMs: 300 })
  const smart = service.changePlaylist({ action: 'create', name: '长镜头', rule: { tags: ['转场'], sort: 'duration' } })
  const manual = service.changePlaylist({ action: 'copy', playlist: smart, name: '定稿', snapshot: true })
  const middle = service.create({ ...disc, endMs: 200 })
  closeDatabase()

  for (const [from, to] of [[source, server], [server, desktop]]) {
    const { file } = await exported(from)
    const id = await received(to, file)
    const preview = to.request({ action: 'preview', id, mappings: [] }).preview!
    to.request({ action: 'restore', id, digest: preview.digest })
    await wait(to, id, 'completed')
    const restored = openNotes(to)
    const order = (playlistId: string) => restored.list({ playlistId }).items.map(item => item.id)
    assert.deepEqual(order(smart.id), [last.id, middle.id, first.id])
    assert.deepEqual(order(manual.id), [last.id, first.id])
    closeDatabase()
  }
})

async function savedScreenshot(encrypted: boolean) {
  const source = fixture()
  resetAssetKeyCacheForTests()
  configureLibraryHost({ userDataPath: () => source.dir, assets: {
    assetEncryption: () => encrypted, mediaAssetsPath: () => source.host.imagesDir!
  } })
  const { videoId, fileId } = insertTestVideoWithFile(source.db, { code: 'FRAME-1', filePath: 'https://example.test/cd.mp4' })
  source.db.prepare("UPDATE video_resources SET kind='direct', source_identity=NULL WHERE id=?").run(fileId)
  const service = openNotes(source)
  const { catalogId, writerEpoch } = ensureCatalogIdentity()
  const upload = { catalogId, writerEpoch, contentType: 'image/jpeg' as const }
  const { uploadId } = createCatalogUpload({ ...upload, purpose: 'noteScreenshot' })
  const body = await sharp({ create: { width: 24, height: 18, channels: 3, background: '#975ab3' } }).jpeg().toBuffer()
  await completeCatalogUploadFromBuffer(uploadId, body, upload)
  const origin = screenshotOrigin(service.source({ videoId, resourceId: fileId })!, catalogId, 139000)
  const screenshots = [{ uploadId, id: randomUUID(), origin, caption: '窗外' }]
  const ref = createCatalogNote({ videoId, screenshots }, { operationId: randomUUID(), writerEpoch, expectedVersions: {} }).data
  return { source, service, ref, body }
}

test('an encrypted screenshot survives startup recovery and a round trip in note trash to another host', async () => {
  const { source, service, ref, body } = await savedScreenshot(true)
  const target = fixture('remote')
  const saved = service.trash(ref)
  const rel = saved.screenshots![0].imagePath!
  recoverCatalogImages()
  assert.ok(isEncryptedBlob(fs.readFileSync(mediaAssetStore.resolve(rel))))
  assert.deepEqual(mediaAssetStore.readForServe(rel).body, body)
  closeDatabase()
  const { file, job } = await exported(source)
  assert.equal(job.summary?.counts.images, 1)
  const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [] }).preview!
  target.request({ action: 'restore', id, digest: preview.digest })
  await wait(target, id, 'completed')
  const restored = openNotes(target)
  assert.equal(restored.storage().trend.at(-1)?.bytes, body.length)
  const [shot] = restored.restore(saved).screenshots!
  assert.deepEqual([shot.caption, shot.origin.timeMs], ['窗外', 139000])
  assert.deepEqual(fs.readFileSync(path.join(target.host.imagesDir!, shot.imagePath!)), body)
})

test('a mapped file keeps its time reference across a full restore even after the root changes', async () => {
  const source = fixture()
  const target = fixture()
  const root = fs.realpathSync(source.dir)
  const filePath = path.join(root, 'camera.mp4')
  const dest = path.join(target.dir, 'restored-movies')
  fs.mkdirSync(dest)
  fs.writeFileSync(filePath, 'video')
  fs.copyFileSync(filePath, path.join(dest, 'camera.mp4'))
  const { videoId, fileId: resourceId } = insertTestVideoWithFile(source.db, { code: 'REF-1', filePath })
  source.db.prepare('INSERT INTO media_library_roots (id,library_id,path,normalized_path) VALUES (1,1,?,?)').run(root, root)
  source.db.prepare('UPDATE video_resources SET root_id=1 WHERE id=?').run(resourceId)
  const link = path.join(root, 'second.strm')
  const stream = insertTestVideoWithFile(source.db, { code: 'REF-2', filePath: link, rootId: 1 })
  fs.writeFileSync(link, 'https://example.test/example.mp4')
  fs.copyFileSync(link, path.join(dest, 'second.strm'))
  source.db.prepare("UPDATE video_resources SET kind='direct', locator='https://example.test/example.mp4', strm_source_path=? WHERE id=?")
    .run(link, stream.fileId)
  const other = { videoId: stream.videoId, resourceId: stream.fileId }
  const key = openNotes(source).source(other)!.key
  const known = notes.source({ videoId, resourceId })!
  closeDatabase()
  const { file } = await exported(source)
  const id = await received(target, file)
  const mappings = [{ sourceRootId: 1, target: { kind: 'local' as const, path: dest } }]
  const preview = target.request({ action: 'preview', id, mappings }).preview!
  target.request({ action: 'restore', id, digest: preview.digest })
  await wait(target, id, 'completed')
  try {
    const current = openNotes(target).source({ videoId, resourceId, key: known.key })
    assert.equal(current?.code, 'REF-1')
    assert.equal(notes.source({ ...other, key })?.code, 'REF-2')
    assert.notEqual(current?.revision, known.revision)
  } finally { closeDatabase() }
})

test('backup estimates count note screenshots, flag missing originals and warn near 64 GiB without making a job', async t => {
  const f = fixture()
  const { videoId } = insertTestVideoWithFile(f.db, { code: 'SIZE', filePath: 'shot.mp4' })
  const ref = openNotes(f).create({ videoId, title: '截图' })
  const key = 'note_screenshots/shot.jpg'
  const original = path.join(f.host.imagesDir!, key)
  fs.mkdirSync(path.dirname(original))
  const insert = f.db.prepare(`INSERT INTO video_note_screenshots(note_id, id, position, caption, display, origin, image_path, bytes, sha256)
    VALUES (?, ?, 0, '', 0, '{}', ?, 8192, ?)`)
  assert.throws(() => insert.run(ref.id, randomUUID(), key, null), /sha256/)
  insert.run(ref.id, randomUUID(), key, sha256Buffer(Buffer.alloc(8192)))
  const estimate = () => backupControl(f.host, f.db, { action: 'estimate' }).estimate!
  assert.equal(estimate().missing, 1)
  fs.writeFileSync(original, Buffer.alloc(8192))
  const summary = estimate()
  assert.deepEqual([summary.notes, summary.screenshots, summary.images, summary.missing, summary.encrypted], [1, 1, 1, 0, false])
  assert.ok(summary.requiredBytes >= 2 * summary.bytes)
  assert.ok(summary.availableBytes > 0 && !summary.nearLimit && !summary.exceedsLimit)
  // Model the size reported by the filesystem without allocating 64 GiB in CI.
  const stat = fs.statSync
  let size = BACKUP_MAX_BYTES - (summary.bytes - 8192)
  t.mock.method(fs, 'statSync', (file: string, ...args: []) => {
    const info = stat(file, ...args)
    if (file === original) info.size = size
    return info
  })
  assert.equal(estimate().bytes, 64 * 1024 ** 3)
  assert.ok(estimate().nearLimit && !estimate().exceedsLimit)
  size++
  assert.ok(estimate().exceedsLimit)
  assert.deepEqual(backupControl(f.host, f.db, { action: 'list' }).jobs, [])
})

test('a confirmed missing screenshot keeps its caption and warning on a second backup without counting ghost bytes', async () => {
  const source = fixture(), target = fixture()
  const { videoId, fileId: resourceId } = insertTestVideoWithFile(source.db, { code: 'MISS', filePath: 'https://example.test/missing.mp4' })
  source.db.prepare("UPDATE video_resources SET kind='direct', source_identity=NULL WHERE id=?").run(resourceId)
  const service = openNotes(source)
  const { catalogId } = ensureCatalogIdentity()
  const ref = service.create({ videoId, title: '原图丢失' })
  const key = 'note_screenshots/missing.jpg'
  const origin = screenshotOrigin(service.source({ videoId, resourceId })!, catalogId, 1234)
  source.db.prepare(`INSERT INTO video_note_screenshots(note_id, id, position, caption, display, origin, image_path, bytes, sha256)
    VALUES (?, ?, 0, '车窗', 1, ?, ?, 8192, ?)`).run(ref.id, randomUUID(), JSON.stringify(origin), key, sha256Buffer(Buffer.alloc(8192)))
  const id = randomUUID()
  source.request({ action: 'create', id })
  const pending = await wait(source, id, 'awaitingImages')
  assert.deepEqual(pending.missingImages!.paths, [key])
  source.request({ action: 'confirmMissingImages', id, digest: pending.missingImages!.digest })
  await wait(source, id, 'completed')
  assert.equal(service.get(ref.id)?.screenshots?.[0].imagePath, key)
  const restore = await received(target, backupFile(source.host, id, 'local'))
  const preview = target.request({ action: 'preview', id: restore, mappings: [] }).preview!
  target.request({ action: 'restore', id: restore, digest: preview.digest })
  await wait(target, restore, 'completed')
  const restored = openNotes(target)
  const shot = restored.get(ref.id)!.screenshots![0]
  assert.deepEqual([shot.imagePath, shot.caption, shot.origin.timeMs], [null, '车窗', 1234])
  assert.equal(backupControl(target.host, target.db, { action: 'estimate' }).estimate?.missing, 1)
  assert.equal(restored.storage().trend.at(-1)?.bytes, 0)
  const retry = randomUUID()
  target.request({ action: 'create', id: retry })
  assert.deepEqual((await wait(target, retry, 'awaitingImages')).missingImages?.paths, [key])
})

for (const change of ['missing', 'corrupt']) test(`a ${change} screenshot during restore review aborts before replacing the target`, async () => {
  const source = fixture(), target = fixture()
  const { videoId } = insertTestVideoWithFile(source.db, { code: 'FADES', filePath: 'shot.mp4' })
  const ref = openNotes(source).create({ videoId, title: '车站' })
  const key = 'note_screenshots/departure.jpg'
  source.db.prepare(`INSERT INTO video_note_screenshots(note_id, id, position, caption, display, origin, image_path, bytes, sha256)
    VALUES (?, ?, 0, '出发', 0, '{}', ?, 8, ?)`).run(ref.id, randomUUID(), key, sha256Buffer(Buffer.from('original')))
  const abs = path.join(source.host.imagesDir!, key)
  fs.mkdirSync(path.dirname(abs))
  fs.writeFileSync(abs, 'original')
  const before = readCatalogIdentity(target.db)!.catalogId
  const id = await received(target, (await exported(source)).file)
  const preview = target.request({ action: 'preview', id, mappings: [], omitUnrooted: true }).preview!
  const [lost] = fs.readdirSync(target.dir, { recursive: true, encoding: 'utf8' }).filter(item => item.endsWith('.jpg'))
  if (change === 'missing') fs.unlinkSync(path.join(target.dir, lost))
  else fs.writeFileSync(path.join(target.dir, lost), 'replaced')
  target.request({ action: 'restore', id, digest: preview.digest })
  const result = await wait(target, id, 'failed')
  assert.match(result.error ?? '', /图片.*(丢失|缺失|缺少|变化|损坏)/)
  assert.equal(readCatalogIdentity(target.db)?.catalogId, before)
  assert.equal(readCatalogIdentity(target.db)?.frozen, false)
})

if (process.env.JAVDEX_NOTE_BULK === '1') test('10,000 screenshots plus long time links survive editing and a cross-host backup', async () => {
  const remote = process.env.JAVDEX_NOTE_REMOTE === '1'
  const source = fixture(remote ? 'remote' : 'local')
  const target = fixture(remote ? 'local' : 'remote')
  const { videoId, fileId: resourceId } = insertTestVideoWithFile(source.db, { code: 'BULK', filePath: 'https://example.test/film.mp4' })
  source.db.prepare("UPDATE video_resources SET kind='direct', source_identity=NULL WHERE id=?").run(resourceId)
  const { catalogId } = ensureCatalogIdentity({}, source.db)
  const service = openNotes(source)
  const original = service.source({ videoId, resourceId })!
  const { key } = original
  const body = Array.from({ length: 100 }, (_, i) =>
    `[第${i}段](javdex-note:${key}/${videoId}/${resourceId}/00:12.${String(i).padStart(3, '0')})`).join('\n\n')
  const refs = Array.from({ length: 100 }, (_, i) => service.create({
    videoId, resourceId, title: '片段 ' + i, startMs: i * 1000, endMs: i * 1000 + 500, coverMs: i * 1000 + 200
  }))
  const reflections = refs.map((_, i) => service.create({ videoId, title: '画面 ' + i, body: i === 0 ? body : '' }))
  const manual = service.changePlaylist({ action: 'create', name: '逆向', ids: refs.map(n => n.id).reverse() })
  const smart = service.changePlaylist({ action: 'create', name: '精选', rule: { favorite: true, sort: 'position' } })
  const samples = await Promise.all(refs.map((_, i) => sharp({ create: {
    width: 32, height: 18, channels: 3, background: { r: i, g: 64, b: 255 - i }
  } }).jpeg({ quality: 94 }).toBuffer()))
  const insert = source.db.prepare(`INSERT INTO video_note_screenshots(note_id,id,position,caption,display,origin,image_path,bytes,sha256)
    VALUES (?,?,?,?,?,?,?,?,?)`)
  fs.mkdirSync(path.join(source.host.imagesDir!, 'note_screenshots'))
  source.db.transaction(() => {
    for (const [index, ref] of reflections.entries()) for (const [i, jpeg] of samples.entries()) {
      const id = randomUUID(), rel = 'note_screenshots/' + id + '.jpg'
      fs.writeFileSync(path.join(source.host.imagesDir!, rel), jpeg)
      const origin = screenshotOrigin(original, catalogId, refs[index].startMs! + i)
      insert.run(ref.id, id, i, '画面 ' + i, Number(i === 0), JSON.stringify(origin), rel, jpeg.length, sha256Buffer(jpeg))
    }
  })()
  assert.equal(service.storage().files, 10000)
  const first = service.get(reflections[0].id)!
  const screenshots = first.screenshots!.map(({ id }, i) => ({ id, caption: '第 ' + i + ' 帧', fromNoteId: first.id })).reverse()
  const edited = service.update({ id: first.id, revision: first.revision, patch: { screenshots } })
  const batch = refs.map(({ id, revision, generation }) => ({ id, revision, generation }))
  assert.equal(service.bulk({ action: 'favorite', favorite: true, notes: batch }).changed, 100)
  closeDatabase()
  const start = performance.now()
  const { file, job } = await exported(source)
  const saved = performance.now()
  assert.equal(job.summary!.counts.images, 10000)
  const id = await received(target, file)
  const preview = target.request({ action: 'preview', id, mappings: [] }).preview!
  target.request({ action: 'restore', id, digest: preview.digest })
  await wait(target, id, 'completed')
  const restored = openNotes(target)
  console.log({ mode: source.host.mode, images: 10000, archiveBytes: fs.statSync(file).size,
    exportMs: Math.round(saved - start), restoreMs: Math.round(performance.now() - saved) })
  assert.equal(restored.storage().files, 10000)
  assert.equal(restored.get(edited.id)?.body, body)
  assert.equal(restored.source({ videoId, resourceId, key })?.key, key)
  const order = (playlistId: string) => restored.queue({ playlistId }).map(n => n.id)
  assert.deepEqual(order(manual.id), refs.map(n => n.id).reverse())
  assert.deepEqual(order(smart.id), refs.map(n => n.id))
  for (const [index, ref] of refs.entries()) {
    assert.equal(restored.get(ref.id)?.coverMs, ref.coverMs)
    const note = restored.get(reflections[index].id)!
    assert.equal(note.screenshots!.length, 100)
    for (const [position, shot] of note.screenshots!.entries()) {
      const i = index ? position : 99 - position
      assert.equal(shot.caption, index ? '画面 ' + i : '第 ' + i + ' 帧')
      assert.equal(shot.origin.timeMs, ref.startMs! + i)
      assert.deepEqual(fs.readFileSync(path.join(target.host.imagesDir!, shot.imagePath!)), samples[i])
    }
  }
})

test('a screenshot changed before backup cannot be certified by a new archive checksum', async () => {
  const { source, service, ref, body: image } = await savedScreenshot(false)
  const rel = service.get(ref.id)!.screenshots![0].imagePath!
  const file = mediaAssetStore.resolve(rel)
  const damaged = Buffer.from(image)
  damaged[92] ^= 1
  fs.writeFileSync(file, damaged)
  const id = randomUUID()
  source.request({ action: 'create', id })
  const result = await wait(source, id, 'failed')
  assert.match(result.error ?? '', /截图.*损坏/)
  assert.deepEqual(fs.readFileSync(file), damaged)
  fs.writeFileSync(file, image)
  assert.equal((await exported(source)).job.summary?.counts.images, 1)
})
