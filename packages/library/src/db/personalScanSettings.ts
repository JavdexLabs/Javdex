import type Database from 'better-sqlite3'

// Missing settings retain the behavior of existing libraries. New libraries explicitly opt out of disc detection.
function personalSetting(name: string, columnName: string) {
  const prefix = 'library.' + name + '.'
  const optedOut = `EXISTS (
    SELECT 1 FROM catalog_settings WHERE key='${prefix}' || library.id AND value_json='false'
  )`
  return {
    column: `CASE WHEN library.production_type='personal' THEN NOT ${optedOut} END AS ${columnName}`,
    set(database: Database.Database, libraryId: number, enabled: boolean) {
      const key = prefix + libraryId
      if (enabled) {
        database.prepare('DELETE FROM catalog_settings WHERE key=?').run(key)
      } else {
        database.prepare("INSERT OR REPLACE INTO catalog_settings(key,value_json,updated_at) VALUES(?,'false',?)")
          .run(key, new Date().toISOString())
      }
    },
    optOuts(database: Database.Database): number[] {
      return database.prepare(`SELECT library.id FROM media_libraries library
        WHERE library.production_type='personal' AND ${optedOut}`).pluck().all() as number[]
    }
  }
}

export const personalCleanup = personalSetting('removeMissingPersonalResources', 'remove_missing_personal_resources')
export const personalDiscs = personalSetting('autoDetectPersonalDiscs', 'auto_detect_personal_discs')
