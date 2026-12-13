import path from 'node:path'

export function normalizeSubtitlePath(file: string, platform = process.platform): string {
  const resolved = path.resolve(file)
  return platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function externalSubtitleTrackIds(trackList: string | undefined, filename: string, platform = process.platform): number[] {
  try {
    const tracks: unknown = JSON.parse(trackList ?? '[]')
    if (!Array.isArray(tracks)) return []
    const key = normalizeSubtitlePath(filename, platform)
    return tracks.flatMap(track => track?.type === 'sub' && Number.isSafeInteger(track.id) && track.id !== Number.MAX_SAFE_INTEGER
      && typeof track['external-filename'] === 'string' && normalizeSubtitlePath(track['external-filename'], platform) === key ? [track.id] : [])
  } catch { return [] }
}

export { inspectSubtitleOutput, inspectSubtitleOutputs, publishSubtitleFile, subtitleOutputPath } from '@library/sidecarSubtitles'
