import type { ResolutionProbeCommand, VideoResolution } from '@shared/desktop/playback'
import type { createPlaybackSourceResolver, PlaybackSource } from './playbackSource'
import { createCoverPickerClient } from './coverPickerClient'

interface Probe {
  id: string
  decoder?: Pick<ReturnType<typeof createCoverPickerClient>, 'close' | 'resolution'>
  source?: PlaybackSource
}

// Only one disposable reader at a time. Never open or seek the active player.
export function createResolutionProbe(
  resolver: ReturnType<typeof createPlaybackSourceResolver>,
  open: (file: string, mode: 'picker' | 'streamProbe') => NonNullable<Probe['decoder']> = createCoverPickerClient
) {
  let current: Probe | undefined
  function dispose(): void {
    const job = current
    current = undefined
    job?.decoder?.close()
    if (job?.source) resolver.release(job.source)
  }

  async function run(command: ResolutionProbeCommand): Promise<VideoResolution | null> {
    if (command.action === 'cancel') {
      if (current?.id === command.id) dispose()
      return null
    }
    dispose()
    const job: Probe = { id: command.id }
    current = job
    try {
      const source = await resolver.resolve(command.target, 'resolution', () => {
        if (current === job) dispose()
      })
      if (current !== job) {
        resolver.release(source)
        return null
      }
      job.source = source
      job.decoder = open(source.locator, source.mode === 'strm' || source.mode === 'direct' ? 'streamProbe' : 'picker')
      const dimensions = await job.decoder.resolution()
      if (current !== job) return null
      await resolver.validate(source, 'resolution')
      return current === job ? dimensions : null
    } catch {
      // Never expose a native error containing a local path, signed URL or playback grant.
      return null
    } finally {
      if (current === job) dispose()
    }
  }
  return { run, dispose }
}
