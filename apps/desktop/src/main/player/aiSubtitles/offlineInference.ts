import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gpuMemoryFailure, LocalModelProcessFailure, runLocalModelProcess } from '../../services/localModels/processRunner'
import { cpuExecution, executionUsesGpu, reportLocalExecution, selectLocalExecution } from '../../services/localModels/runtimeAcceleration'
import type { AiRuntimePaths } from '../../services/localModels/runtimeInstaller'
import { createLocalTextInference, type LocalTextInferenceOptions } from '../../services/localModels/textInference'
import { localSubtitleTranslationPrompt } from '../../services/localModels/localTranslation'
import { createHaasRecognizer } from '../../services/localModels/haasInference'
import { parseWhisperCues, subtitleCue, type SubtitleCue } from './subtitleDocument'
import { createSubtitleAudioWindow } from './subtitleAudioWindow'
import { SubtitleAudioError } from './subtitleAudioTimeline'
import { StrmSubtitleSource, SubtitleStreamError } from './strmSubtitleSource'
import { probeSubtitleTracks, readAudio } from './subtitleProbe'
export { inspectSubtitleMedia } from './subtitleProbe'

export interface SubtitleAudioStream { index: number; identity: string; streamRevision?: string; duration?: number }
export { localModelProcessEnvironment } from '../../services/localModels/processRunner'
export function translationPrompt(japanese: string, context: string[] = []): string {
  return localSubtitleTranslationPrompt('qwen3', japanese, context)
}
export function createOfflineSubtitleInference(paths: AiRuntimePaths, workRoot: string, options: LocalTextInferenceOptions & {
  run?: typeof runLocalModelProcess
  strmInput?: boolean
  probeKey?: string
  duration?: number
  realtime?: boolean
} = {}) {
  let source: StrmSubtitleSource | undefined
  let current: string | undefined
  function media(locator: string) {
    if (options.strmInput && current !== locator) {
      source?.close()
      source = new StrmSubtitleSource(locator, options.realtime ? 'realtime' : 'background')
      current = locator
    }
    return source
  }
  const model = paths.translationModelId ?? 'qwen3'
  let audio = createSubtitleAudioWindow(options.duration, options.realtime)
  const translator = createLocalTextInference(paths, options)
  const threads = String(Math.max(1, Math.min(6, Math.floor(os.availableParallelism() / 2))))
  let recognitionCpuReason: string | undefined
  const run = options.run ?? runLocalModelProcess
  const ownedHaas = paths.recognitionModel === 'haas-ja-v1.0' && !paths.recognizeHaas ? createHaasRecognizer(paths, run) : undefined
  const haas = paths.recognitionModel === 'haas-ja-v1.0' ? paths.recognizeHaas ?? ownedHaas?.recognize : undefined
  return {
    translateText: translator.translateText,
    async probe(locator: string, expectedIndex: number, signal: AbortSignal): Promise<SubtitleAudioStream> {
      const { tracks, duration } = await probeSubtitleTracks(run, paths, locator, signal, media(locator), options.probeKey)
      const stream = tracks.find(track => track.index === expectedIndex)
      if (!stream) throw new Error('无法匹配当前播放音轨，请重新选择音轨')
      audio = createSubtitleAudioWindow(options.duration ?? duration, options.realtime, stream.range)
      return { index: expectedIndex, identity: stream.identity,
        ...(source && { streamRevision: source.revision, duration }) }
    },
    async recognize(locator: string, audioIndex: number, start: number, end: number, signal: AbortSignal): Promise<SubtitleCue[]> {
      if (!Number.isInteger(audioIndex) || audioIndex < 0 || !Number.isFinite(start) || !Number.isFinite(end)
        || start < 0 || end <= start || end - start > 30) throw new Error('音频识别区间无效')
      signal.throwIfAborted()
      options.log?.('识别开始', { model: haas ? 'Haas-ja-v1.0' : 'Kotoba', audioIndex, start, end })
      await fs.mkdir(workRoot, { recursive: true })
      const directory = await fs.mkdtemp(path.join(workRoot, 'chunk-'))
      const wav = path.join(directory, 'audio.wav'), output = path.join(directory, 'recognized')
      try {
        const timing = await audio.prepare(locator, audioIndex, start, end, wav, signal, async (from, seconds, maxBytes) => {
          // Some demuxers report truncated input on stderr but return exit code zero.
          let incomplete = false
          const stats = await readAudio(run, paths.ffmpeg, locator, input => ['-nostdin', '-v', 'error', '-ss', String(from), '-i', input,
            '-t', String(seconds), '-map', `0:${audioIndex}`, '-vn', '-sn', '-dn',
            '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le',
            '-stats_enc_pre', 'pipe:1', '-stats_enc_pre_fmt', '{pts} {tb} {samp} {sn}',
            '-fs', String(maxBytes + 1), '-y', wav], signal, 45000, media(locator), diagnostic => {
            incomplete = /premature|partial file|input\/output error|error during demuxing|error reading|connection (reset|timed out)|corrupt input packet|error submitting packet|error while decoding/i.test(diagnostic)
          })
          if (incomplete) throw new SubtitleAudioError('incomplete')
          return stats
        }).catch(error => {
          signal.throwIfAborted()
          if (error instanceof SubtitleStreamError || error instanceof SubtitleAudioError) throw error
          throw new SubtitleAudioError('extract')
        })
        if (timing.empty) return []
        const extractStart = timing.from
        if (haas) {
          const segments = await haas(wav, signal)
          options.log?.('识别原始响应', { start, end, extractStart, response: JSON.stringify(segments) })
          return segments.flatMap(segment => {
            const cue = subtitleCue(segment.text, segment.start, segment.end, timing, start, end)
            return cue ? [cue] : []
          })
        }
        const args = ['-m', paths.kotoba, '-f', wav, '-l', 'ja', '-ojf', '-of', output,
          '-t', threads, '-mc', '0', '--vad', '--vad-model', paths.vad]
        const execution = recognitionCpuReason ? cpuExecution(paths.whisper, 'recognition', paths.acceleration, recognitionCpuReason)
          : await selectLocalExecution(paths.whisper, paths.kotoba, 'recognition', paths.acceleration)
        let retry = false, diagnostic = ''
        try {
          await run(execution.executable, [...args, ...execution.args], { signal, timeoutMs: 240000,
            runtimeEnv: execution.env, diagnostic: value => { diagnostic = value } })
          options.nativeDiagnostic?.(diagnostic)
          retry = !reportLocalExecution(paths.acceleration, 'recognition', execution, diagnostic)
        } catch (cause) {
          if (signal.aborted || !executionUsesGpu(execution) || !(cause instanceof LocalModelProcessFailure) || !cause.gpuFailure) throw cause
          retry = true
        } finally { execution.release() }
        if (retry) {
          signal.throwIfAborted()
          recognitionCpuReason = gpuMemoryFailure(diagnostic) ? 'GPU 显存分配失败，已自动回退 CPU' : 'GPU 未启用或运行失败，已自动回退 CPU'
          const cpu = cpuExecution(paths.whisper, 'recognition', paths.acceleration, recognitionCpuReason)
          await run(cpu.executable, [...args, ...cpu.args], { signal, timeoutMs: 240000 })
        }
        if ((await fs.stat(`${output}.json`)).size > 4 * 1024 * 1024) throw new Error('日语识别结果超限')
        const raw = await fs.readFile(`${output}.json`, 'utf8')
        options.log?.('识别原始响应', { start, end, extractStart, response: raw })
        return parseWhisperCues(JSON.parse(raw), timing, start, end)
      } catch (error) {
        if (haas && signal.aborted) options.log?.('识别取消', { model: 'Haas-ja-v1.0', start, end })
        throw error
      } finally { await fs.rm(directory, { recursive: true, force: true }) }
    },
    async translate(cues: SubtitleCue[], signal: AbortSignal, updated: (cues: SubtitleCue[]) => Promise<void>): Promise<SubtitleCue[]> {
      if (!cues.length) return []
      await translator.ready(signal)
      const result = structuredClone(cues)
      for (let index = 0; index < result.length; index++) {
        signal.throwIfAborted()
        if (result[index].chinese) continue
        options.log?.('翻译字幕区间', { start: result[index].start, end: result[index].end })
        result[index].chinese = await translator.translateContent(localSubtitleTranslationPrompt(model, result[index].japanese,
          result.slice(Math.max(0, index - 2), index).map(cue => cue.japanese)), signal, 768)
        await updated(structuredClone(result))
      }
      return result
    },
    async close(): Promise<void> {
      audio.clear()
      source?.close()
      source = undefined
      current = undefined
      await Promise.all([translator.close(), ownedHaas?.close()])
    }
  }
}
