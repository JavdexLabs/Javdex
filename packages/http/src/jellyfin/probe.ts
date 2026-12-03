import type { FileHandle } from 'node:fs/promises'
import type { IGetToken, IReadChunkOptions } from 'strtok3/core'
import { openVerifiedFile, type FileIdentity } from '../http'

const probeLimit = 8 * 1024 * 1024
const probeTimeoutMs = 3_000
const codecs: Record<string, string> = {
  avc1: 'h264', avc3: 'h264', 'mpeg4/iso/avc': 'h264',
  hev1: 'hevc', hvc1: 'hevc', 'mpegh/iso/hevc': 'hevc',
  av01: 'av1', vp09: 'vp9',
  mp4a: 'aac', 'mpeg-4/aac': 'aac', 'aac lc': 'aac',
  'ac-3': 'ac3', 'ec-3': 'eac3',
  's_text/utf8': 'subrip', 's_text/ass': 'ass'
}

const videoCodecs = new Set(['h264', 'hevc', 'av1', 'vp8', 'vp9'])

async function readMetadata(handle: FileHandle, file: string, identity: FileIdentity, signal: AbortSignal) {
  const [{ AbstractTokenizer, EndOfStreamError }, { parseFromTokenizer }] = await Promise.all([
    import('strtok3/core'), import('music-metadata')
  ])
  class DescriptorTokenizer extends AbstractTokenizer {
    readonly fileInfo = { size: identity.size, path: file }
    private budget = probeLimit
    private calls = 8192
    constructor() { super() }
    supportsRandomAccess(): boolean { return true }
    setPosition(position: number): void { this.position = position }
    private checkBudget(length: number): void {
      signal.throwIfAborted()
      if (!Number.isSafeInteger(length) || length < 0 || length > this.budget || this.calls <= 0) {
        throw new Error('Media metadata budget exceeded')
      }
    }
    override async readToken<Value>(token: IGetToken<Value>, position?: number): Promise<Value> {
      this.checkBudget(token.len)
      return super.readToken(token, position)
    }
    override async peekToken<Value>(token: IGetToken<Value>, position?: number): Promise<Value> {
      this.checkBudget(token.len)
      return super.peekToken(token, position)
    }
    async readBuffer(buffer: Uint8Array, options?: IReadChunkOptions): Promise<number> {
      const { position } = this.normalizeOptions(buffer, options)
      const bytes = await this.peekBuffer(buffer, options)
      this.position = position + bytes
      return bytes
    }
    async peekBuffer(buffer: Uint8Array, options?: IReadChunkOptions): Promise<number> {
      const { length, position, mayBeLess } = this.normalizeOptions(buffer, options)
      this.checkBudget(length)
      this.budget -= length
      this.calls--
      const { bytesRead } = await handle.read(buffer, 0, length, position)
      if (!mayBeLess && bytesRead < length) throw new EndOfStreamError()
      return bytesRead
    }
  }

  const { format } = await parseFromTokenizer(new DescriptorTokenizer(), { skipCovers: true, mkvUseIndex: true })
  const streams = format.trackInfo.flatMap((track, index) => {
    const name = track.codecName?.toLowerCase().replace(/^<|>$/g, '')
    const codec = name && (codecs[name] ?? (/^[a-z0-9]{1,12}$/.test(name) ? name : undefined))
    // The MP4 parser reports the sample-entry codec without a track type for video.
    const type = track.type === 1 || (codec && videoCodecs.has(codec)) ? 'Video'
      : track.type === 2 ? 'Audio' : track.type === 17 ? 'Subtitle' : undefined
    if (!type) return []
    return [{
      Type: type, Index: index, Codec: codec, Language: track.language, IsDefault: track.flagDefault ?? false,
      IsExternal: false, Width: track.video?.pixelWidth, Height: track.video?.pixelHeight,
      Channels: track.audio?.channels, SampleRate: track.audio?.samplingFrequency
    }]
  })
  return { duration: format.duration, streams }
}

export async function probeJellyfinMedia(file: string, identity: FileIdentity, signal: AbortSignal) {
  signal.throwIfAborted()
  const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(probeTimeoutMs)])
  const handle = await openVerifiedFile(file, identity)
  try {
    probeSignal.throwIfAborted()
    return await readMetadata(handle, file, identity, probeSignal)
  } catch {
    signal.throwIfAborted()
    // Direct play is still possible when the track metadata can't be read within the probe budget.
    return { duration: undefined, streams: [] }
  } finally {
    await handle.close()
  }
}
