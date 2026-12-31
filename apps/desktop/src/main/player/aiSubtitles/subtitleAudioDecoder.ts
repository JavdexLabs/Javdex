import { SubtitleAudioError, subtitleSampleRate } from './subtitleAudioTimeline'

/** Seeking to zero can discard initial packets. Let a fresh demuxer start naturally. */
export function subtitleAudioArgs(input: string, index: number, from: number, stats: string, seconds?: number): string[] {
  return ['-nostdin', '-v', 'error', ...(from > 0 ? ['-ss', String(from)] : []), '-i', input,
    ...(seconds == null ? [] : ['-t', String(seconds)]), '-map', `0:${index}`, '-vn', '-sn', '-dn',
    '-ar', String(subtitleSampleRate), '-ac', '1', '-c:a', 'pcm_s16le',
    '-stats_enc_pre', stats, '-stats_enc_pre_fmt', '{pts} {tb} {samp} {sn}']
}

// A decoder can reject packets at a seek, then deliver the entire requested
// interval. Use actual sample coverage to assess loss, never a packet count.
// I/O, demux and resource failures cannot establish a successful read.
export function checkAudioRead(diagnostic: string): boolean {
  if (!diagnostic) return false
  if (diagnostic.length > 16 * 1024 || /premature|partial file|input\/output error|error during demuxing|error reading|connection (reset|timed out)|corrupt input packet|packet corrupt|out of memory|permission denied|\[(?:https?|tcp|tls) @/i.test(diagnostic)) {
    throw new SubtitleAudioError('incomplete')
  }
  return /error submitting packet|error while decoding|invalid data found/i.test(diagnostic)
}
