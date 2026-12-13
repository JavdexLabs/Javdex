import type Database from 'better-sqlite3'
import type { MediaLibraryDetail } from '@shared/mediaLibraryTypes'
import { getDb } from './database'

export const ownerKey = (id: number) => `server.personalCover.${id}`
export const pendingKey = (videoId: number) => `server.pendingCover.${videoId}`
const localKey = (id: number) => `desktop.personalCover.${id}`

export function personalCoversEnabled(id: number): boolean {
  return !!getDb()
    .prepare("SELECT 1 FROM catalog_settings WHERE key=? AND value_json='true'")
    .get(localKey(id))
}

export function setPersonalCovers(db: Database.Database, id: number, enabled: boolean, deviceId?: string) {
  const put = db.prepare('INSERT OR REPLACE INTO catalog_settings(key,value_json,updated_at) VALUES(?,?,?)')
  if (!enabled) {
    db.prepare('DELETE FROM catalog_settings WHERE key IN (?,?)').run(localKey(id), ownerKey(id))
    db.prepare("DELETE FROM catalog_settings WHERE key GLOB 'server.pendingCover.*' AND value_json=?").run(
      String(id)
    )
  } else if (deviceId) {
    // Changing the owner preserves the existing backlog.
    put.run(ownerKey(id), JSON.stringify(deviceId), new Date().toISOString())
  } else {
    put.run(localKey(id), 'true', new Date().toISOString())
  }
}

export function remoteCoverDetail(library: MediaLibraryDetail, current?: string): MediaLibraryDetail {
  if (library.productionType !== 'personal') return library
  const db = getDb()
  const owner = db
    .prepare(
      `SELECT json_extract(s.value_json,'$') AS id, c.name
    FROM catalog_settings s LEFT JOIN catalog_writer_credentials c
    ON c.claim_id=json_extract(s.value_json,'$') AND c.superseded_at IS NULL
    WHERE s.key=?`
    )
    .get(ownerKey(library.id)) as { id: string; name: string | null } | undefined
  if (!owner) return { ...library, autoPersonalCover: false }
  const pending = db
    .prepare("SELECT count(*) FROM catalog_settings WHERE key GLOB 'server.pendingCover.*' AND value_json=?")
    .pluck()
    .get(String(library.id)) as number
  return {
    ...library,
    autoPersonalCover: true,
    personalCoverDevice: {
      name: owner.name || '原设备已失效',
      current: owner.id === current,
      pending
    }
  }
}
