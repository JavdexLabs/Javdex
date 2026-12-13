import type { PlaybackPlan } from '@shared/playbackVersions'
import { getDb } from '@library/db/database'
import { savePlaybackPlan } from '@library/db/playbackVersions'
import { maintenanceTaskGate } from '@library/scan/maintenanceTaskGate'

export function organizeVideo(input: PlaybackPlan) {
  return maintenanceTaskGate.runSync('resource-maintenance', () => savePlaybackPlan(getDb(), input))
}
