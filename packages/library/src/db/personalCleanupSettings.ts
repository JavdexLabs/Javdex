import type Database from 'better-sqlite3'

// Only an explicit opt-out needs storage. Existing personal libraries default to cleanup.
const prefix = 'library.removeMissingPersonalResources.'
const optedOut = `EXISTS (
  SELECT 1 FROM catalog_settings WHERE key='${prefix}' || library.id AND value_json='false'
)`

export const personalCleanupColumn = `CASE WHEN library.production_type='personal'
  THEN NOT ${optedOut} END AS remove_missing_personal_resources`

export function setPersonalCleanup(database: Database.Database, libraryId: number, enabled: boolean): void {
  const key = prefix + libraryId
  if (enabled) {
    database.prepare('DELETE FROM catalog_settings WHERE key=?').run(key)
  } else {
    database.prepare("INSERT OR REPLACE INTO catalog_settings(key,value_json,updated_at) VALUES(?,'false',?)")
      .run(key, new Date().toISOString())
  }
}

/** Only carry library IDs across the backup runtime reset, never arbitrary settings or values. */
export function personalCleanupOptOuts(database: Database.Database): number[] {
  return database.prepare(`SELECT library.id FROM media_libraries library
    WHERE library.production_type='personal' AND ${optedOut}`).pluck().all() as number[]
}
