import Database from 'better-sqlite3'
import {
  CATALOG_MULTI_DEVICE_MIGRATION_SQL,
  LIBRARY_PLAYBACK_MIGRATION_SQL,
  MEDIA_LIBRARY_FILENAME_CODE_MIGRATION_SQL,
  NETWORK_ROOT_SCHEMA_SQL,
  SCHEMA_SQL
} from '../db/schema'

/** 0.10.2 has network roots and rating URLs, but no notes or screenshot uploads. */
export function releasedV26Database(filename = ':memory:'): Database.Database {
  const db = new Database(filename)
  try {
    db.pragma('foreign_keys = ON')
    db.exec(SCHEMA_SQL.replace("      'noteScreenshot',\n", ''))
    db.exec(CATALOG_MULTI_DEVICE_MIGRATION_SQL)
    db.exec(MEDIA_LIBRARY_FILENAME_CODE_MIGRATION_SQL)
    db.exec(LIBRARY_PLAYBACK_MIGRATION_SQL)
    db.exec(NETWORK_ROOT_SCHEMA_SQL)
    db.pragma('user_version = 26')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
