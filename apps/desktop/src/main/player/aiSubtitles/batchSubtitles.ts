import path from 'node:path'
import { createHash } from 'node:crypto'
import type { BatchSubtitleItem, BatchSubtitlePreview, BatchSubtitleResult, SubtitleOutput } from '@shared/desktop/subtitleTasks'
import type { CatalogBackend } from '../../application/catalogBackend'
import type { AiRuntimePaths } from '../../services/localModels/runtimeInstaller'
import { playbackCatalogKey, type createPlaybackSourceResolver, type PlaybackSource } from '../playbackSource'
import type { PlaybackTarget } from '@shared/desktop/playback'
import { streamAccess } from '../streamAccess'
import { inspectSubtitleMedia, subtitleProbeKey } from './subtitleProbe'
import { inspectSubtitleOutputs } from './subtitleFiles'
import { isHttpStrmResource } from '@shared/videoResourceLinks'
import type { SubtitleStorage } from './subtitleStorage'
import type { SubtitleTasks } from './subtitleTasks'

interface Dependencies {
  backend: CatalogBackend
  resolver: ReturnType<typeof createPlaybackSourceResolver>
  queue: Pick<SubtitleTasks, 'matchingJobs' | 'enqueueBatchItem'>
  paths(): AiRuntimePaths
  acquire(): Promise<() => void>
  inspectMedia?: typeof inspectSubtitleMedia
  storage?: Pick<SubtitleStorage, 'inspect'>
}
const digest = (value: string): string => createHash('sha256').update(value).digest('hex')
const reason = (error: unknown): string => error instanceof Error ? error.message : '读取影片失败'

export function suggestedSubtitleAudio(audio: BatchSubtitlePreview['audio']): number | null {
  if (audio.length === 1) return audio[0].index
  const japanese = audio.filter(track => /^(ja|jpn)(-|$)/i.test(track.language))
  return japanese.length === 1 ? japanese[0].index : null
}

export function createBatchSubtitles({ backend, resolver, queue, paths, acquire, inspectMedia = inspectSubtitleMedia, storage }: Dependencies) {
  const name = (source: PlaybackSource): string => source.mediaName || path.basename(source.locator) || source.title
  const inspect = async (source: PlaybackSource, signal?: AbortSignal) => storage?.inspect(source, signal)
    ?? { files: await inspectSubtitleOutputs(source.locator), anchorRevision: undefined }
  const signature = (source: PlaybackSource, anchorRevision?: string, streamRevision?: string): string =>
    anchorRevision || streamRevision ? digest(JSON.stringify([source.resumeKey, anchorRevision, streamRevision])) : source.resumeKey
  function context(): string {
    const runtime = paths()
    return digest(JSON.stringify([playbackCatalogKey(backend), runtime.asrVersion ?? runtime.kotoba, runtime.translationVersion ?? runtime.translationModel]))
  }
  function validateContext(expected: string): void {
    if (expected !== context()) throw new Error('资料库或模型已切换，请重新检查所选影片')
  }
  async function identify(expected: string, target: PlaybackTarget): Promise<PlaybackSource> {
    validateContext(expected)
    const source = await resolver.resolve(target, 'metadata')
    validateContext(expected)
    return source
  }
  // A cancelled dialog can still have one IPC in flight. Bound ffprobe across dialogs too.
  let pending = Promise.resolve()
  function withMedia<T>(source: PlaybackSource, expected: string, anchorRevision: string | undefined, onInspected: (media: Awaited<ReturnType<typeof inspectSubtitleMedia>>) => Promise<T> | T, signal?: AbortSignal) {
    const inspectOnce = async (active: AbortSignal) => {
      active.throwIfAborted()
      validateContext(expected)
      const release = await acquire()
      let media: PlaybackSource | undefined
      try {
        active.throwIfAborted()
        validateContext(expected)
        media = await resolver.resolve(source.target)
        if (media.resumeKey !== source.resumeKey) throw new Error('影片资源已变化，请重新检查')
        const info = await inspectMedia(paths(), media.locator, AbortSignal.any([active, AbortSignal.timeout(35000)]),
          media.mode === 'strm', subtitleProbeKey(media, anchorRevision))
        active.throwIfAborted()
        await resolver.validate(source)
        validateContext(expected)
        active.throwIfAborted()
        return await onInspected(info)
      } finally { if (media) resolver.release(media); release() }
    }
    const serialized = (active: AbortSignal) => {
      const next = pending.then(() => inspectOnce(active))
      pending = next.then(() => {}, () => {})
      return next
    }
    // Wait outside the probe queue and runtime lease. Only previews may restart, never an enqueue.
    return signal && source.mode === 'strm' ? streamAccess.onIdle(signal, serialized)
      : serialized(signal ?? new AbortController().signal)
  }
  async function readVideo(libraryId: number, videoId: number) {
    const video = await backend.queries.getVideo({ scope: { kind: 'library', libraryId }, videoId })
    if (!video || video.id !== videoId) throw new Error('影片已移出此媒体库')
    const label = video.code.trim() || video.title?.trim() || `影片 #${videoId}`
    return { video, label }
  }
  return {
    async start(): Promise<string> {
      const release = await acquire()
      try { return context() } finally { release() }
    },
    async preview(expected: string, libraryId: number, videoId: number, resourceId: number | null, signal = new AbortController().signal): Promise<BatchSubtitlePreview> {
      validateContext(expected)
      const row: BatchSubtitlePreview = { videoId, code: `影片 #${videoId}`, resources: [], resourceId: null,
        signature: '', audio: [], suggestedAudio: null, existingFiles: {}, jobs: [] }
      try {
        const { video, label } = await readVideo(libraryId, videoId)
        row.code = label
        const sources = new Map<number, PlaybackSource>()
        for (const resource of video.resources) {
          signal.throwIfAborted()
          if (resource.library_id !== libraryId || (resource.kind !== 'local' && !isHttpStrmResource(resource))) continue
          const option: BatchSubtitlePreview['resources'][number] = { id: resource.id, name: path.basename(resource.display_locator), primary: Boolean(resource.is_primary) }
          try {
            const source = await identify(expected, { libraryId, videoId, resourceId: resource.id })
            option.name = name(source)
            sources.set(resource.id, source)
          } catch (cause) { option.error = reason(cause) }
          row.resources.push(option)
        }
        const allowed = row.resources.filter(resource => !resource.error)
        const chosen = resourceId ?? allowed.find(resource => resource.primary)?.id ?? (allowed.length === 1 ? allowed[0].id : null)
        const source = chosen == null ? null : sources.get(chosen)
        if (!allowed.length) throw new Error(row.resources[0]?.error ?? '没有可生成字幕的视频或 STRM 资源')
        if (resourceId != null && !source) throw new Error('所选文件已不可用，请重新选择')
        if (source) {
          row.resourceId = source.target.resourceId
          const state = await inspect(source, signal)
          const media = await withMedia(source, expected, state.anchorRevision, info => info, signal)
          signal.throwIfAborted()
          row.signature = signature(source, state.anchorRevision, media.streamRevision)
          row.existingFiles = state.files
          row.jobs = await queue.matchingJobs(source, media.streamRevision)
          row.audio = media.audio
          row.suggestedAudio = suggestedSubtitleAudio(row.audio)
        }
      } catch (cause) { signal.throwIfAborted(); row.error = reason(cause) }
      validateContext(expected)
      return row
    },
    async submit(expected: string, libraryId: number, output: SubtitleOutput, items: BatchSubtitleItem[]): Promise<BatchSubtitleResult[]> {
      const results: BatchSubtitleResult[] = []
      for (const item of items) {
        const { videoId, resourceId } = item
        try {
          const source = await identify(expected, { libraryId, videoId, resourceId })
          const state = await inspect(source)
          if (source.mode !== 'strm' && signature(source, state.anchorRevision) !== item.signature) throw new Error('影片文件已变化，请重新检查')
          const file = state.files[output]
          if (item.replaceRevision && item.replaceRevision !== file?.revision) throw new Error('原字幕已变化，请重新检查')
          if (file && (!file.revision || (!item.replaceRevision && item.existingPolicy !== 'overwrite'))) {
            results.push({ videoId, outcome: 'skipped', message: file.revision ? '同种 AI 字幕已存在' : '同名位置不是可替换的普通文件' })
            continue
          }
          const { label } = await readVideo(libraryId, videoId)
          const { outcome, message } = await withMedia(source, expected, state.anchorRevision, media => {
            if (signature(source, state.anchorRevision, media.streamRevision) !== item.signature) throw new Error('影片文件已变化，请重新检查')
            if (!media.audio.some(track => track.index === item.audioIndex)) throw new Error('所选音轨已变化，请重新检查')
            const filename = name(source)
            const title = label === filename ? label : `${label} · ${filename}`
            return queue.enqueueBatchItem(source, item.audioIndex, media.duration, output, {
              title, streamRevision: media.streamRevision, resumeId: item.resumeId, replaceRevision: item.replaceRevision, anchorRevision: state.anchorRevision, existingPolicy: item.existingPolicy
            })
          })
          results.push({ videoId, outcome, message })
        } catch (cause) { results.push({ videoId, outcome: 'failed', message: reason(cause) }) }
      }
      return results
    }
  }
}
