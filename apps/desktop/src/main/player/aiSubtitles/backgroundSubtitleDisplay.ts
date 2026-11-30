import path from 'node:path'
import type { AiSubtitleCommand, AiSubtitleSnapshot } from '@shared/desktop/aiSubtitles'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import type { PlaybackSource } from '../playbackSource'
import type { NativePlayback } from '../nativePlayback'
import type { SubtitleTasks } from './subtitleTasks'
import { renderSubtitleAss, renderSubtitleSrt } from './subtitleDocument'
import { createSubtitleLog } from './subtitleLog'
import type { createSubtitleDiscovery } from '../subtitleDiscovery'

export type SavedSubtitleFiles = Pick<ReturnType<typeof createSubtitleDiscovery>,
  'refresh' | 'savedAiSubtitle' | 'selectSavedAiSubtitle' | 'restoreSavedAiSubtitle'>

interface Dependencies {
  jobs: SubtitleTasks
  savedFiles?: SavedSubtitleFiles
  root: string
  native: NativePlayback
  playback(): PlaybackSnapshot | null
  source(id: string): PlaybackSource
  base(): AiSubtitleSnapshot
  changed(state: AiSubtitleSnapshot): void
  exportFile(content: { ass: string; srt: string }): Promise<void>
  openLog?(content: string): Promise<void>
}
/** The player is only a subscriber. Detaching never cancels the durable job. */
export function createBackgroundSubtitleDisplay(deps: Dependencies) {
  let attached: { session: string; job: string; audio: number; file: string; previous: number | null; controller: AbortController } | null = null
  let saved: { session: string; selection: Awaited<ReturnType<SavedSubtitleFiles['selectSavedAiSubtitle']>> } | null = null
  let pendingSelection: AbortController | null = null
  let savedAvailability: { session: string; output: NonNullable<AiSubtitleSnapshot['savedSubtitle']>['output'] } | null = null
  let selectedSession: string | null = null, revision = 0, closed = false
  let display: AiSubtitleSnapshot['display'] = 'bilingual', fontSize = 42
  let first = false, document = '', rendering: Promise<void> | null = null, displayError: string | null = null
  let remoteBusy = false
  const snapshot = (): AiSubtitleSnapshot => {
    const id = deps.playback()?.sessionId
    const state = deps.base(), value = attached && attached.session === id ? deps.jobs.state(attached.job) : null
    const activeFile = saved && saved.session === id ? saved.selection : null
    const availability = activeFile ?? (savedAvailability?.session === id ? savedAvailability : null)
    return { ...state, sessionId: id && (selectedSession === id || availability) ? id : null, enabled: !!value || !!activeFile, display, fontSize,
      ...(availability ? { savedSubtitle: { output: availability.output, active: !!activeFile } } : {}),
      ...(activeFile ? { phase: 'ready' as const, error: null } : {}),
      ...(value ? { taskId: value.job.id, taskStatus: value.job.status, duration: value.job.duration,
        phase: value.job.status === 'failed' ? 'error' : value.progress?.phase ?? 'ready',
        recognizedSeconds: value.job.recognizedSeconds, translatedSeconds: value.job.translatedSeconds,
        activeStart: value.progress?.activeStart ?? null, recognizedUntil: value.progress?.recognizedUntil ?? (value.job.status === 'completed' ? value.job.duration : null),
        translatedUntil: value.progress?.translatedUntil ?? (value.job.status === 'completed' && value.job.output === 'bilingual' ? value.job.duration : null), error: displayError ?? value.job.error } : {}) }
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
      if (attached === owner && !owner.controller.signal.aborted) displayError = cause instanceof Error ? cause.message : '字幕显示失败'
    }).finally(() => { rendering = null; if (attached === owner && !displayError) render() })
  }
  function observe(): void {
    const playback = deps.playback()
    const owns = attached && playback?.sessionId === attached.session && (first || deps.native.generatedSubtitleSelected?.(attached.file))
    deps.jobs.observe(remoteBusy || !!playback && !playback.paused && playback.phase !== 'ended' && playback.phase !== 'error', owns ? attached!.job : null, playback?.position ?? 0)
  }
  const changed = (): void => {
    if (closed) return
    if (attached && !deps.jobs.state(attached.job)) { void detach(); return }
    if (selectedSession) { render(); deps.changed(snapshot()) }
  }
  const unsubscribe = deps.jobs.subscribe(changed)
  async function detach(invalidate = true): Promise<void> {
    if (invalidate) revision++
    pendingSelection?.abort(); pendingSelection = null
    const priorSaved = saved; saved = null
    if (priorSaved) deps.savedFiles?.restoreSavedAiSubtitle(priorSaved.session, priorSaved.selection)
    const old = attached; attached = null; old?.controller.abort()
    await rendering
    if (old && deps.playback()?.sessionId === old.session) {
      try { await deps.native.removeGeneratedSubtitle?.(old.file, old.previous) } catch { /* Session teardown may already remove the overlay. */ }
    }
    document = ''; displayError = null; observe(); changed()
  }
  return {
    selectionChanged(): void {
      revision++; first = false; pendingSelection?.abort()
      if (saved) { saved = null; changed() }
    },
    snapshot: (): AiSubtitleSnapshot | null => {
      const id = deps.playback()?.sessionId
      return id && (selectedSession === id || savedAvailability?.session === id) ? snapshot() : null
    },
    stop: detach,
    async command(id: string, command: AiSubtitleCommand): Promise<AiSubtitleSnapshot> {
      const playback = deps.playback()
      if (closed || playback?.sessionId !== id) throw new Error('播放会话已变化')
      selectedSession = id
      if (command.action === 'start') {
        if (attached?.session === id || saved?.session === id) return snapshot()
        const request = ++revision
        await detach(false)
        const current = (): boolean => request === revision && !closed && deps.playback()?.sessionId === id
        if (!current()) return snapshot()
        const files = deps.savedFiles
        await files?.refresh()
        if (!current()) return snapshot()
        const file = files?.savedAiSubtitle(id)
        if (files) savedAvailability = file ? { session: id, output: file.output } : null
        const source = deps.source(id)
        const duration = playback.seekable ? playback.duration : null
        const audio = duration != null && (!file || deps.base().installed) ? deps.native.selectedAudioStream?.() : null
        let job: string | null = null
        if (file && files) {
          if (audio != null && duration != null) {
            // A saved file remains useful if its task or intermediate data has been removed.
            job = await deps.jobs.reuseForPlayback(source, audio, duration).catch(() => null)
          }
          if (!current()) return snapshot()
          if (!job) {
            const controller = new AbortController()
            pendingSelection = controller
            try {
              const selection = await files.selectSavedAiSubtitle(id, file, controller.signal)
              if (current()) { saved = { session: id, selection }; changed() }
            } catch (error) {
              if (current()) throw error
            } finally {
              if (pendingSelection === controller) pendingSelection = null
            }
            return snapshot()
          }
        }
        if (duration == null) throw new Error('请等待影片加载完成')
        if (audio == null) throw new Error('请选择影片内的音轨')
        job ??= await deps.jobs.enqueue(source, audio, duration)
        if (!current()) return snapshot()
        attached = { session: id, job, audio, file: path.join(deps.root, job, 'display.ass'),
          previous: playback.tracks.find(track => track.type === 'sub' && track.selected)?.id ?? null, controller: new AbortController() }
        first = true; document = ''; displayError = null; observe(); changed()
      } else if (command.action === 'stop') await detach()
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
      if (attached && (playback?.sessionId !== attached.session || playback.phase === 'error')) void detach()
      else if (attached && deps.native.selectedAudioStream?.() != null && deps.native.selectedAudioStream() !== attached.audio) void detach()
      if (saved && (playback?.sessionId !== saved.session || playback.phase === 'error')) void detach()
      const candidate = playback?.source === 'local' && playback.phase !== 'error' ? deps.savedFiles?.savedAiSubtitle(playback.sessionId) : null
      const availability = candidate && playback ? { session: playback.sessionId, output: candidate.output } : null
      if (availability?.session !== savedAvailability?.session || availability?.output !== savedAvailability?.output) {
        savedAvailability = availability
        if (playback?.source === 'local') deps.changed(snapshot())
      }
      observe()
    },
    async close(): Promise<void> { closed = true; unsubscribe(); await detach() }
  }
}
