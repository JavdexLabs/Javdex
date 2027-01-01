import { it } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { releasedV15Database } from '../testFixtures/releasedV15Database'
import { CURRENT_SCHEMA_VERSION, migrateDatabase } from './migrations'

function v15() {
  const db = releasedV15Database()
  db.exec(`INSERT INTO videos(id,code) VALUES (1,'migration-1'),(2,'migration-2');
    INSERT INTO tags(id,name) VALUES (1,'manual'),(2,'scraped');
    INSERT INTO video_tag(video_id,tag_id,origin,source,created_at)
      VALUES (1,1,'manual',NULL,'old'),(1,2,'scraped','source','old'),(2,1,'scraped','source','old');`)
  return db
}
function snapshot(db: Database.Database) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT GLOB 'library_scan_audit_*' AND name NOT GLOB 'catalog_*' AND name NOT IN ('agent_resource_cleanup','video_notes','video_note_tag','video_note_screenshots','video_note_detached_sources','video_note_review_offsets','video_note_sources','video_note_storage_history','clip_playlist_notes','clip_playlists') ORDER BY name").all() as { name: string }[]
  return tables.map(({ name }) => ({
    name,
    rows: (db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all() as Array<Record<string, unknown>>).filter(row => name !== 'playlists' || !row.system_kind).map((row) => {
      const extra = new Set<string>()
      if (name === 'videos' || name === 'organizations' || name === 'directors' || name === 'series' || name === 'playlists') {
        extra.add('generation')
        extra.add('revision')
      }
      if (name === 'videos') extra.add('original_censorship')
      if (name === 'media_libraries') extra.add('production_type')
      if (name === 'video_resources') {
        for (const key of ['version_key','version_label','edition','projection','part_number','quality','grouping_locked','is_missing']) extra.add(key)
      }
      if (name === 'playlists') { extra.add('system_kind'); extra.add('remove_after_play') }
      if (name === 'video_external_stats') extra.add('is_default')
      if (name === 'media_library_configs') extra.add('use_filename_as_code')
      if (name === 'actresses') extra.add('generation')
      if (extra.size === 0) return row
      return Object.fromEntries(Object.entries(row).filter(([key]) => !extra.has(key)))
    })
  }))
}
function columns(db: Database.Database) {
  return (db.pragma('index_info(idx_video_tag_tag_id)') as { name: string }[]).map(row => row.name)
}

it('upgrades V15 without changing any business rows or other schema and matches the current fresh tag index', () => {
  const db = v15()
  const fresh = new Database(':memory:')
  try {
    const before = snapshot(db).filter(table => table.name !== 'pending_resource_identities')
    const schema = () => db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT GLOB 'library_scan_audit_*' AND name NOT GLOB 'catalog_*' AND name NOT GLOB 'idx_catalog_*' AND name <> 'agent_resource_cleanup' AND name <> 'idx_video_tag_tag_id' AND name <> 'videos' AND name <> 'trg_videos_revision_after_update' AND tbl_name NOT IN ('pending_resource_identities','video_notes','video_note_tag','video_note_screenshots','video_note_detached_sources','video_note_review_offsets','video_note_sources','video_note_storage_history','clip_playlist_notes','clip_playlists') AND name NOT GLOB 'personal_*' AND name NOT GLOB 'video_note_*' AND name NOT IN ('idx_playback_member','media_libraries','video_resources','video_external_stats','idx_playlists_system_kind','actresses','organizations','directors','series','playlists','media_library_configs') ORDER BY name").all()
    const oldSchema = schema()
    migrateDatabase(db)
    assert.equal(db.pragma('user_version', { simple: true }), CURRENT_SCHEMA_VERSION)
    assert.deepEqual(columns(db), ['tag_id', 'origin'])
    assert.deepEqual(snapshot(db), before)
    assert.deepEqual(schema(), oldSchema)
    migrateDatabase(fresh)
    assert.deepEqual(columns(db), columns(fresh))
    assert.deepEqual(db.prepare("SELECT sql FROM sqlite_master WHERE name='idx_video_tag_tag_id'").get(), fresh.prepare("SELECT sql FROM sqlite_master WHERE name='idx_video_tag_tag_id'").get())
    migrateDatabase(db)
    assert.deepEqual(snapshot(db), before)
    db.exec("UPDATE video_tag SET origin='manual',source=NULL WHERE video_id=1 AND tag_id=2")
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM video_tag INDEXED BY idx_video_tag_tag_id WHERE tag_id=2 AND origin='manual'").get() as { n: number }).n, 1)
    db.exec('DELETE FROM tags WHERE id=1')
    db.exec('DELETE FROM videos WHERE id=1')
    assert.deepEqual(db.prepare('SELECT * FROM video_tag').all(), [])
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    assert.deepEqual(db.pragma('integrity_check'), [{ integrity_check: 'ok' }])
  } finally { db.close(); fresh.close() }
})

for (const phase of ['drop', 'create'] as const) {
  it(`rolls back index DDL and version after ${phase} failure, then retries`, (t) => {
    const db = v15()
    try {
      const before = snapshot(db)
      const exec = db.exec
      const fault = t.mock.method(db, 'exec', (sql: string) => {
        const result = exec.call(db, sql)
        if (sql.includes(phase === 'drop' ? 'DROP INDEX idx_video_tag_tag_id' : 'CREATE INDEX idx_video_tag_tag_id')) throw new Error('index migration interrupted')
        return result
      })
      assert.throws(() => migrateDatabase(db), /index migration interrupted/)
      assert.equal(db.pragma('user_version', { simple: true }), 15)
      assert.deepEqual(columns(db), ['tag_id'])
      assert.deepEqual(snapshot(db), before)
      assert.equal(db.pragma('foreign_keys', { simple: true }), 1)
      fault.mock.restore()
      migrateDatabase(db)
      assert.equal(db.pragma('user_version', { simple: true }), CURRENT_SCHEMA_VERSION)
      assert.deepEqual(columns(db), ['tag_id', 'origin'])
      assert.deepEqual(snapshot(db), before.filter(table => table.name !== 'pending_resource_identities'))
    } finally { t.mock.restoreAll(); db.close() }
  })
}
