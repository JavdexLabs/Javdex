import { SubtitleStreamError } from './strmSubtitleSource'
import { SubtitleAudioError } from './subtitleAudioTimeline'
import type { SubtitleChunk } from './subtitleCache'
import { SUBTITLE_CHUNK_SECONDS, type SubtitleCue } from './subtitleDocument'

interface Dependencies {
  /** Only durable tasks can report gaps, export the rest and retry just the missing chunks. */
  allowPartialAudio?: boolean
  read(index: number): Promise<SubtitleChunk | null>
  write(chunk: SubtitleChunk): Promise<void>
  recognize(start: number, end: number, signal: AbortSignal): Promise<SubtitleCue[]>
  translate(cues: SubtitleCue[], signal: AbortSignal, updated: (cues: SubtitleCue[]) => Promise<void>): Promise<SubtitleCue[]>
  changed(state: SubtitleSchedulerState): void
}
export interface SubtitleSchedulerState {
  finished: boolean
  phase: 'recognizing' | 'translating' | 'ready' | 'error'
  activeStart: number | null
  recognizedSeconds: number
  translatedSeconds: number
  recognizedUntil: number | null
  translatedUntil: number | null
  error: string | null
  missingAudio?: number[]
  cues: SubtitleCue[]
}

function chunkTime(seconds: number): string {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
}

function chunkInterval(index: number, duration: number): string {
  const start = index * SUBTITLE_CHUNK_SECONDS
  return `${chunkTime(start)}–${chunkTime(Math.ceil(Math.min(duration, start + SUBTITLE_CHUNK_SECONDS)))}`
}

export function missingAudioWarning(indices: number[], duration: number): string {
  const intervals = indices.slice(0, 3).map(index => chunkInterval(index, duration)).join('、')
  return `有 ${indices.length} 段音频未能提取（${intervals}${indices.length > 3 ? '等' : ''}），其余字幕可用。`
}

/** Exactly one inference task. A seek changes priority and invalidates publication from the old task. */
export function createSubtitleScheduler(duration: number, deps: Dependencies, translate = true) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 604800) throw new Error('影片时长暂不可用')
  const count = Math.ceil(duration / SUBTITLE_CHUNK_SECONDS)
  const chunks = new Map<number, SubtitleChunk>()
  const attempted = new Set<number>()
  const missingAudio = new Set<number>()
  let position = 0, stopped = true, loop: Promise<void> | null = null
  let active: { index: number; controller: AbortController } | null = null
  let error: string | null = null
  let streamFailed = false
  let phase: SubtitleSchedulerState['phase'] = 'ready'
  const currentIndex = (): number => Math.min(count - 1, Math.max(0, Math.floor(position / SUBTITLE_CHUNK_SECONDS)))
  const coverageUntil = (translated: boolean): number | null => {
    let until: number | null = null
    for (let index = currentIndex(); index < count; index++) {
      const chunk = chunks.get(index)
      if (!chunk) break
      if (translated && !chunk.translated) {
        // Partial translation is published in cue order. Do not bridge an untranslated gap.
        for (const cue of chunk.cues) {
          if (!cue.chinese) break
          until = Math.min(duration, (index + 1) * SUBTITLE_CHUNK_SECONDS, cue.end)
        }
        break
      }
      // A completed silent chunk still covers its whole time range.
      until = Math.min(duration, (index + 1) * SUBTITLE_CHUNK_SECONDS)
    }
    return until
  }
  const publish = (value: SubtitleSchedulerState['phase']): void => {
    if (stopped) return
    const finished = streamFailed || attempted.size === count
    const seconds = (index: number): number => Math.min(SUBTITLE_CHUNK_SECONDS, duration - index * SUBTITLE_CHUNK_SECONDS)
    const translated = [...chunks.values()].filter(chunk => chunk.translated)
    const completed = translate ? translated.length : chunks.size
    // Never publish an empty file for failed reads, or downgrade stream, model or persistence errors.
    const partial = finished && !streamFailed && missingAudio.size > 0 && completed + missingAudio.size === count
      && [...chunks.values()].some(chunk => chunk.cues.length)
    phase = partial ? 'ready' : finished && error ? 'error' : value
    deps.changed({ finished, phase, activeStart: active ? active.index * SUBTITLE_CHUNK_SECONDS : null,
      ...(partial && { missingAudio: [...missingAudio].sort((a, b) => a - b) }),
      error: partial ? null : error && finished ? `${error}。已完成 ${completed}/${count} 段，已生成字幕保留，播放不受影响` : error,
      recognizedSeconds: [...chunks.keys()].reduce((sum, index) => sum + seconds(index), 0),
      translatedSeconds: translated.reduce((sum, chunk) => sum + seconds(chunk.index), 0),
      recognizedUntil: coverageUntil(false), translatedUntil: coverageUntil(true),
      cues: [...chunks.values()].flatMap(chunk => chunk.cues) })
  }
  const next = (): number | null => {
    if (streamFailed) return null
    const current = currentIndex()
    for (let offset = 0; offset < count; offset++) {
      const index = (current + offset) % count
      if (!attempted.has(index)) return index
    }
    return null
  }
  async function run(): Promise<void> {
    while (!stopped) {
      const index = next()
      if (index === null) { active = null; publish(error ? 'error' : 'ready'); return }
      const task = { index, controller: new AbortController() }
      active = task
      const signal = task.controller.signal
      const start = index * SUBTITLE_CHUNK_SECONDS, end = Math.min(duration, start + SUBTITLE_CHUNK_SECONDS)
      let stage = '读取字幕缓存'
      try {
        let chunk = chunks.get(index) ?? await deps.read(index)
        signal.throwIfAborted()
        if (!chunk) {
          publish('recognizing')
          stage = '语音识别'
          chunk = { index, translated: false, cues: await deps.recognize(start, end, signal) }
          signal.throwIfAborted()
          stage = '保存字幕分段'
          await deps.write(chunk)
        }
        signal.throwIfAborted(); chunks.set(index, chunk)
        if (translate && !chunk.translated) {
          publish('translating')
          stage = '字幕翻译'
          const cues = await deps.translate(chunk.cues, signal, async cues => {
            signal.throwIfAborted()
            const partial = { index, translated: false, cues }
            stage = '保存字幕分段'
            await deps.write(partial)
            stage = '字幕翻译'
            signal.throwIfAborted(); chunks.set(index, partial); publish('translating')
          })
          signal.throwIfAborted()
          chunk = { index, translated: true, cues }
          stage = '保存字幕分段'
          await deps.write(chunk)
          signal.throwIfAborted(); chunks.set(index, chunk)
        }
        attempted.add(index); publish('ready')
      } catch (cause) {
        if (!signal.aborted && !stopped) {
          const interval = chunkInterval(index, duration)
          if (cause instanceof SubtitleStreamError) {
            // A stream-wide failure would otherwise repeat on every remaining 30-second chunk.
            streamFailed = true
            error = `${interval} ${cause.message}`
            active = null
            publish('error')
            return
          }
          // Keep the first failed interval. Raw model and filesystem errors can expose private paths.
          if (deps.allowPartialAudio && cause instanceof SubtitleAudioError) missingAudio.add(index)
          const reason = cause instanceof SubtitleAudioError ? cause.message : `${stage}失败`
          error ??= `${interval} ${reason}`
          attempted.add(index); publish('error')
        }
      } finally { if (active === task) active = null }
    }
  }
  function kick(): void {
    if (stopped || loop || next() === null) return
    loop = run().finally(() => { loop = null; if (!stopped && next() !== null) kick() })
  }
  return {
    start(): void { stopped = false; kick() },
    position(value: number): void {
      if (!Number.isFinite(value)) return
      const jumped = Math.abs(value - position) > 5
      const previousIndex = currentIndex()
      position = Math.max(0, Math.min(duration, value))
      const current = currentIndex()
      // Normal clock progression must not repeatedly cancel useful read-ahead work.
      if (active && !attempted.has(current) && active.index !== current && (jumped || Math.abs(active.index - current) > 2)) active.controller.abort()
      if (previousIndex !== current) publish(phase)
      kick()
    },
    retry(): void {
      streamFailed = false
      missingAudio.clear()
      error = null
      for (const index of attempted) {
        const chunk = chunks.get(index)
        if (!chunk || (translate && !chunk.translated)) attempted.delete(index)
      }
      kick()
    },
    stop(): Promise<void> { stopped = true; active?.controller.abort(); return loop ?? Promise.resolve() }
  }
}
