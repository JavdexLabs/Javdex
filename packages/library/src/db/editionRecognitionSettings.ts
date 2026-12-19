import type Database from 'better-sqlite3'
import type { MediaLibraryConfigValues } from '@shared/mediaLibraryTypes'
import {
  DEFAULT_EDITION_RECOGNITION, DEFAULT_UNCENSORED_PREFIXES, editionRecognitionSchema,
  uncensoredPrefixesSchema, type EditionRecognition, type OriginalRecognition
} from '@shared/editionRecognition'

const editionKey = 'library.editionRecognition.'
const uncensoredKey = 'library.uncensoredPrefixes.'
const originalEnabledKey = 'library.originalRecognitionEnabled.'

// Keep overrides with the catalog. Libraries that use built-in rules require no stored row.
export const editionRecognitionColumn = `CASE WHEN library.production_type='studio' THEN coalesce((
  SELECT value_json FROM catalog_settings WHERE key='${editionKey}' || library.id
), '') END AS edition_recognition`

export const originalRecognitionColumns = `NOT EXISTS (
  SELECT 1 FROM catalog_settings WHERE key='${originalEnabledKey}' || library.id AND value_json='false'
) AS original_recognition_enabled, (SELECT value_json FROM catalog_settings
  WHERE key='${uncensoredKey}' || library.id) AS uncensored_prefixes`

// Older builds stored two catalog-wide preferences without changing the schema.
// Run in the database-open transaction, including when restoring a backup.
export function migrateSharedRecognitionSettings(db: Database.Database): void {
  const legacy = db.prepare('SELECT value_json, updated_at FROM catalog_settings WHERE key=?')
  for (const [oldKey, key] of [
    ['catalog.originalRecognitionEnabled', originalEnabledKey],
    ['catalog.uncensoredPrefixes', uncensoredKey]
  ]) {
    const row = legacy.get(oldKey) as { value_json: string; updated_at: string } | undefined
    if (!row) continue
    db.prepare(`INSERT OR IGNORE INTO catalog_settings(key, value_json, updated_at)
      SELECT ? || id, ?, ? FROM media_libraries WHERE production_type='studio'`)
      .run(key, row.value_json, row.updated_at)
    db.prepare('DELETE FROM catalog_settings WHERE key=?').run(oldKey)
  }
}

function storedValue(value?: string | null): unknown {
  if (!value) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

export function parseEditionRecognition(value?: string | null): EditionRecognition {
  if (!value) return structuredClone(DEFAULT_EDITION_RECOGNITION)
  const parsed = editionRecognitionSchema.safeParse(storedValue(value))
  return parsed.success ? parsed.data : structuredClone(DEFAULT_EDITION_RECOGNITION)
}

export function parseUncensoredPrefixes(value?: string | null): string[] {
  if (!value) return [...DEFAULT_UNCENSORED_PREFIXES]
  const parsed = uncensoredPrefixesSchema.safeParse(storedValue(value))
  return parsed.success ? parsed.data : [...DEFAULT_UNCENSORED_PREFIXES]
}

export function originalRecognitionFromConfig(config: MediaLibraryConfigValues): OriginalRecognition {
  return {
    enabled: config.originalRecognitionEnabled ?? true,
    prefixes: config.uncensoredPrefixes ?? DEFAULT_UNCENSORED_PREFIXES
  }
}

type OriginalRecognitionRow = {
  original_recognition_enabled: number
  uncensored_prefixes: string | null
}

export function readOriginalRecognition(db: Database.Database, libraryId: number): OriginalRecognition {
  const row = db.prepare(`SELECT ${originalRecognitionColumns} FROM media_libraries library
    WHERE library.id=? AND library.production_type='studio'`).get(libraryId) as OriginalRecognitionRow | undefined
  if (!row) return { enabled: false, prefixes: [] }
  return {
    enabled: Boolean(row.original_recognition_enabled),
    prefixes: parseUncensoredPrefixes(row.uncensored_prefixes)
  }
}

export function readEditionRecognition(db: Database.Database, libraryId: number): EditionRecognition {
  const value = db.prepare('SELECT value_json FROM catalog_settings WHERE key=?')
    .pluck().get(editionKey + libraryId) as string | undefined
  return parseEditionRecognition(value)
}

export function setRecognitionOverrides(
  db: Database.Database, libraryId: number,
  patch: Pick<MediaLibraryConfigValues, 'editionRecognition' | 'uncensoredPrefixes' | 'originalRecognitionEnabled'>
): void {
  const { editionRecognition, uncensoredPrefixes, originalRecognitionEnabled } = patch
  if (editionRecognition) setOverride(db, editionKey + libraryId, editionRecognition, DEFAULT_EDITION_RECOGNITION)
  if (uncensoredPrefixes !== undefined) setOverride(db, uncensoredKey + libraryId, uncensoredPrefixes, DEFAULT_UNCENSORED_PREFIXES)
  if (originalRecognitionEnabled !== undefined) setOverride(db, originalEnabledKey + libraryId, originalRecognitionEnabled, true)
}

export function clearRecognitionOverrides(db: Database.Database, libraryId: number): void {
  db.prepare('DELETE FROM catalog_settings WHERE key IN (?, ?, ?)')
    .run(editionKey + libraryId, uncensoredKey + libraryId, originalEnabledKey + libraryId)
}

function setOverride(db: Database.Database, key: string, value: unknown, defaults: unknown): void {
  const json = JSON.stringify(value)
  if (!json || json === JSON.stringify(defaults)) {
    db.prepare('DELETE FROM catalog_settings WHERE key=?').run(key)
  } else {
    db.prepare('INSERT OR REPLACE INTO catalog_settings(key,value_json,updated_at) VALUES(?,?,?)')
      .run(key, json, new Date().toISOString())
  }
}

// Backup sanitization must never copy arbitrary catalog settings or orphan keys.
export function recognitionOverrides(db: Database.Database) {
  const rows = db.prepare(`SELECT library.id, ${editionRecognitionColumn}, ${originalRecognitionColumns}
    FROM media_libraries library WHERE library.production_type='studio'`)
    .all() as (OriginalRecognitionRow & { id: number; edition_recognition: string })[]
  return rows.filter(row => row.edition_recognition || !row.original_recognition_enabled || row.uncensored_prefixes)
    .map(row => ({
      libraryId: row.id,
      editionRecognition: parseEditionRecognition(row.edition_recognition),
      originalRecognitionEnabled: Boolean(row.original_recognition_enabled),
      uncensoredPrefixes: parseUncensoredPrefixes(row.uncensored_prefixes)
    }))
}
