import type { NativePlaybackState } from './nativePlayback'

// Request ids are private to a single playback host. Consume the image before
// recording any state snapshot, diagnostics or renderer observations.
export function createLiveCoverFrames() {
  let sequence = 0
  let pending: { id: number; note?: (seconds: number) => void; finish: (pixels?: Buffer) => void } | undefined
  return {
    request(send: (args: string[]) => void, note?: (seconds: number) => void): Promise<Buffer> {
      if (pending) return Promise.reject(new Error('正在截取画面'))
      return new Promise((resolve, reject) => {
        const id = ++sequence
        const finish = (pixels?: Buffer): void => {
          clearTimeout(timer)
          pending = undefined
          if (pixels?.length) resolve(pixels)
          else reject(new Error('无法读取当前画面，请确认视频已加载且为普通 SDR 视频'))
        }
        const timer = setTimeout(finish, 8000)
        pending = { id, note, finish }
        try { send([note ? 'javdex-note' : 'javdex-cover', String(id)]) } catch { finish() }
      })
    },
    consume(state: NativePlaybackState): void {
      const reply = state as NativePlaybackState & { coverId?: number; coverSeconds?: number; coverPixels?: Uint8Array | string }
      const { coverId, coverSeconds, coverPixels } = reply
      if (coverId == null) return
      delete reply.coverId
      delete reply.coverSeconds
      delete reply.coverPixels
      if (pending?.id !== coverId) return
      if (coverSeconds != null && Number.isFinite(coverSeconds) && coverSeconds >= 0) pending.note?.(coverSeconds)
      const limit = 4 + 1920 * 1920 * 4
      if (typeof coverPixels === 'string' && coverPixels.length <= 2 * limit) pending.finish(Buffer.from(coverPixels, 'hex'))
      else if (coverPixels instanceof Uint8Array && coverPixels.length <= limit) pending.finish(Buffer.from(coverPixels))
      else pending.finish()
    },
    cancel(): void { pending?.finish() }
  }
}
