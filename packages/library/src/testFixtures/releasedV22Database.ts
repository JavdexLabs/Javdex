import Database from 'better-sqlite3'
import {
  CATALOG_MULTI_DEVICE_MIGRATION_SQL,
  MEDIA_LIBRARY_FILENAME_CODE_MIGRATION_SQL,
  PENDING_RESOURCE_IDENTITIES_SCHEMA_SQL,
  SCHEMA_SQL
} from '../db/schema'

/** 0.9.5-beta.2 still stored NFO conflicts and had no library types or playback groups. */
export function releasedV22Database(filename = ':memory:'): Database.Database {
  const db = new Database(filename)
  try {
    db.pragma('foreign_keys = ON')
    db.exec(SCHEMA_SQL)
    db.exec('ALTER TABLE video_external_stats DROP COLUMN source_url')
    db.exec(PENDING_RESOURCE_IDENTITIES_SCHEMA_SQL)
    db.exec(CATALOG_MULTI_DEVICE_MIGRATION_SQL)
    db.exec(MEDIA_LIBRARY_FILENAME_CODE_MIGRATION_SQL)
    db.pragma('user_version = 22')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
