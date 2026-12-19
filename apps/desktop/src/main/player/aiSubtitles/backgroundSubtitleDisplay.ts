import path from 'node:path'
import type { AiSubtitleCommand, AiSubtitleSnapshot } from '@shared/desktop/aiSubtitles'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import { isStructuredError } from '@shared/protocol/errors'
import type { PlaybackSource } from '../playbackSource'
import type { NativePlayback } from '../nativePlayback'
import type { SubtitleTasks } from './subtitleTasks'
import { renderSubtitleAss, renderSubtitleSrt } from './subtitleDocument'
import { normalizeSubtitlePath } from './subtitleFiles'
import { createSubtitleLog } from './subtitleLog'
import type { createSubtitleDiscovery } from '../subtitleDiscovery'

export type SavedSubtitleFiles = Pick<ReturnType<typeof createSubtitleDiscovery>,
  'refresh' | 'savedAiSubtitle' | 'selectSavedAiSubtitle' | 'restoreSavedAiSubtitle'> & { suppressSelection?(): void }

interface Dependencies {
  jobs: SubtitleTasks
  savedFiles?: SavedSubtitleFiles
  root: string
  native: NativePlayback
  playback(): PlaybackSnapshot | null
  source(id: string): PlaybackSource
  base(): AiSubtitleSnapshot
  changed(): void
  exportFile(content: { ass: string; srt: string }): Promise<void>
  openLog?(content: string): Promise<void>
}
/** The player is only a subscriber. Detaching never cancels the durable job. */
export function createBackgroundSubtitleDisplay(deps: Dependencies) {
  let attached: { session: string; job: string; audio: number; file: string; previous: number | null; controller: AbortController } | null = null
  let saved: { session: string; audio: number | null | undefined; selection: Awaited<ReturnType<SavedSubtitleFiles['selectSavedAiSubtitle']>> } | null = null
  let pendingSelection: { file: string; controller: AbortController } | null = null
  let savedAvailability: { session: string; output: NonNullable<AiSubtitleSnapshot['savedSubtitle']>['output'] } | null = null
  let starting: { session: string; audio: number | null | undefined; controller: AbortController } | null = null
  let selectedSession: string | null = null, closed = false
  let display: AiSubtitleSnapshot['display'] = 'bilingual', fontSize = 42
  let first = false, document = '', rendering: Promise<void> | null = null, displayError: string | null = null
  let detaching: Promise<void> | null = null
  let remoteBusy = false
  const ownsSession = (id: string): boolean => starting?.session === id || attached?.session === id || saved?.session === id
  const snapshot = (): AiSubtitleSnapshot => {
    const playback = deps.playback(), id = playback?.sessionId
    const state = deps.base(), value = attached && attached.session === id ? deps.jobs.state(attached.job) : null
    const activeFile = saved && saved.session === id ? saved.selection : null
    const availability = activeFile ?? (savedAvailability?.session === id ? savedAvailability : null)
    const complete = value && value.job.status === 'completed' && !value.job.audioWarning
    return { ...state, sessionId: id && (selectedSession === id || availability) ? id : null, enabled: !!value || !!activeFile,
      display, fontSize,
      ...(availability ? { savedSubtitle: { output: availability.output, active: !!activeFile } } : {}),
      ...(activeFile ? { phase: 'ready' as const, error: null } : {}),
      ...(value ? { taskId: value.job.id, taskStatus: value.job.status, duration: value.job.duration,
        phase: value.job.status === 'failed' ? 'error' : value.progress?.phase ?? 'ready',
        recognizedSeconds: value.job.recognizedSeconds, translatedSeconds: value.job.translatedSeconds,
        activeStart: value.progress?.activeStart ?? null, recognizedUntil: value.progress?.recognizedUntil ?? (complete ? value.job.duration : null),
        translatedUntil: value.progress?.translatedUntil ?? (complete && value.job.output === 'bilingual' ? value.job.duration : null), error: displayError ?? value.job.error } : {}) }
  }
  function render(): void {
    const owner = attached
    if (!owner || rendering || displayError || deps.playback()?.sessionId !== owner.session) return
    const cues = deps.jobs.state(owner.job)?.cues ?? []
    const body = renderSubtitleAss(cues, display, fontSize)
    if (body === document) return
    rendering = (async () => {
      await deps.native.updateGeneratedSubtitle?.(owner.file, first, owner.controller.signal, body)
      if (attached === owner && !owner.controller.signal.aborted) { document = body; first = false }
    })().catch(cause => {
      if (attached === owner && !owner.controller.signal.aborted) {
        displayError = cause instanceof Error ? cause.message : '字幕显示失败'
        deps.changed()
      }
    }).finally(() => { rendering = null; if (attached === owner && !displayError) render() })
  }
  function observe(): void {
    const playback = deps.playback()
    const owns = attached && playback?.sessionId === attached.session && (first || deps.native.generatedSubtitleSelected?.(attached.file))
    deps.jobs.observe(remoteBusy || !!playback && !playback.paused && playback.phase !== 'ended' && playback.phase !== 'error', owns ? attached!.job : null, playback?.position ?? 0)
  }
  const changed = (): void => {
    if (closed) return
    if (attached) {
      const state = deps.jobs.state(attached.job)
      if (!state || state.job.status === 'paused') {
        // Drop playback priority and clear the switch before native overlay cleanup finishes.
        void detach()
        observe()
        deps.changed()
        return
      }
    }
    if (selectedSession) { render(); deps.changed() }
  }
  const unsubscribe = deps.jobs.subscribe(changed)
  function detach(invalidate = true): Promise<void> {
    if (invalidate) { starting?.controller.abort(); starting = null }
    if (detaching) return detaching
    pendingSelection?.controller.abort(); pendingSelection = null
    const priorSaved = saved; saved = null
    const old = attached; attached = null; old?.controller.abort()
    detaching = (async () => {
      if (priorSaved) deps.savedFiles?.restoreSavedAiSubtitle(priorSaved.session, priorSaved.selection)
      await rendering
      if (old && deps.playback()?.sessionId === old.session) {
        try { await deps.native.removeGeneratedSubtitle?.(old.file, old.previous) } catch { /* Session teardown may already remove the overlay. */ }
      }
      document = ''; displayError = null; observe(); changed()
    })().finally(() => { detaching = null })
    return detaching
  }
  // Older business packages without subtitle storage still support live inference.
  async function start(id: string, resumePaused = true): Promise<boolean | 'paused'> {
    if (closed || deps.playback()?.sessionId !== id) throw new Error('播放会话已变化')
    if (attached?.session === id || saved?.session === id) return true
    starting?.controller.abort()
    const resumeThrough = resumePaused ? deps.jobs.pauseRevision : null
    const request: NonNullable<typeof starting> = { session: id, audio: deps.native.selectedAudioStream?.(), controller: new AbortController() }
    starting = request; selectedSession = id
    const current = (): boolean => starting === request && !closed
      && deps.playback()?.sessionId === id && deps.playback()?.phase !== 'error'
      && (request.audio === undefined || deps.native.selectedAudioStream?.() === request.audio)
    const selectSaved = async (): Promise<boolean> => {
      const files = deps.savedFiles
      await files?.refresh()
      if (!current()) return true
      const file = files?.savedAiSubtitle(id)
      savedAvailability = file ? { session: id, output: file.output } : null
      if (!file || !files) return false
      const controller = new AbortController()
      pendingSelection = { file: file.file, controller }
      try {
        const selection = await files.selectSavedAiSubtitle(id, file, controller.signal)
        if (current()) { saved = { session: id, audio: request.audio, selection }; changed() }
        else if (starting === request && !controller.signal.aborted) files.restoreSavedAiSubtitle(id, selection)
      } finally {
        if (pendingSelection?.controller === controller) pendingSelection = null
      }
      return true
    }
    try {
      await detach(false)
      if (!current()) return true
      if (await selectSaved()) return true
      const playback = deps.playback()
      if (!current() || !playback) return true
      const source = deps.source(id)
      const duration = playback.seekable ? playback.duration : null
      const audio = request.audio
      if (!deps.base().installed) throw new Error('请先下载离线字幕模型与运行库')
      if (duration == null) throw new Error('请等待影片加载完成')
      if (audio == null) throw new Error('请选择影片内的音轨')
      const job = await deps.jobs.startForPlayback(source, audio, duration, current, request.controller.signal, resumeThrough)
      if (!current()) return true
      if (!job) {
        if (await selectSaved()) return true
        throw new Error('无法加载已保存的字幕，请在字幕管理中刷新后重试')
      }
      if (deps.jobs.state(job)?.job.status === 'paused') return 'paused'
      attached = { session: id, job, audio, file: path.join(deps.root, job, 'display.ass'),
        previous: deps.playback()?.tracks.find(track => track.type === 'sub' && track.selected)?.id ?? null, controller: new AbortController() }
      first = true; document = ''; displayError = null; observe(); changed()
      return true
    } catch (error) {
      if (!current()) return true
      if (isStructuredError(error) && error.code === 'UNSUPPORTED_CAPABILITY') return false
      throw error
    } finally {
      if (starting === request) starting = null
    }
  }
  return {
    selectionChanged(): void {
      starting?.controller.abort(); starting = null; first = false; pendingSelection?.controller.abort()
      if (saved) { saved = null; changed() }
      if (attached) void detach()
    },
    ownsSession,
    start,
    snapshot: (): AiSubtitleSnapshot | null => {
      const playback = deps.playback(), id = playback?.sessionId
      return id && (selectedSession === id || savedAvailability?.session === id) ? snapshot() : null
    },
    stop: detach,
    async fileRemoved(filename: string, jobs: string[]): Promise<boolean> {
      const key = normalizeSubtitlePath(filename)
      const owned = Boolean(saved && normalizeSubtitlePath(saved.selection.file) === key
        || pendingSelection && normalizeSubtitlePath(pendingSelection.file) === key
        || attached && jobs.includes(attached.job))
      if (owned) await detach()
      return owned
    },
    async command(id: string, command: AiSubtitleCommand): Promise<AiSubtitleSnapshot> {
      const playback = deps.playback()
      if (closed || playback?.sessionId !== id) throw new Error('播放会话已变化')
      selectedSession = id
      if (command.action === 'stop') await detach()
      else if (command.action === 'display') { display = command.value; changed() }
      else if (command.action === 'font-size') { fontSize = command.value; changed() }
      else if (command.action === 'retry' && attached) {
        displayError = null; document = ''; first = true
        const state = deps.jobs.state(attached.job)
        await deps.jobs.action(attached.job, state?.job.status === 'awaiting-save' ? 'retry-save' : 'resume'); changed()
      } else if (command.action === 'clear-cache') throw new Error('后台任务的断点用于恢复，请在字幕任务中移除任务；已保存的字幕不会删除')
      else if (command.action === 'export') {
        const cues = attached ? deps.jobs.state(attached.job)?.cues : null
        if (!cues?.length) throw new Error('暂无可导出的字幕')
        await deps.exportFile({ ass: renderSubtitleAss(cues, display, fontSize), srt: renderSubtitleSrt(cues, display) })
      } else if (command.action === 'view-log') {
        const log = createSubtitleLog(); log.write('后台字幕任务', attached ? deps.jobs.state(attached.job)?.job : '尚未创建任务')
        await deps.openLog?.(log.html())
      }
      return snapshot()
    },
    tick(playback: PlaybackSnapshot | null, remoteInference = false): void {
      if (closed) return
      remoteBusy = remoteInference
      const owner = attached ?? saved
      // The outgoing track can disappear at EOF while the next disc resolves.
      // Keep the switch until endSession reads it, or recheck if the switch fails.
      if (owner && (playback?.sessionId !== owner.session || playback.phase === 'error' ||
        !playback.switchingDisc && owner.audio !== undefined && deps.native.selectedAudioStream?.() !== owner.audio)) void detach()
      const candidate = playback && playback.phase !== 'error'
        ? deps.savedFiles?.savedAiSubtitle(playback.sessionId) : null
      const availability = candidate && playback ? { session: playback.sessionId, output: candidate.output } : null
      if (availability?.session !== savedAvailability?.session || availability?.output !== savedAvailability?.output) {
        savedAvailability = availability
        deps.changed()
      }
      observe()
    },
    async close(): Promise<void> { closed = true; unsubscribe(); await detach() }
  }
}
