import { createHash } from 'node:crypto'
import { runLocalModelProcess } from '../../services/localModels/processRunner'
import type { AiRuntimePaths } from '../../services/localModels/runtimeInstaller'
import type { PlaybackSource } from '../playbackSource'
import type { AudioTrackRange } from './subtitleAudioWindow'
import { withStrmSubtitleInput } from './strmSubtitleInput'
import { StrmSubtitleSource, streamError, SubtitleStreamTimeout } from './strmSubtitleSource'

// Only the loopback proxy may open external URLs. Never follow references in playlists.
const strmInputOptions = ['-protocol_whitelist', 'http,tcp', '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,mpegts,mpeg,flv']

export async function readAudio(run: typeof runLocalModelProcess, executable: string, locator: string, args: (input: string) => string[],
  signal: AbortSignal, timeoutMs: number, source?: StrmSubtitleSource, diagnostic?: (value: string) => void): Promise<string> {
  if (!source) {
    try { return await run(executable, args(locator), { signal, timeoutMs, diagnostic }) }
    catch (error) {
      // Remote catalog grants also use network windows, without the STRM proxy.
      if (/^https?:\/\//i.test(locator)) {
        const failure = streamError(error, signal)
        if (failure instanceof SubtitleStreamTimeout) throw failure
      }
      throw error
    }
  }
  const active = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  const output = await withStrmSubtitleInput(source, active, input =>
    run(executable, [...strmInputOptions, ...args(input)], { signal: active, timeoutMs, diagnostic }))
  // Stop speculative loopback reads before checking weakly identified media again.
  await source.verify(active)
  return output
}

export function subtitleProbeKey(source: PlaybackSource, anchorRevision?: string): string | undefined {
  if (source.mode === 'remote' && !source.coverFileRevision && !anchorRevision) return undefined
  return createHash('sha256').update(JSON.stringify([source.identityKey, source.mode, source.resumeKey,
    source.revision, source.fileIdentity, source.coverFileRevision, anchorRevision,
    source.mode === 'strm' || source.mode === 'direct' ? source.locator : null])).digest('hex')
}

interface AudioTrack { index: number; label: string; language: string; identity: string; range?: AudioTrackRange }
interface Probe { duration: number; tracks: AudioTrack[] }
const recent = new Map<string, { expires: number; result: Probe }>()

export async function probeSubtitleTracks(run: typeof runLocalModelProcess, paths: AiRuntimePaths, locator: string,
  signal: AbortSignal, source?: StrmSubtitleSource, key?: string): Promise<Probe> {
  signal.throwIfAborted()
  await source?.check(signal)
  signal.throwIfAborted()
  const id = key && JSON.stringify([key, paths.ffprobe, source?.revision])
  const cached = id ? recent.get(id) : undefined
  if (cached && cached.expires > Date.now()) return cached.result

  const raw = await readAudio(run, paths.ffprobe, locator, input => ['-v', 'error', '-show_entries',
    'format=duration,start_time:stream=index,codec_type,codec_name,channels,start_time,duration:stream_tags=language,title', '-of', 'json', input], signal, 30000, source)
  signal.throwIfAborted()
  const value = JSON.parse(raw)
  const duration = Number(value.format?.duration)
  const tracks: AudioTrack[] = []
  for (const s of Array.isArray(value.streams) ? value.streams : []) {
    if (s.codec_type !== 'audio' || !Number.isInteger(s.index)) continue
    // Additional timing metadata must not change the identity of existing checkpoints.
    const { start_time, duration: streamDuration, ...identity } = s
    const start = start_time == null ? 0 : Number(start_time) - Number(value.format?.start_time ?? 0)
    const end = start + Number(streamDuration)
    tracks.push({ index: s.index, label: `音轨 ${s.index + 1} · ${s.tags?.title || s.tags?.language || '未知语言'}`,
      ...(Number.isFinite(end) && end > start && { range: { start, end } }),
      language: s.tags?.language?.trim().toLowerCase() ?? '', identity: JSON.stringify(source ? [identity, source.revision] : identity) })
  }
  const result = { duration, tracks }
  // Keep only small successful probes. No grant handles or signed locators in stored keys.
  if (id && tracks.length && duration > 0 && duration <= 604800 && raw.length <= 32768) {
    const now = Date.now()
    for (const [k, entry] of recent) if (entry.expires <= now) recent.delete(k)
    if (recent.size >= 128) recent.delete(recent.keys().next().value!)
    recent.set(id, { result, expires: now + 60000 })
  }
  return result
}

export async function inspectSubtitleMedia(paths: AiRuntimePaths, locator: string, signal: AbortSignal, strmInput?: boolean, key?: string) {
  const source = strmInput ? new StrmSubtitleSource(locator) : undefined
  try {
    const { duration, tracks } = await probeSubtitleTracks(runLocalModelProcess, paths, locator, signal, source, key)
    if (!Number.isFinite(duration) || duration <= 0 || duration > 604800) throw new Error('无法读取有效的影片时长')
    if (!tracks.length) throw new Error('影片没有可识别的音轨')
    return { duration, ...(source && { streamRevision: source.revision }), audio: tracks.map(({ index, label, language }) => ({ index, label, language })) }
  } finally { source?.close() }
}
