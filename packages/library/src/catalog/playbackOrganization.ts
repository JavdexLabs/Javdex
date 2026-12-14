import { resolutionQuality, type PlaybackPlan } from '@shared/playbackVersions'
import type { ManageOperationInput } from '@shared/manage/inputs'
import { canPlayBuiltinResource } from '@shared/videoResourceLinks'
import type { VideoResource } from '@shared/videoTypes'
import { resourceLocatorRevision } from './catalogPlay'
import { getDb } from '@library/db/database'
import { fillMissingQuality, savePlaybackPlan } from '@library/db/playbackVersions'
import { maintenanceTaskGate } from '@library/scan/maintenanceTaskGate'

export function organizeVideo(input: PlaybackPlan) {
  return maintenanceTaskGate.runSync('resource-maintenance', () => savePlaybackPlan(getDb(), input))
}

// Both catalog hosts check V in the enclosing mutation transaction.
export function fillMissingResourceQuality(input: ManageOperationInput<'videos.fillMissingResourceQuality'>): boolean {
  return maintenanceTaskGate.runSync('resource-maintenance', () => {
    const db = getDb()
    const { libraryId, videoId, resourceId, locatorRevision, width, height } = input
    if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 65535)) return false
    const resource = db.prepare(`
      SELECT r.* FROM video_resources r
      JOIN library_video_memberships m ON m.library_id=r.library_id AND m.video_id=r.video_id
      JOIN media_libraries l ON l.id=m.library_id
      WHERE r.library_id=? AND r.video_id=? AND r.id=? AND r.is_missing=0 AND l.status='active'
    `).get(libraryId, videoId, resourceId) as VideoResource | undefined
    if (!resource || !canPlayBuiltinResource(resource) || resourceLocatorRevision(resource) !== locatorRevision) return false
    if (!fillMissingQuality(db, resource, resolutionQuality(width, height))) return false
    db.prepare('UPDATE videos SET revision=revision+1 WHERE id=?').run(videoId)
    return true
  })
}
