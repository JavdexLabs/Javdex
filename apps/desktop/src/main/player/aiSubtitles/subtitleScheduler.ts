import type { SubtitleTaskView } from '@shared/desktop/subtitleTasks'
import { SubtitleRangeError, SubtitleStreamError } from './strmSubtitleSource'
import { SubtitleAudioError, type SubtitleAudioQuality } from './subtitleAudioTimeline'
import type { SubtitleChunk } from './subtitleCache'
import { SUBTITLE_CHUNK_SECONDS, type SubtitleCue } from './subtitleDocument'
import { chunkInterval, emptySubtitleGaps, SubtitleTranslationUnavailable, type SubtitleGaps } from './subtitleGaps'

interface Dependencies {
  /** Durable jobs can publish a usable file and repair individual gaps later. */
  durable?: boolean
  read(index: number): Promise<SubtitleChunk | null>
  write(chunk: SubtitleChunk): Promise<void>
  recognize(start: number, end: number, signal: AbortSignal, reportQuality: (quality: SubtitleAudioQuality) => void): Promise<SubtitleCue[]>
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
  gaps?: SubtitleGaps
  estimatedSegments?: number
  recovery?: SubtitleTaskView['recovery']
  cues: SubtitleCue[]
}

interface Failure { stage: keyof SubtitleGaps; reason: string }
const stages = { read: '读取字幕缓存', recognition: '语音识别', translation: '字幕翻译' } as const
class CheckpointWriteError extends Error {}
const maxRangeFailures = 3

function reuseTranslations(previous: SubtitleChunk, cues: SubtitleCue[]): SubtitleCue[] {
  // A complete reread can add missing speech. Keep the translation of an
  // unchanged line without assigning it to a different occurrence of the text.
  const key = (cue: SubtitleCue) => JSON.stringify([cue.start, cue.end, cue.japanese])
  const known = new Map(previous.cues.filter(cue => cue.chinese).map(cue => [key(cue), cue.chinese]))
  return cues.map(cue => {
    const chinese = known.get(key(cue))
    return chinese ? { ...cue, chinese } : cue
  })
}

/** Finish the first pass before repairing gaps. Never make playback wait for a failed chunk. */
export function createSubtitleScheduler(duration: number, deps: Dependencies, translate = true) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 604800) throw new Error('影片时长暂不可用')
  const count = Math.ceil(duration / SUBTITLE_CHUNK_SECONDS)
  const chunks = new Map<number, SubtitleChunk>()
  const attempted = new Set<number>()
  const failures = new Map<number, Failure>()
  let position = 0, stopped = true, loop: Promise<void> | null = null
  let active: { index: number; controller: AbortController } | null = null
  let fatal: string | null = null, finished = false, repairing = false, rangeFailures = 0
  let translatorFailures = 0
  let phase: SubtitleSchedulerState['phase'] = 'ready'
  const currentIndex = (): number => Math.min(count - 1, Math.max(0, Math.floor(position / SUBTITLE_CHUNK_SECONDS)))
  const stopsSource = (cause: SubtitleStreamError): boolean => !(cause instanceof SubtitleRangeError)
    || rangeFailures >= maxRangeFailures && !repairing && attempted.size + 1 < count
  const coverageUntil = (translated: boolean): number | null => {
    let until: number | null = null
    for (let index = currentIndex(); index < count; index++) {
      const chunk = chunks.get(index)
      if (!chunk || chunk.audioQuality === 'partial') break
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
    const seconds = (index: number): number => Math.min(SUBTITLE_CHUNK_SECONDS, duration - index * SUBTITLE_CHUNK_SECONDS)
    const all = [...chunks.values()]
    const cues = all.flatMap(chunk => chunk.cues)
    const recognized = all.filter(chunk => chunk.audioQuality !== 'partial')
    const translated = recognized.filter(chunk => chunk.translated)
    const completed = translate ? translated.length : recognized.length
    let error: string | null = null, gaps: SubtitleGaps | undefined
    if (finished && (fatal || failures.size)) {
      const indices = [...failures.keys()].sort((a, b) => a - b)
      if (!fatal && deps.durable && cues.length) {
        gaps = emptySubtitleGaps()
        for (const index of indices) {
          const chunk = chunks.get(index)
          if (chunk?.audioQuality === 'partial') gaps.incomplete.push(index)
          if (chunk && translate && !chunk.translated) gaps.translation.push(index)
          if (!chunk) gaps[failures.get(index)!.stage].push(index)
        }
      } else {
        const summary = failures.size === count ? `全部 ${count} 段未完成` : `${failures.size} 段未完成`
        const reason = fatal ?? `${summary}，首个区间 ${chunkInterval(indices[0], duration)} ${failures.get(indices[0])!.reason}`
        error = `${reason}。已完成 ${completed}/${count} 段${cues.length ? '，已生成字幕保留' : ''}`
      }
    }
    const estimatedSegments = all.filter(chunk => chunk.audioQuality === 'estimated' && chunk.cues.length).length
    const recovery = !finished && failures.size ? {
      checked: repairing ? count : attempted.size, total: count,
      pending: repairing ? count - attempted.size : failures.size, repairing
    } : undefined
    phase = error ? 'error' : value
    deps.changed({ finished, phase, activeStart: active ? active.index * SUBTITLE_CHUNK_SECONDS : null,
      ...(gaps && { gaps }), ...(estimatedSegments && { estimatedSegments }), ...(recovery && { recovery }), error,
      recognizedSeconds: recognized.reduce((sum, chunk) => sum + seconds(chunk.index), 0),
      translatedSeconds: translated.reduce((sum, chunk) => sum + seconds(chunk.index), 0),
      recognizedUntil: coverageUntil(false), translatedUntil: coverageUntil(true), cues })
  }
  const next = (): number | null => {
    if (fatal) return null
    const current = currentIndex()
    // Use the last request in the outage budget to check a different part
    // of the movie. A damaged region may cover several adjacent chunks.
    const probe = deps.durable && !repairing && rangeFailures === maxRangeFailures - 1
    for (let offset = 0; offset < count; offset++) {
      const index = (current + (probe ? count - 1 - offset : offset)) % count
      if (!attempted.has(index)) return index
    }
    return null
  }
  async function run(): Promise<void> {
    while (!stopped) {
      const index = next()
      if (index === null) {
        // Retry a transient fault once after the other segments, but do not
        // repeat a whole movie when every read has already failed.
        if (!fatal && deps.durable && !repairing && failures.size && (chunks.size || count === 1)) {
          repairing = true
          translatorFailures = 0
          if (rangeFailures < maxRangeFailures) rangeFailures = 0
          for (const failed of failures.keys()) attempted.delete(failed)
          continue
        }
        finished = true
        active = null
        publish('ready')
        return
      }
      const task = { index, controller: new AbortController() }
      active = task
      const signal = task.controller.signal
      const start = index * SUBTITLE_CHUNK_SECONDS, end = Math.min(duration, start + SUBTITLE_CHUNK_SECONDS)
      let stage: keyof typeof stages = 'read'
      const checkpoint = async (value: SubtitleChunk): Promise<void> => {
        try { await deps.write(value) }
        catch { throw new CheckpointWriteError() }
        signal.throwIfAborted()
        chunks.set(index, value)
      }
      try {
        let chunk = chunks.get(index) ?? await deps.read(index)
        signal.throwIfAborted()
        if (chunk) chunks.set(index, chunk)
        if ((!chunk || chunk.audioQuality === 'partial') && rangeFailures < maxRangeFailures) {
          publish('recognizing')
          stage = 'recognition'
          let audioQuality: SubtitleAudioQuality | undefined
          let recognized: SubtitleCue[] = []
          try {
            recognized = await deps.recognize(start, end, signal, quality => { audioQuality = quality })
            signal.throwIfAborted()
            rangeFailures = 0
          } catch (cause) {
            signal.throwIfAborted()
            if (cause instanceof SubtitleRangeError) rangeFailures++
            // A failed range still counts against the outage budget. It
            // cannot prevent translation of an already verified excerpt.
            if (!chunk || cause instanceof SubtitleStreamError && stopsSource(cause)) throw cause
          }
          // Never record missing audio as successful silence or discard a
          // previous usable excerpt in favour of a second damaged read.
          if (!chunk && audioQuality === 'partial' && !recognized.length) throw new SubtitleAudioError('incomplete')
          if (!chunk || (audioQuality !== 'partial' && recognized.length)) {
            const cues = chunk && translate ? reuseTranslations(chunk, recognized) : recognized
            const translated = translate && cues.every(cue => !!cue.chinese?.trim())
            chunk = { index, translated, cues, ...(audioQuality && { audioQuality }) }
            await checkpoint(chunk)
          }
        }
        // During recovery the remaining reads are already known gaps. Stop
        // requesting ranges on outage, but keep translating available text.
        if (!chunk) { attempted.add(index); continue }
        // Bound repeated engine startup/response timeouts. Finish recognition
        // first, then give the engine another chance in the recovery pass.
        if (translate && !chunk.translated && (!chunk.cues.length || translatorFailures < 2)) {
          publish('translating')
          stage = 'translation'
          const original = chunk
          const cues = !chunk.cues.length ? [] : await deps.translate(chunk.cues, signal, async cues => {
            signal.throwIfAborted()
            await checkpoint({ ...original, translated: false, cues })
            publish('translating')
          })
          signal.throwIfAborted()
          if (cues.length) translatorFailures = 0
          if (cues.length !== original.cues.length) throw new Error('字幕翻译不完整')
          chunk = { ...original, translated: cues.every(cue => !!cue.chinese?.trim()), cues }
          await checkpoint(chunk)
        }
        if (chunk.audioQuality === 'partial') failures.set(index, { stage: 'incomplete', reason: '音频提取不完整' })
        else if (translate && !chunk.translated) failures.set(index, { stage: 'translation', reason: '字幕翻译失败' })
        else failures.delete(index)
        attempted.add(index)
      } catch (cause) {
        if (!signal.aborted && !stopped) {
          // Access, revision and persistence failures apply to the entire job.
          // Never expose private paths or signed URLs from model/OS exceptions.
          if (cause instanceof SubtitleStreamError && stopsSource(cause)) {
            fatal = `${chunkInterval(index, duration)} ${cause.message}`
          } else if (stage === 'read' || cause instanceof CheckpointWriteError) {
            const operation = stage === 'read' ? stages.read : '保存字幕分段'
            fatal = `${chunkInterval(index, duration)} ${operation}失败，请检查磁盘空间及权限`
          } else {
            if (cause instanceof SubtitleTranslationUnavailable) translatorFailures++
            const audio = cause instanceof SubtitleAudioError || cause instanceof SubtitleRangeError
            failures.set(index, { stage: audio ? 'audio' : stage, reason: audio ? cause.message : `${stages[stage]}失败` })
            attempted.add(index)
          }
        }
      } finally { if (active === task) active = null }
    }
  }
  function kick(): void {
    if (stopped || loop || finished) return
    loop = run().finally(() => { loop = null; if (!stopped && !finished && next() !== null) kick() })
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
      if (!finished) return
      fatal = null
      finished = repairing = false
      rangeFailures = translatorFailures = 0
      for (const index of failures.keys()) attempted.delete(index)
      failures.clear()
      kick()
    },
    stop(): Promise<void> { stopped = true; active?.controller.abort(); return loop ?? Promise.resolve() }
  }
}
