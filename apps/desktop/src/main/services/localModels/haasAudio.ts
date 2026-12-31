const sampleRate = 16000
const sampleBytes = 2
const paddingSeconds = 0.3
const silenceSeconds = 0.5
const longestRegionSeconds = 15
export const haasPcmSeconds = (pcm: Buffer): number => pcm.length / sampleBytes / sampleRate

export const haasVadOptions = ['--threshold', '0.5', '--min-silence-duration-ms', '500',
  '--speech-pad-ms', '0', '--max-speech-duration-s', String(longestRegionSeconds - paddingSeconds - paddingSeconds)]

/** FFmpeg writes PCM16 mono WAV with optional RIFF chunks before the samples. */
export function readMonoPcm(wav: Buffer): Buffer {
  const invalid = () => new Error('语音识别需要 16 kHz 单声道 PCM 音频')
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw invalid()
  let pcmFormat = false
  for (let offset = 12; offset + 8 <= wav.length;) {
    const type = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4), data = offset + 8
    if (size > wav.length - data) throw invalid()
    if (type === 'fmt ') {
      pcmFormat = size >= 16 && wav.readUInt16LE(data) === 1 && wav.readUInt16LE(data + 2) === 1
        && wav.readUInt32LE(data + 4) === sampleRate && wav.readUInt16LE(data + 12) === sampleBytes && wav.readUInt16LE(data + 14) === 16
    } else if (type === 'data') {
      if (!pcmFormat || size % sampleBytes !== 0) throw invalid()
      return wav.subarray(data, data + size)
    }
    offset = data + size + (size % 2)
  }
  throw invalid()
}

export function haasSpeechRegions(raw: string, pcm: Buffer): Array<{ offset: number; audio: Buffer }> {
  const value = JSON.parse(raw)
  const duration = haasPcmSeconds(pcm)
  const regions: Array<{ start: number; end: number }> = value?.regions
  if (!Array.isArray(regions) || regions.length > 1000 || regions.some((region, index) =>
    !Number.isFinite(region?.start) || !Number.isFinite(region?.end) || region.start < 0 || region.end <= region.start
    || region.end > duration + 1 / sampleRate || index > 0 && region.start < regions[index - 1].end)) {
    throw new Error('Haas 语音区间无效')
  }
  // speech.cpp 0.12.0 RegionCut. Detect with no padding and a 14.4 s cap,
  // then add up to 300 ms on both sides to match asr --vad's 15 s regions.
  const sample = (time: number): number => Math.min(pcm.length / sampleBytes, Math.round(time * sampleRate))
  let previousEnd = 0
  return regions.map((region, index) => {
    const next = regions[index + 1]
    const gap = next ? next.start - region.end : Infinity
    const first = sample(Math.max(region.start - paddingSeconds, previousEnd))
    previousEnd = Math.min(duration, region.end + Math.min(paddingSeconds, gap < silenceSeconds ? gap / 2 : Infinity))
    return { offset: first / sampleRate, audio: pcm.subarray(first * sampleBytes, sample(previousEnd) * sampleBytes) }
  })
}
