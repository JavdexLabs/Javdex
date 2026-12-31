import { spawn } from 'node:child_process'
import type { Readable } from 'node:stream'
import { localModelProcessEnvironment, stopLocalModelProcess } from '../../services/localModels/processRunner'
import { checkAudioRead, subtitleAudioArgs } from './subtitleAudioDecoder'
import { maxSubtitlePcmBytes, parseAudioFrame, SubtitleAudioError, subtitleSampleRate as rate, timelineFromFrames, type AudioFrame } from './subtitleAudioTimeline'

type DecodedFrame = { pts: number; pcm: Buffer }

// Read exactly one frame at a time. Both pipes exert backpressure while the
// recognizer or translator is busy. Never buffer an entire movie on disk or in RAM.
async function* decodedFrames(audio: Readable, stats: Readable): AsyncGenerator<DecodedFrame> {
  const bytes = audio[Symbol.asyncIterator]()
  let pending: Buffer = Buffer.alloc(0)
  const take = async (size: number): Promise<Buffer> => {
    const parts: Buffer[] = []
    while (pending.length < size) {
      if (pending.length) { parts.push(pending); size -= pending.length }
      const part = await bytes.next()
      if (part.done) throw new SubtitleAudioError('incomplete')
      pending = part.value
    }
    const tail = pending.subarray(0, size)
    pending = pending.subarray(size)
    return parts.length ? Buffer.concat([...parts, tail]) : tail
  }
  // The pinned FFmpeg only muxes WAV. Bitexact output without metadata has a
  // 44-byte PCM header and unknown RIFF/data sizes on a non-seekable pipe.
  const header = await take(44)
  if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 16) !== 'WAVEfmt '
    || header.readUInt32LE(16) !== 16 || header.readUInt16LE(20) !== 1 || header.readUInt16LE(22) !== 1
    || header.readUInt32LE(24) !== rate || header.readUInt16LE(32) !== 2 || header.readUInt16LE(34) !== 16
    || header.toString('ascii', 36, 40) !== 'data') throw new SubtitleAudioError('extract')

  let text = '', offset = 0, expected: number | undefined
  for await (const part of stats) {
    text += part.toString('ascii')
    let end: number
    while ((end = text.indexOf('\n')) >= 0) {
      const frame = parseAudioFrame(text.slice(0, end).trimEnd(), offset)
      text = text.slice(end + 1)
      const size = (frame.until - offset) * 2
      if (size > maxSubtitlePcmBytes) throw new SubtitleAudioError('limit')
      // Normalize before dropping old frames. Both overlapping recognition
      // windows must pick exactly the same sample for a shared boundary.
      const pts: number = expected != null && Math.abs(frame.pts - expected) <= 1 ? expected : frame.pts
      expected = pts + size / 2
      offset = frame.until
      yield { pts, pcm: await take(size) }
    }
    if (text.length > 128) throw new SubtitleAudioError('timeline')
  }
  if (text.trim() || pending.length || !(await bytes.next()).done) throw new SubtitleAudioError('timeline')
}

export function openSubtitleAudioStream(executable: string, locator: string, index: number, origin: number, launch = spawn) {
  const child = launch(executable, ['-protocol_whitelist', 'file', ...subtitleAudioArgs(locator, index, origin, 'pipe:3'),
    '-map_metadata', '-1', '-fflags', '+bitexact', '-f', 'wav', 'pipe:1'], {
    windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe', 'pipe'], env: localModelProcessEnvironment()
  })
  let diagnostic = '', failed = false, eof = false, through = 0
  let buffered: DecodedFrame[] = []
  const stats = child.stdio[3] as Readable
  const frames = decodedFrames(child.stdout!, stats)
  const fail = (): void => { failed = true }
  child.once('error', fail)
  for (const pipe of [child.stdout!, child.stderr!, stats]) pipe.on('error', fail)
  child.stderr!.on('data', (data: Buffer) => {
    if (diagnostic.length <= 16 * 1024) diagnostic += data.toString()
  })
  const closed = new Promise<void>(resolve => child.once('close', code => { if (code !== 0) fail(); resolve() }))
  let closing: Promise<void> | undefined
  function close(): Promise<void> {
    if (closing) return closing
    buffered = []
    closing = stopLocalModelProcess(child)
    child.stdout!.destroy()
    stats.destroy()
    return closing
  }
  return {
    close,
    async read(from: number, until: number, signal: AbortSignal) {
      const active = AbortSignal.any([signal, AbortSignal.timeout(45000)])
      const abort = (): void => { void close() }
      active.throwIfAborted()
      active.addEventListener('abort', abort, { once: true })
      try {
        const first = Math.round((from - origin) * rate), last = Math.round((until - origin) * rate)
        buffered = buffered.filter(frame => frame.pts + frame.pcm.length / 2 > first)
        let bytes = buffered.reduce((sum, frame) => sum + frame.pcm.length, 0)
        while (!eof && through < last) {
          const next = await frames.next()
          active.throwIfAborted()
          if (next.done) { eof = true; await closed; break }
          const frame = next.value
          bytes += frame.pcm.length
          if (bytes > maxSubtitlePcmBytes || buffered.length >= 32768) throw new SubtitleAudioError('limit')
          through = Math.max(through, frame.pts + frame.pcm.length / 2)
          // A stray future timestamp must not certify all intervening chunks
          // as silence. Recheck a discontinuity outside this window by seek.
          if (through <= first || frame.pts >= last) throw new SubtitleAudioError('timeline')
          buffered.push(frame)
        }
        active.throwIfAborted()
        if (failed) throw new SubtitleAudioError('incomplete')
        const damaged = checkAudioRead(diagnostic)
        diagnostic = ''
        const rows: AudioFrame[] = [], parts: Buffer[] = []
        let offset = 0
        for (const { pts, pcm } of buffered) {
          if (pts >= last || pts + pcm.length / 2 <= first) continue
          parts.push(pcm)
          const end = offset + pcm.length / 2
          rows.push({ pts, offset, until: end })
          offset = end
        }
        const timeline = timelineFromFrames(rows, Buffer.concat(parts), until - origin)
        return { from: origin, timeline, damaged, through: origin + through / rate }
      } finally { active.removeEventListener('abort', abort) }
    }
  }
}
