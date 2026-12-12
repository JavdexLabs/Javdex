import type { PlaybackPlan } from '@shared/playbackVersions'
import { getDb } from '@library/db/database'
import { savePlaybackPlan } from '@library/db/playbackVersions'
import { resolvePersonalFiles } from '@library/scan/personalFiles'
import { maintenanceTaskGate } from '@library/scan/maintenanceTaskGate'

export function organizeVideo(input: PlaybackPlan) {
  return maintenanceTaskGate.runSync('resource-maintenance', () => savePlaybackPlan(getDb(), input))
}

export function reviewPersonalFiles(input: unknown) {
  return maintenanceTaskGate.runSync('resource-maintenance', () => resolvePersonalFiles(input))
}
