import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { PlaybackTarget } from '@shared/desktop/playback'
import type { BatchSubtitleItem, BatchSubtitleResult, SubtitleOutput, SubtitleOutputs, SubtitleTaskView, SubtitleTasksSnapshot } from '@shared/desktop/subtitleTasks'
import { canApplySubtitleBulkOperation, MAX_SUBTITLE_TASKS, type SubtitleBulkOperation } from '@shared/desktop/subtitleTasks'
import { isStructuredError } from '@shared/protocol/errors'
import type { PlaybackSource } from '../playbackSource'
import { playbackTargetSchema } from '../playbackSchemas'
import { atomicWrite } from '../../utils/atomicWrite'
import type { AiRuntimePaths } from '../../services/localModels/runtimeInstaller'
import { readStreamRevision } from './strmSubtitleSource'
import { subtitleProbeKey } from './subtitleProbe'
import { createOfflineSubtitleInference } from './offlineInference'
import { createSubtitleCache, subtitleCacheKey } from './subtitleCache'
import { createSubtitleScheduler, type SubtitleSchedulerState } from './subtitleScheduler'
import { addsSubtitleGaps, emptySubtitleGaps, subtitleGapWarning } from './subtitleGaps'
import { renderSubtitleAss, renderSubtitleSrt, SUBTITLE_CHUNK_SECONDS, type SubtitleCue } from './subtitleDocument'
import { inspectSubtitleOutput, inspectSubtitleOutputs, normalizeSubtitlePath as normalized, publishSubtitleFile, subtitleOutputPath } from './subtitleFiles'
import type { SubtitleStorage } from './subtitleStorage'

const changedStream = '视频流内容已变化，请重新检查音轨并创建新任务'
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024
const indices = z.array(z.number().int().nonnegative()).max(604800 / SUBTITLE_CHUNK_SECONDS)
const jobSchema = z.object({
  id: z.string().uuid(), title: z.string(), target: playbackTargetSchema,
  resourceKey: z.string(), fileIdentity: z.string().optional(), revision: z.string(),
  streamRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  anchorRevision: z.string().optional(), remoteOutputName: z.string().optional(), remote: z.literal(true).optional(),
  audioIndex: z.number().int().nonnegative(), output: z.enum(['bilingual', 'japanese']),
  asrVersion: z.string(), translationVersion: z.string(), duration: z.number().positive().max(604800),
  status: z.enum(['queued', 'running', 'paused', 'failed', 'saving', 'awaiting-save', 'partial', 'completed', 'cancelled'])
    .transform(status => status === 'cancelled' ? 'paused' as const : status),
  recognizedSeconds: z.number().nonnegative(), translatedSeconds: z.number().nonnegative(), error: z.string().nullable(),
  missingAudio: indices.nonempty().optional(), // Saved by earlier versions.
  gaps: z.object({ audio: indices, recognition: indices, incomplete: indices, translation: indices }).strict().optional(),
  estimatedSegments: z.number().int().positive().optional(),
  outputPath: z.string().nullable(), outputHash: z.string().nullable(), cacheKey: z.string().nullable(),
  outputRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  replaceRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  existingPolicy: z.enum(['skip', 'overwrite']).optional(), skippedExisting: z.literal(true).optional(),
  saveConflict: z.object({ name: z.string(), revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional()
}).strict()
type Job = z.infer<typeof jobSchema>
const isSaved = (job: Job): boolean => job.status === 'completed' || job.status === 'partial'
const canExport = (job: Job): boolean => isSaved(job) || job.status === 'awaiting-save'
function recordSave(job: Job): void {
  // Saving another copy of an accepted result preserves the user's decision.
  job.status = job.gaps && job.status !== 'completed' ? 'partial' : 'completed'
  job.error = null
}
type BatchOptions = Pick<BatchSubtitleItem, 'resumeId' | 'replaceRevision' | 'existingPolicy'> & { title: string; anchorRevision?: string; streamRevision?: string }
class SubtitleTargetChanged extends Error {
  constructor(readonly file: SubtitleOutputs[SubtitleOutput]) {
    super(!file ? '原字幕已移除，请重试保存' : file.revision ? '原字幕已变化，请重新确认保存方式' : '同名路径不是普通文件，请另存字幕')
  }
}

interface Dependencies {
  root: string
  cacheRoot: string
  resolve(target: PlaybackTarget, purpose?: 'media' | 'metadata'): Promise<PlaybackSource>
  release?(source: PlaybackSource): void
  validate(source: PlaybackSource): Promise<void>
  storage?: SubtitleStorage
  runtime: { installed(): Promise<boolean>; paths(): AiRuntimePaths }
  acquireRuntime(): Promise<() => void>
  inference?: typeof createOfflineSubtitleInference
  saved?(source: PlaybackSource, filename: string): void
  deleted?(filename: string, jobs: string[]): Promise<void>
}
const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
async function matchesOutput(filename: string, digest: string): Promise<boolean> {
  const content = createHash('sha256')
  for await (const bytes of createReadStream(filename)) content.update(bytes)
  return content.digest('hex') === digest
}
const message = (error: unknown): string => error instanceof Error || isStructuredError(error) ? error.message : '字幕任务失败'
function saveFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT') return '字幕保存失败，目标磁盘空间不足，请清理后重试或另存'
  if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') return '字幕保存失败，请检查目录写入权限或另存'
  if (code === 'EBUSY') return '字幕保存失败，文件正在使用，请稍后重试或另存'
  if ((error as NodeJS.ErrnoException)?.path) return '字幕保存失败，请检查目标目录或另存'
  return message(error)
}
const modelIdentity = (paths: AiRuntimePaths): [string, string] => [paths.asrVersion ?? paths.kotoba, paths.translationVersion ?? paths.translationModel]

/** One device queue. Persist resource identities and checkpoints, and resolve media anew. */
export function createSubtitleTasks(deps: Dependencies) {
  const manifest = path.join(deps.root, 'tasks.json')
  const listeners = new Set<() => void>()
  const results = new Map<string, SubtitleCue[]>()
  const progress = new Map<string, SubtitleSchedulerState>()
  // An earlier playback request cannot resume a task paused during subtitle discovery or STRM probing.
  const lastPause = new WeakMap<Job, number>()
  let pauseRevision = 0
  let jobs: Job[] = [], error: string | null = null, closed = false
  let writes = Promise.resolve(), mutation = Promise.resolve()
  let outputMutation = Promise.resolve()
  let active: { job: Job; controller: AbortController; run: ReturnType<typeof createSubtitleScheduler> | null } | null = null
  let loop: Promise<void> | null = null
  let playing = false, priority: string | null = null, position = 0
  const ready = (async () => {
    try {
      const stat = await fs.stat(manifest)
      if (stat.size > MAX_MANIFEST_BYTES) throw new Error('字幕任务清单过大')
      const parsed = z.object({ version: z.literal(1), jobs: z.array(jobSchema).max(MAX_SUBTITLE_TASKS) }).strict().parse(JSON.parse(await fs.readFile(manifest, 'utf8')))
      jobs = parsed.jobs.map(job => {
        if (job.missingAudio) {
          job.gaps = { ...emptySubtitleGaps(), audio: job.missingAudio }
          delete job.missingAudio
        }
        return ['queued', 'running', 'saving'].includes(job.status)
          ? { ...job, status: 'paused', error: '应用已退出，请继续任务' } : job
      })
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') error = '字幕任务清单无法读取，已保留原文件，请检查存储或恢复备份'
    }
    if (!error) {
      try {
        for (const job of jobs) {
          // Older versions only recorded the link error, including on shares that report
          // ENOTSUP even when a file already exists. Inspect the actual file once.
          if (job.status === 'awaiting-save' && job.outputPath && !job.existingPolicy) {
            const file = await inspectSubtitleOutput(job.outputPath).catch(() => undefined)
            if (file?.revision && file.revision !== job.replaceRevision) {
              job.saveConflict = { name: file.name, revision: file.revision }
              delete job.replaceRevision
              job.error = null
            } else if (file !== undefined && job.saveConflict) {
              delete job.saveConflict
              job.error = new SubtitleTargetChanged(file ?? undefined).message
            } else if (file === null && job.error?.includes('ENOTSUP:')) {
              job.error = '上次保存时目录不支持硬链接，请重试保存。'
            }
          }
          const root = path.resolve(deps.root), directory = path.resolve(root, job.id, 'work')
          if (path.dirname(path.dirname(directory)) !== root) throw new Error('字幕任务目录无效')
          await fs.rm(directory, { recursive: true, force: true })
        }
      } catch { error = '字幕临时音频无法清理，请检查任务目录权限后重新启动' }
    }
  })()
  const notify = (): void => { for (const listener of listeners) listener() }
  const persist = (body = JSON.stringify({ version: 1, jobs })): Promise<void> => {
    const pending = writes.then(() => {
      if (Buffer.byteLength(body) > MAX_MANIFEST_BYTES) throw new Error('字幕任务清单过大')
      return atomicWrite(manifest, body)
    })
    writes = pending.catch(() => { error = '字幕任务状态无法保存，请检查磁盘空间及权限'; active?.controller.abort(); notify() })
    return pending
  }
  const view = (job: Job): SubtitleTaskView => ({ id: job.id, title: job.title, target: job.target, audioIndex: job.audioIndex,
    output: job.output, status: job.status, duration: job.duration, recognizedSeconds: job.recognizedSeconds,
    translatedSeconds: job.translatedSeconds, error: job.error,
    ...(job.status === 'running' && progress.get(job.id)?.recovery && { recovery: progress.get(job.id)?.recovery }),
    ...(job.gaps && !job.skippedExisting && canExport(job) && { audioWarning: subtitleGapWarning(job.gaps, job.duration) }),
    ...(job.estimatedSegments && !job.skippedExisting && canExport(job) && { estimatedSegments: job.estimatedSegments }),
    outputName: job.outputPath ? path.basename(job.outputPath) : job.remoteOutputName ?? null,
    ...(job.skippedExisting ? { skippedExisting: true, canDeleteOutput: false } : {}),
    ...(job.saveConflict ? { saveConflict: job.saveConflict } : {}),
    ...(job.remote && !job.outputPath ? { canDeleteOutput: false } : {}) })
  const requireJob = (id: string): Job => {
    const job = jobs.find(job => job.id === id)
    if (!job) throw new Error('字幕任务不存在')
    return job
  }
  const checkpointRoot = (job: Job): string => path.join(deps.root, job.id, 'chunks')
  // Background saves and user actions can touch the same sidecar. Keep
  // publication, deletion and the corresponding ownership change together.
  function mutateOutput(operation: () => Promise<void>): Promise<void> {
    const next = outputMutation.then(operation)
    outputMutation = next.catch(() => {})
    return next
  }
  async function deleteFile(filename: string, remove: () => Promise<void>): Promise<void> {
    await ready
    const affected: string[] = []
    await mutateOutput(async () => {
      if (closed) throw new Error('字幕任务服务已关闭')
      await remove()
      const key = normalized(filename)
      for (const job of jobs) {
        if (!job.outputHash || !job.outputPath || normalized(job.outputPath) !== key) continue
        job.outputPath = null; job.outputHash = null; delete job.outputRevision
        job.status = 'awaiting-save'
        job.error = '已删除生成文件，中间结果保留'
        affected.push(job.id)
      }
    })
    try {
      if (affected.length) { await persist(); notify() }
    } finally { await deps.deleted?.(filename, affected) }
  }
  async function deleteRemoteFile(source: PlaybackSource, name: string, remove: () => Promise<void>): Promise<string[]> {
    await ready
    const ids: string[] = []
    await mutateOutput(async () => {
      if (closed) throw new Error('字幕任务服务已关闭')
      await remove()
      const affected = jobs.filter(job => job.resourceKey === source.resumeKey && job.remoteOutputName === name && isSaved(job))
      for (const job of affected) {
        delete job.remoteOutputName
        job.status = 'awaiting-save'
        job.error = '已删除生成文件，中间结果保留'
        ids.push(job.id)
      }
      if (affected.length) { await persist(); notify() }
    })
    return ids
  }
  async function resolve(job: Job, purpose?: 'media' | 'metadata'): Promise<PlaybackSource> {
    const source = await deps.resolve(job.target, purpose)
    if (source.resumeKey !== job.resourceKey || source.fileIdentity !== job.fileIdentity || source.revision !== job.revision) {
      deps.release?.(source)
      throw new Error('影片资源或资料库已变化，请为当前资源重新创建任务')
    }
    return source
  }
  async function inspect(source: PlaybackSource, signal?: AbortSignal) {
    return deps.storage?.inspect(source, signal) ?? { anchor: source.locator, files: await inspectSubtitleOutputs(source.locator), anchorRevision: undefined }
  }
  async function checkedOutput(job: Job, source: PlaybackSource, signal?: AbortSignal) {
    await deps.validate(source)
    const result = await inspect(source, signal)
    if (job.anchorRevision !== result.anchorRevision) throw new Error('影片或 STRM 文件已变化，生成结果可另存')
    return result
  }
  async function loadCues(job: Job): Promise<SubtitleCue[]> {
    if (results.has(job.id)) return results.get(job.id)!
    const readyToSave = canExport(job) || job.status === 'saving'
    const invalid = new Error('任务中间结果缺失或已失效，请补齐或重新生成。已保存的字幕文件保留')
    if (!job.cacheKey) {
      if (readyToSave) throw invalid
      return []
    }
    const cache = createSubtitleCache(checkpointRoot(job), job.cacheKey, true, job.translationVersion)
    const cues: SubtitleCue[] = []
    const missing = new Set([...(job.gaps?.audio ?? []), ...(job.gaps?.recognition ?? [])])
    const untranslated = new Set(job.gaps?.translation)
    const incomplete = new Set(job.gaps?.incomplete)
    for (let index = 0; index < Math.ceil(job.duration / SUBTITLE_CHUNK_SECONDS); index++) {
      if (missing.has(index)) continue
      const chunk = await cache.read(index)
      if (readyToSave && (!chunk
        || chunk.audioQuality === 'partial' && !incomplete.has(index)
        || job.output === 'bilingual' && !chunk.translated && !untranslated.has(index))) throw invalid
      if (chunk) cues.push(...chunk.cues)
    }
    if (readyToSave && job.gaps && !cues.length) throw invalid
    results.set(job.id, cues)
    return cues
  }
  async function validateStream(job: Job, source: PlaybackSource, signal?: AbortSignal): Promise<void> {
    if (source.mode !== 'strm') return
    if (!job.streamRevision) throw new Error('旧任务缺少视频流版本，请另存结果或重新生成')
    const revision = await readStreamRevision(source.locator, signal ?? AbortSignal.timeout(30000))
    if (revision !== job.streamRevision) throw new Error(changedStream)
  }
  async function save(job: Job, selected?: { filename: string; replace: boolean; srt?: boolean }, signal?: AbortSignal,
    replaceRevision = job.replaceRevision): Promise<void> {
    const cues = await loadCues(job)
    const body = selected?.srt ? renderSubtitleSrt(cues, job.output) : renderSubtitleAss(cues, job.output)
    const source = selected && (job.remote || job.anchorRevision) ? undefined : await resolve(job, 'metadata')
    if (!selected && !source) throw new Error('缺少字幕保存资源')
    if (!selected && source) await validateStream(job, source, signal)
    const destination = !selected && source ? await checkedOutput(job, source, signal) : undefined
    // Batch consent is for this resource's automatic output only. Re-read the current
    // regular file's revision before publishing, including after pause or restart.
    if (destination && job.existingPolicy === 'overwrite') replaceRevision = destination.files[job.output]?.revision ?? undefined
    // The server compares bytes before checking for a conflict. After a lost reply,
    // an identical retry can complete without granting a new replacement revision.
    if (destination && destination.files[job.output]?.revision !== replaceRevision &&
      (destination.anchor || !destination.files[job.output]?.revision)) {
      throw new SubtitleTargetChanged(destination.files[job.output])
    }
    if (source && destination && !destination.anchor && deps.storage && job.anchorRevision) {
      await mutateOutput(async () => {
        const publication = await deps.storage!.publishRemote(source, job.output, job.anchorRevision!, body, replaceRevision, signal)
        for (const other of jobs) {
          if (other !== job && other.resourceKey === job.resourceKey && other.output === job.output) delete other.remoteOutputName
        }
        delete job.replaceRevision
        delete job.existingPolicy
        delete job.saveConflict
        job.remoteOutputName = publication.name; recordSave(job)
        await persist(); notify(); deps.saved?.(source, publication.name)
      })
      return
    }
    const filename = selected?.filename ?? job.outputPath ?? subtitleOutputPath(destination!.anchor!, job.output)
    if ((source?.mode === 'local' && normalized(filename) === normalized(source.locator)) ||
      path.extname(filename).toLowerCase() !== (selected?.srt ? '.srt' : '.ass'))
      throw new Error('请选择正确扩展名的字幕文件，不能覆盖影片资源')
    // Only record ownership after this task publishes the file. Matching
    // contents alone do not prove that a pre-existing subtitle belongs to it.
    const replace = selected ? selected.replace : replaceRevision ?? false
    if (typeof replace === 'string' && normalized(filename) !== normalized(subtitleOutputPath(destination!.anchor!, job.output))) {
      throw new Error('字幕保存位置已变化，请重新选择文件')
    }
    await mutateOutput(async () => {
      await publishSubtitleFile(filename, body, replace, async () => {
        signal?.throwIfAborted()
        if (source && destination) await checkedOutput(job, source, signal)
        else if (source?.mode === 'local') await deps.validate(source)
      })
      if (selected?.srt) return
      // An older task must not delete a newer publication, even if the text is identical.
      for (const other of jobs) {
        if (other !== job && other.outputHash && other.outputPath && normalized(other.outputPath) === normalized(filename)) {
          other.outputHash = null; other.outputPath = null; delete other.outputRevision
        }
      }
      delete job.replaceRevision
      delete job.existingPolicy
      delete job.skippedExisting
      delete job.saveConflict
      delete job.remoteOutputName
      // Capture the final file after publication and temporary hard-link cleanup.
      // A failed stat must not grant permission to replace a future file.
      job.outputRevision = (await inspectSubtitleOutput(filename).catch(() => null))?.revision ?? undefined
      job.outputPath = filename; job.outputHash = hash(body); recordSave(job)
    })
    if (selected?.srt) return
    await persist(); notify()
    if (source) deps.saved?.(source, filename)
  }
  async function saveGenerated(job: Job, signal?: AbortSignal, revision = job.replaceRevision, retryRace = true): Promise<void> {
    const background = job.status === 'saving'
    try {
      await save(job, undefined, signal, revision)
    } catch (cause) {
      if (isSaved(job)) throw cause
      let failure = cause
      const code = (cause as NodeJS.ErrnoException)?.code
      const uncertain = code === 'RECOVERY_REQUIRED'
      const conflict = code === 'EEXIST' || code === 'VERSION_CONFLICT' || code === 'ESTALE'
      if (job.existingPolicy === 'overwrite') {
        if (conflict && retryRace && !job.remote) return saveGenerated(job, signal, revision, false)
        if (conflict && job.remote) delete job.existingPolicy
        if (conflict) failure = new Error('字幕文件正在变化，请稍后重试保存')
      } else if (!uncertain && !(cause instanceof SubtitleTargetChanged) && (conflict || revision)) {
        // Another writer may have changed the file between inspection and publication.
        const current = await resolve(job, 'metadata').then(source => checkedOutput(job, source, signal)).catch(() => null)
        if (current && current.files[job.output]?.revision !== revision) failure = new SubtitleTargetChanged(current.files[job.output])
      }
      const previous = job.saveConflict?.revision
      job.status = 'awaiting-save'
      job.error = !job.remote ? saveFailure(failure)
        : uncertain ? '字幕已生成，保存结果待核对。请恢复原共享后重试或另存。若目标文件不完整，请先核对并移走。'
          : '字幕已生成，未保存到影片目录。' + saveFailure(failure)
      if (uncertain) {
        delete job.existingPolicy
        delete job.saveConflict
      }
      if (failure instanceof SubtitleTargetChanged) {
        const { file } = failure
        delete job.replaceRevision
        delete job.saveConflict
        if (file?.revision && job.existingPolicy === 'skip') {
          // The file appeared after enqueue. Keep our checkpoints, never claim ownership.
          job.status = 'completed'; job.skippedExisting = true; job.error = null
          job.outputPath = null; job.outputHash = null; delete job.outputRevision
          delete job.remoteOutputName
          delete job.existingPolicy
          return
        }
        if (file?.revision && !job.existingPolicy) {
          job.saveConflict = { name: file.name, revision: file.revision }
          job.error = previous && previous !== file.revision ? '同名字幕又有更改，请重新确认。' : null
        }
      }
      // The worker persists its own final state. Manual commands return the new
      // conflict immediately, but an unchanged retry still needs error feedback.
      if (!background) {
        await persist(); notify()
        if (!job.saveConflict || previous === job.saveConflict.revision) throw new Error(job.error ?? saveFailure(failure))
      }
    }
  }
  async function run(job: Job): Promise<void> {
    const owner = { job, controller: new AbortController(), run: null as ReturnType<typeof createSubtitleScheduler> | null }
    active = owner
    const signal = owner.controller.signal
    let engine: ReturnType<typeof createOfflineSubtitleInference> | undefined, release: (() => void) | undefined, source: PlaybackSource | undefined
    let sourceError: string | undefined
    try {
      progress.delete(job.id)
      job.status = 'running'; job.error = null; await persist(); notify()
      const media = await resolve(job)
      source = media
      if (job.anchorRevision) await checkedOutput(job, media, signal)
      if (!await deps.runtime.installed()) throw new Error('字幕模型或运行环境未准备好，请在模型设置中安装后继续')
      release = await deps.acquireRuntime()
      signal.throwIfAborted()
      const paths = deps.runtime.paths(), [asr, translation] = modelIdentity(paths)
      if (asr !== job.asrVersion || (job.output === 'bilingual' && translation !== job.translationVersion))
        throw new Error('模型配置已变化，请切回任务创建时的模型，或创建新任务')
      engine = (deps.inference ?? createOfflineSubtitleInference)(paths, path.join(deps.root, job.id, 'work'), {
        strmInput: media.mode === 'strm', probeKey: subtitleProbeKey(media, job.anchorRevision),
        duration: media.mode === 'strm' && !job.streamRevision ? undefined : job.duration, realtime: priority === job.id
      })
      const stream = await engine.probe(media.locator, job.audioIndex, signal)
      signal.throwIfAborted()
      if (job.streamRevision && job.streamRevision !== stream.streamRevision) {
        results.delete(job.id); progress.delete(job.id)
        throw new Error(changedStream)
      }
      if (media.mode === 'strm' && !job.streamRevision) {
        // An old task cannot establish that its duration or checkpoints belong to this stream.
        const duration = jobSchema.shape.duration.safeParse(stream.duration)
        if (!stream.streamRevision || !duration.success) throw new Error(changedStream)
        results.delete(job.id); progress.delete(job.id)
        job.recognizedSeconds = 0; job.translatedSeconds = 0
        job.duration = duration.data
        job.streamRevision = stream.streamRevision
      }
      job.cacheKey = subtitleCacheKey(media, job.anchorRevision ? JSON.stringify([stream.identity, job.anchorRevision]) : stream.identity, asr)
      await persist()
      const cache = createSubtitleCache(checkpointRoot(job), job.cacheKey, true, translation)
      const previous = createSubtitleCache(deps.cacheRoot, job.cacheKey, true, translation)
      const siblings = jobs.filter(other => other.id !== job.id && other.cacheKey === job.cacheKey)
        .sort((a, b) => Number(b.translationVersion === translation) - Number(a.translationVersion === translation))
        .map(other => createSubtitleCache(checkpointRoot(other), job.cacheKey!, true, translation))
      await new Promise<void>((done, reject) => {
        const aborted = (): void => reject(signal.reason)
        signal.addEventListener('abort', aborted, { once: true })
        owner.run = createSubtitleScheduler(job.duration, {
          durable: true,
          read: async index => {
            const own = await cache.read(index)
            if (own || job.replaceRevision) return own
            let old = await previous.read(index)
            for (const sibling of siblings) { if (old) break; old = await sibling.read(index) }
            if (old) await cache.write(old)
            return old
          },
          write: chunk => cache.write(chunk),
          recognize: async (start, end, chunkSignal, reportQuality) => {
            try {
              if (job.anchorRevision) await checkedOutput(job, media, chunkSignal)
              else await deps.validate(media)
            } catch (cause) {
              if (!chunkSignal.aborted && !signal.aborted) {
                sourceError = message(cause)
                owner.controller.abort(cause)
              }
              throw cause
            }
            chunkSignal.throwIfAborted()
            return engine!.recognize(media.locator, stream.index, start, end, chunkSignal, reportQuality)
          },
          translate: (cues, chunkSignal, updated) => engine!.translate(cues, chunkSignal, updated),
          changed: state => {
            if (signal.aborted) return
            results.set(job.id, state.cues); progress.set(job.id, state)
            job.recognizedSeconds = state.recognizedSeconds; job.translatedSeconds = state.translatedSeconds
            job.error = state.error; notify()
            if (state.finished) {
              signal.removeEventListener('abort', aborted)
              if (state.error) return reject(new Error(state.error))
              // Permission to regenerate an existing file does not cover replacing
              // it with a partial result. Keep the normal save conflict flow.
              if (state.gaps) {
                if (addsSubtitleGaps(job.gaps, state.gaps)) delete job.replaceRevision
                if (job.existingPolicy === 'overwrite') delete job.existingPolicy
              }
              job.gaps = state.gaps
              job.estimatedSegments = state.estimatedSegments
              done()
            }
          }
        }, job.output === 'bilingual')
        if (priority === job.id) owner.run.position(position)
        owner.run.start()
        if (signal.aborted) aborted()
      })
      signal.throwIfAborted()
      job.status = 'saving'; await persist(); notify()
      signal.throwIfAborted()
      await saveGenerated(job, signal)
    } catch (cause) {
      if (sourceError || !signal.aborted) { job.status = 'failed'; job.error = sourceError ?? message(cause) }
      else if (job.status === 'running' || job.status === 'saving') job.status = closed ? 'paused' : 'queued'
    } finally {
      await owner.run?.stop().catch(() => {})
      await engine?.close().catch(() => {})
      if (source) deps.release?.(source)
      release?.()
      if (active === owner) active = null
      await persist().catch(() => {}); notify()
    }
  }
  function kick(): void {
    if (loop || closed || error) return
    loop = (async () => {
      await ready
      if (!closed && !error) {
        const next = jobs.find(job => job.id === priority && job.status === 'queued')
          ?? (!playing ? jobs.find(job => job.status === 'queued') : undefined)
        if (next) await run(next)
      }
    })().catch(cause => { error = message(cause); notify() }).finally(() => {
      loop = null
      if (jobs.some(job => job.status === 'queued' && (!playing || job.id === priority))) kick()
    })
  }
  const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = mutation.then(async () => { await ready; if (closed) throw new Error('字幕任务服务已关闭'); if (error) throw new Error(error); return operation() })
    mutation = next.then(() => {}, () => {})
    return next
  }
  function matchesModel(job: Job, asr: string, translation: string): boolean {
    return job.asrVersion === asr && (job.output === 'japanese' || job.translationVersion === translation)
  }
  function matchesStream(job: Job, revision?: string): boolean {
    // Only an idle legacy job without any checkpoints can adopt a newly inspected stream.
    return job.streamRevision === revision || (!job.cacheKey && !job.streamRevision && job !== active?.job)
  }
  async function removeCheckpoints(job: Job): Promise<void> {
    const root = path.resolve(deps.root), directory = path.resolve(root, job.id)
    if (path.dirname(directory) !== root) throw new Error('字幕任务目录无效')
    await fs.rm(directory, { recursive: true, force: true })
  }
  async function removeJobs(selected: Job[]): Promise<void> {
    const removed = new Set(selected)
    // Dequeue the whole selection before stopping the worker so it cannot pick the next removed job.
    jobs = jobs.filter(job => !removed.has(job))
    if (active && removed.has(active.job)) {
      active.controller.abort()
      await loop
    }
    for (const job of selected) { results.delete(job.id); progress.delete(job.id) }
    await persist(); notify(); kick()
    // Commit the manifest first. Only remove private checkpoints, never the published subtitle.
    let failures = 0
    for (const job of selected) {
      try { await removeCheckpoints(job) } catch { failures++ }
    }
    if (failures) throw new Error(`记录已移除，但有 ${failures} 项任务的中间文件未能清理，请检查任务目录权限`)
  }
  async function updateQueue(selected: Job[], operation: 'pause' | 'resume'): Promise<void> {
    for (const job of selected) {
      if (operation === 'resume') { job.status = 'queued'; job.error = null }
      else { job.status = 'paused'; lastPause.set(job, ++pauseRevision) }
    }
    // Mark every queued target before aborting. The worker can pick its next job as soon as it stops.
    if (operation !== 'resume' && active && selected.includes(active.job)) {
      active.controller.abort()
      notify()
      await loop
    }
    await persist(); notify(); kick()
  }
  async function enqueue(source: PlaybackSource, audioIndex: number, duration: number, output: SubtitleOutput,
    batch?: BatchOptions, prepared?: { anchorRevision?: string; streamRevision?: string; playbackCurrent?: () => boolean; resumeThrough?: number | null }
  ): Promise<{ id: string | null; outcome: BatchSubtitleResult['outcome']; message: string }> {
    return exclusive(async () => {
      await deps.validate(source)
      if (!await deps.runtime.installed()) throw new Error('请先准备字幕模型与运行环境')
      const [asrVersion, translationVersion] = modelIdentity(deps.runtime.paths())
      const outputState = await inspect(source)
      const playbackCurrent = prepared?.playbackCurrent
      const expectedAnchor = batch?.anchorRevision ?? prepared?.anchorRevision
      if (expectedAnchor && expectedAnchor !== outputState.anchorRevision) throw new Error('影片文件已变化，请重新检查')
      const streamRevision = batch?.streamRevision ?? prepared?.streamRevision
      const bindUnstartedStream = (job: Job): boolean => {
        if (!streamRevision || job.streamRevision) return false
        job.duration = duration
        job.streamRevision = streamRevision
        return true
      }
      const matching = jobs.filter(job => !job.skippedExisting && job.resourceKey === source.resumeKey && job.anchorRevision === outputState.anchorRevision
        && matchesStream(job, streamRevision)
        && job.audioIndex === audioIndex && matchesModel(job, asrVersion, translationVersion))
      const old = matching.filter(job => job.output === output).at(-1)
      if (playbackCurrent) {
        if (!playbackCurrent()) throw new Error('播放会话或音轨已变化')
        if (Object.values(outputState.files).some(file => file.revision)) {
          return { id: null, outcome: 'skipped', message: '已有保存的字幕' }
        }
        const reusable = old ?? matching.at(-1)
        if (reusable) {
          if (reusable.status === 'paused' && (prepared?.resumeThrough == null || (lastPause.get(reusable) ?? 0) > prepared.resumeThrough)) {
            return { id: reusable.id, outcome: 'skipped', message: '任务已暂停' }
          }
          await loadCues(reusable)
          // Reading checkpoints can outlive a session, audio change or manual subtitle selection.
          if (!playbackCurrent()) throw new Error('播放会话或音轨已变化')
          const bound = bindUnstartedStream(reusable)
          if (reusable.status === 'paused') {
            await updateQueue([reusable], 'resume')
            return { id: reusable.id, outcome: 'resumed', message: '已继续未完成部分' }
          }
          if (bound) await persist()
          return { id: reusable.id, outcome: 'resumed', message: '正在显示已有任务' }
        }
      }
      const destination = outputState.anchor ? subtitleOutputPath(outputState.anchor, output) : null
      const file = outputState.files[output]
      const approvedRevision = batch?.existingPolicy === 'overwrite' ? file?.revision ?? undefined : batch?.replaceRevision
      const replaceRevision = batch?.resumeId ? undefined : approvedRevision
      const skip = (message: string) => ({ id: old?.id ?? null, outcome: 'skipped' as const, message })
      if (batch) {
        if (batch.replaceRevision && (file?.revision !== batch.replaceRevision || batch.resumeId)) throw new Error('覆盖目标已变化，请重新检查')
        if (file) {
          if (!approvedRevision) return skip('同种 AI 字幕已存在')
          if (jobs.some(job => (destination && job.outputPath && normalized(job.outputPath) === normalized(destination)
            || !destination && job.resourceKey === source.resumeKey && job.output === output)
            && ['queued', 'running', 'saving'].includes(job.status))) return skip('相同输出已有任务在队列中')
        }
        if (batch.resumeId && batch.resumeId !== old?.id) return skip('原任务已变化，请重新检查')
        if (!replaceRevision && old && (!batch.resumeId || !['paused', 'failed'].includes(old.status))) return skip('已有任务，请在任务中心查看')
      }
      if (old && !replaceRevision) {
        bindUnstartedStream(old)
        if (!batch) {
          if (source.mode !== 'strm') await loadCues(old)
        } else {
          old.title = batch.title
          old.existingPolicy = batch.existingPolicy
          if (batch.existingPolicy) delete old.replaceRevision
        }
        if (!canExport(old) && !['running', 'saving'].includes(old.status)) {
          old.status = 'queued'; old.error = null
        }
        await persist(); notify(); kick()
        return { id: old.id, outcome: 'resumed', message: '已继续未完成部分' }
      }
      const job: Job = { id: randomUUID(), title: batch?.title ?? source.title, target: source.target, resourceKey: source.resumeKey,
        revision: source.revision, fileIdentity: source.fileIdentity, audioIndex, output, asrVersion, translationVersion,
        duration, status: 'queued', recognizedSeconds: 0, translatedSeconds: 0, error: null, outputPath: destination, outputHash: null, cacheKey: null, replaceRevision,
        streamRevision, existingPolicy: batch?.existingPolicy, anchorRevision: outputState.anchorRevision,
        ...(destination ? {} : { remote: true, remoteOutputName: path.basename(subtitleOutputPath(source.mediaName || 'AI 字幕', output)) }) }
      jobSchema.parse(job)
      const nextJobs = [...jobs, job]
      const body = JSON.stringify({ version: 1, jobs: nextJobs })
      if (nextJobs.length > MAX_SUBTITLE_TASKS || Buffer.byteLength(body) > MAX_MANIFEST_BYTES) {
        throw new Error('字幕任务清单已满，请移除已完成的任务')
      }
      jobs = nextJobs
      await persist(body)
      notify(); kick()
      return { id: job.id, outcome: 'queued', message: '已加入队列' }
    })
  }
  return {
    ready,
    get pauseRevision() { return pauseRevision },
    async snapshot(target?: PlaybackTarget): Promise<SubtitleTasksSnapshot> {
      await ready
      const source = target ? await deps.resolve(target, 'metadata') : undefined
      return { tasks: jobs.filter(job => !source || job.resourceKey === source.resumeKey).map(view), error }
    },
    subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
    state(id: string) { const job = jobs.find(job => job.id === id); return job ? { job: view(job), progress: progress.get(id), cues: results.get(id) ?? [] } : null },
    async destination(id: string): Promise<string> {
      await ready
      const job = requireJob(id)
      if (job.outputPath || job.remoteOutputName) return job.outputPath ?? job.remoteOutputName!
      if (job.remote) return path.basename(subtitleOutputPath('AI 字幕', job.output))
      const source = await resolve(job, 'metadata')
      const { anchor } = await inspect(source)
      return subtitleOutputPath(anchor ?? source.mediaName ?? 'AI 字幕', job.output)
    },
    async enqueue(source: PlaybackSource, audioIndex: number, duration: number, output: SubtitleOutput = 'bilingual',
      { replaceRevision, anchorRevision, streamRevision }: Pick<BatchOptions, 'replaceRevision' | 'anchorRevision' | 'streamRevision'> = {}
    ): Promise<string> {
      const result = await enqueue(source, audioIndex, duration, output, replaceRevision ? { title: source.title, replaceRevision } : undefined,
        { anchorRevision, streamRevision })
      if (result.outcome === 'skipped') throw new Error(result.message)
      return result.id!
    },
    async startForPlayback(source: PlaybackSource, audioIndex: number, duration: number, current: () => boolean,
      signal?: AbortSignal, resumeThrough: number | null = pauseRevision): Promise<string | null> {
      if (!current()) throw new Error('播放会话或音轨已变化')
      // Validate before taking the queue lock. A slow gateway must not block pause/remove commands.
      let streamRevision: string | undefined
      if (source.mode === 'strm') {
        await deps.validate(source)
        if (!current()) throw new Error('播放会话或音轨已变化')
        streamRevision = await readStreamRevision(source.locator, signal ?? AbortSignal.timeout(30000))
      }
      return (await enqueue(source, audioIndex, duration, 'bilingual', undefined, { playbackCurrent: current, streamRevision, resumeThrough })).id
    },
    async matchingJobs(source: PlaybackSource, streamRevision?: string) {
      await ready
      if (error) throw new Error(error)
      const [asr, translation] = modelIdentity(deps.runtime.paths())
      const { anchorRevision } = await inspect(source)
      return jobs.filter(job => !job.skippedExisting && job.resourceKey === source.resumeKey && job.anchorRevision === anchorRevision
        && matchesStream(job, streamRevision) && matchesModel(job, asr, translation)).reverse()
        .map(({ id, audioIndex, output, status }) => ({ id, audioIndex, output, status }))
    },
    enqueueBatchItem(source: PlaybackSource, audioIndex: number, duration: number, output: SubtitleOutput, options: BatchOptions) {
      return enqueue(source, audioIndex, duration, output, options)
    },
    observe(isPlaying: boolean, selectedJob: string | null, at: number): void {
      const changed = playing !== isPlaying || priority !== selectedJob
      playing = isPlaying; priority = selectedJob; position = at
      if (active && playing && active.job.id !== priority) active.controller.abort()
      else if (active && active.job.id === priority) active.run?.position(at)
      if (changed) kick()
    },
    bulkAction(operation: SubtitleBulkOperation, ids: string[]): Promise<void> {
      return exclusive(async () => {
        const requested = new Set(ids)
        const selected = jobs.filter(job => requested.has(job.id) && canApplySubtitleBulkOperation(job.status, operation))
        if (!selected.length) return
        if (operation === 'remove-active' || operation === 'clear-completed') return removeJobs(selected)
        return updateQueue(selected, operation)
      })
    },
    deleteFile,
    deleteRemoteFile,
    resolveConflict(id: string, decision: 'overwrite' | 'discard', revision: string): Promise<void> {
      return exclusive(async () => {
        const job = requireJob(id)
        if (job.status !== 'awaiting-save' || job.saveConflict?.revision !== revision) {
          throw new Error('字幕任务已变化，请刷新后重新确认')
        }
        if (decision === 'discard') return removeJobs([job])
        // Consent applies only to this attempt and the revision displayed to the user.
        await saveGenerated(job, undefined, revision)
      })
    },
    action(id: string, action: 'pause' | 'resume' | 'mark-success' | 'retry-save' | 'remove' | 'delete-output', selected?: { filename: string; replace: boolean; srt?: boolean }): Promise<void> {
      return exclusive(async () => {
        const job = requireJob(id)
        if (action === 'mark-success') {
          if (job.status !== 'partial' || !job.gaps) throw new Error('仅已保存且有缺段的字幕任务可以标为成功')
          job.status = 'completed'
          await persist(); notify()
          return
        }
        if (action === 'pause' && !['queued', 'running'].includes(job.status)) return
        if (action === 'resume' && ['saving', 'running'].includes(job.status)) return
        if (action === 'resume' && canExport(job)) {
          if (!job.gaps || job.skippedExisting) return
          // Only refresh an unchanged, task-owned default file. An edited file,
          // remote output or Save As copy never grants overwrite permission.
          const source = await resolve(job, 'metadata')
          const { anchor, files } = await checkedOutput(job, source)
          const filename = anchor ? subtitleOutputPath(anchor, job.output) : null
          const revision = files[job.output]?.revision
          const owned = filename && revision && revision === job.outputRevision
            && job.outputHash && job.outputPath && normalized(filename) === normalized(job.outputPath)
            && await matchesOutput(filename, job.outputHash)
          job.replaceRevision = owned ? revision : undefined
          job.outputPath = filename
          job.outputHash = null
          delete job.outputRevision
          delete job.saveConflict
        }
        if (action === 'pause' || action === 'resume') return updateQueue([job], action)
        if (action === 'remove') {
          if (job.status === 'saving') throw new Error('字幕正在保存，请在保存结束后移除任务')
          return removeJobs([job])
        }
        if (action === 'delete-output') {
          if (active?.job === job) { job.status = 'paused'; active.controller.abort(); await loop }
          if (!job.remote) await resolve(job, 'metadata')
          const filename = job.outputPath
          if (!filename || !job.outputHash) throw new Error('没有已保存的字幕')
          await deleteFile(filename, async () => {
            if (job.outputPath !== filename || !job.outputHash) throw new Error('没有已保存的字幕')
            const original = await inspectSubtitleOutput(filename)
            if (!original?.revision || (job.outputRevision && original.revision !== job.outputRevision)
              || !await matchesOutput(filename, job.outputHash)
              || (await inspectSubtitleOutput(filename))?.revision !== original.revision) {
              throw new Error('字幕已被外部修改，请在字幕文件列表刷新后重新确认')
            }
            await fs.unlink(filename)
          })
          kick()
          return
        } else {
          if (!canExport(job)) throw new Error('请先完成生成')
          if (selected || isSaved(job)) await save(job, selected)
          else await saveGenerated(job)
        }
        await persist(); notify(); kick()
      })
    },
    async close(): Promise<void> {
      closed = true; active?.controller.abort()
      await mutation; await loop; await outputMutation; await ready
      if (!error) { for (const job of jobs) if (job.status === 'queued') job.status = 'paused'; await persist().catch(() => {}) }
      await writes
    }
  }
}
export type SubtitleTasks = ReturnType<typeof createSubtitleTasks>
