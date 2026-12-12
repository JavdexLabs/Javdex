import path from 'node:path'

// Only playbackBridge issues these opaque, session-bound loopback handles.
// An arbitrary network URL, including a direct server grant, is never decoder input.
export function isCoverPlaybackHandle(value: string): boolean {
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[0-9a-f]{64}\/(?:[\w.!~*'()-]|%[\dA-Fa-f]{2})+$/.test(value)
}

export function isPersonalCoverSource(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !value.includes('\0') &&
    (path.isAbsolute(value) || isCoverPlaybackHandle(value))
  )
}
