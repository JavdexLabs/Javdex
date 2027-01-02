import { setTimeout as delay } from 'node:timers/promises'
import type { PlaybackRenderMode, PlaybackControl } from '@shared/desktop/playback'
import type { NativePlayback, NativePlaybackState } from './nativePlayback'
import { externalSubtitleTrackIds, normalizeSubtitlePath } from './aiSubtitles/subtitleFiles'
import { isGraphicsPlaybackFailure, graphicsPlaybackFailure, playbackFallbackReason } from './playbackGraphicsFailure'

/** Retry the same authorized source once in the independent SW renderer. After
 * a graphics failure, stay on CPU until explicit GPU retry; never reuse uncertain GL or
 * consumer-held shared textures. Media/auth/audio failures are not GPU failures. */
export function createPlaybackEngine(gpu: NativePlayback, cpu: NativePlayback,
  options: { mode(): PlaybackRenderMode; gpuAvailable(): boolean; gpuUnavailableReason?(): string
    standby?(mode: 'gpu' | 'cpu'): NativePlayback }, platform: 'darwin' | 'win32' | 'linux'):
  NativePlayback & { currentCpuSurface(): string | undefined } {
  let current = gpu, active = false, gpuFailed = false, reason: string | undefined
  let mode: PlaybackRenderMode = 'auto', hadHardwareDecoder = false, decoderFallback = false
  let epoch = 0, restoring = false, restoreFailure: unknown
  let pauseIntent: boolean | undefined, seekIntent: number | undefined
  let source: { locator: string; paused: boolean } | null = null
  let last: NativePlaybackState = { alive: false }
  let recovery: { position: number; paused: boolean; started: number; seekRevision: number } | null = null
  let viewport: Parameters<NativePlayback['viewport']> | null = null
  const controls = new Map<string, PlaybackControl>(), subtitles: Array<{ file: string; select: boolean }> = []
  let generated: Parameters<NonNullable<NativePlayback['updateGeneratedSubtitle']>> | null = null
  const hideGpu = (): void => {
    if (viewport) { try { gpu.viewport(viewport[0], false, viewport[2]) } catch { /* Lost contexts can reject viewport work. */ } }
    // A failed graphics cleanup must not prevent independent CPU playback. The
    // native implementations retain uncertain resources; never force-free them.
    try { gpu.destroy() } catch { console.warn('[playback] failed graphics resources retained until exit') }
  }
  const fallback = (error: unknown, kind: 'initialization' | 'runtime'): void => {
    if (!active || mode !== 'auto' || current !== gpu || gpuFailed) throw error
    gpuFailed = true; reason = playbackFallbackReason(error, kind === 'initialization' ? 'GPU_INITIALIZATION_FAILED' : 'GPU_RUNTIME_FAILED')
    const saved = { position: seekIntent ?? last['time-pos'] ?? 0, paused: pauseIntent ?? last.pause ?? source?.paused ?? false, started: Date.now(), seekRevision: 0 }
    hideGpu(); current = cpu
    console.info(`[playback] ${platform} CPU recovery reason=` + reason)
    cpu.create()
    saved.started = Date.now()
    if (source) { recovery = saved; cpu.load(source.locator, { paused: true }) }
    if (viewport) cpu.viewport(viewport[0], recovery ? false : viewport[1], viewport[2])
  }
  const attempt = <T>(operation: () => T): T => {
    try { return operation() }
    catch (error) {
      if (!isGraphicsPlaybackFailure(error)) throw error
      fallback(error, source ? 'runtime' : 'initialization')
      return operation()
    }
  }
  const perform = (operation: () => void): void => {
    try { operation() }
    catch (error) {
      if (!isGraphicsPlaybackFailure(error)) throw error
      fallback(error, source ? 'runtime' : 'initialization')
      // fallback already loaded the source paused and retained command intent.
      // Reissuing load/pause here would race restoration or load the file twice.
    }
  }
  const restore = (value: NativePlaybackState): void => {
    if (!recovery || restoring || value.initializing || !value.loadedFiles || typeof value.seekable !== 'boolean') return
    const saved = recovery, revision = epoch
    restoring = true
    const valid = (): boolean => active && epoch === revision && recovery === saved
    void (async () => {
      for (const item of subtitles) cpu.addSubtitle(item.file, item.select)
      if (generated) {
        const savedGenerated = generated
        try { await cpu.updateGeneratedSubtitle?.(savedGenerated[0], savedGenerated[1], undefined, savedGenerated[3]) }
        catch { if (valid() && generated === savedGenerated) { generated = null; console.warn('[playback] generated subtitles could not be restored after CPU recovery') } }
      }
      if (!valid()) return
      for (const control of controls.values()) cpu.command(control)
      if (value.seekable && saved.position > 0) {
        for (;;) {
          const seekingRevision = saved.seekRevision, position = saved.position
          cpu.command({ kind: 'seek', seconds: position })
          for (;;) {
            await delay(20)
            if (!valid()) return
            const next = cpu.read()
            if (!next.alive || next.error) throw new Error('CPU 回退恢复失败')
            if (seekingRevision !== saved.seekRevision) break
            if (!next.seeking && Math.abs((next['time-pos'] ?? -100) - position) < 1.5) break
            if (Date.now() - saved.started > 15000) throw new Error('CPU 回退跳转超时')
          }
          if (seekingRevision === saved.seekRevision) break
        }
      }
      if (!valid()) return
      // Commands can arrive while generated subtitles or seek were pending.
      for (const control of controls.values()) cpu.command(control)
      cpu.command({ kind: 'pause', paused: saved.paused })
      recovery = null; restoring = false
      if (viewport) cpu.viewport(...viewport)
    })().catch(error => { if (valid()) restoreFailure = error })
  }
  const reset = (): void => {
    epoch++; active = true; source = null; last = { alive: false }; recovery = null
    pauseIntent = undefined; seekIntent = undefined
    viewport = null; generated = null; restoring = false; restoreFailure = undefined
    controls.clear(); subtitles.length = 0
    hadHardwareDecoder = decoderFallback = false
  }
  const rememberSource = (locator: string, paused: boolean, startMs?: number): void => {
    source = { locator, paused }; last = { alive: true, pause: paused }
    pauseIntent = paused
    seekIntent = startMs == null ? undefined : startMs / 1000
  }
  return {
    currentCpuSurface(): string | undefined { return active && current === cpu ? cpu.read().sharedTextureSurface : undefined },
    renderPolling: gpu.renderPolling === false && cpu.renderPolling === false ? false : undefined,
    create(): void {
      reset()
      mode = options.mode()
      if (mode === 'gpu') { gpuFailed = false; reason = undefined }
      if (mode !== 'cpu' && !options.gpuAvailable()) {
        const unavailable = options.gpuUnavailableReason?.() ?? 'GPU_DISABLED'
        if (mode === 'gpu') throw graphicsPlaybackFailure(unavailable)
        gpuFailed = true; reason = playbackFallbackReason(graphicsPlaybackFailure(unavailable), 'GPU_INITIALIZATION_FAILED')
      }
      current = mode === 'cpu' || mode === 'auto' && gpuFailed ? cpu : gpu
      try { current.create() }
      catch (error) { if (current !== gpu || !isGraphicsPlaybackFailure(error)) throw error; fallback(error, 'initialization') }
    },
    preloadClip(locator, startMs) {
      if (!active || recovery || !options.standby || mode !== options.mode()) return
      const owner = current, wasGpu = current === gpu
      const next = options.standby(wasGpu ? 'gpu' : 'cpu')
      let pending = true
      const dispose = (): void => {
        if (!pending) return
        pending = false
        try { next.destroy() } catch { console.warn('[playback] standby cleanup failed') }
      }
      try {
        next.create()
        next.load(locator, { paused: true, startMs })
      } catch { dispose(); return }
      return {
        dispose,
        activate() {
          // Never promote a GPU that failed or was disabled while this file was opening.
          if (!pending || active || current !== owner || mode !== options.mode() || (wasGpu && !options.gpuAvailable())) return
          const state = next.read()
          if (!state.alive || state.error || state.pause === false) return
          pending = false
          if (wasGpu) gpu = next
          else cpu = next
          current = next
          reset()
          rememberSource(locator, true, startMs)
          return state
        }
      }
    },
    load(locator, options): void {
      hadHardwareDecoder = decoderFallback = false
      epoch++; recovery = null; restoring = false; restoreFailure = undefined; generated = null
      // The application applies its remembered volume before the first load.
      // Keep that global control while dropping the previous movie's choices.
      const volume = controls.get('volume')
      controls.clear(); if (volume) controls.set('volume', volume)
      subtitles.length = 0
      rememberSource(locator, options?.paused ?? false, options?.startMs)
      perform(() => current.load(locator, options))
    },
    async captureCover(note) {
      if (!active || recovery || !current.captureCover) throw new Error('当前无法取帧，请稍后重试')
      return current.captureCover(note)
    },
    command(control): void {
      if (control.kind === 'pause') {
        pauseIntent = control.paused
        last.pause = control.paused
        if (source) source.paused = control.paused
        if (recovery) recovery.paused = control.paused
      } else if (control.kind === 'seek') {
        last['time-pos'] = Math.max(0, control.relative ? (last['time-pos'] ?? 0) + control.seconds : control.seconds)
        seekIntent = last['time-pos']
        if (recovery) { recovery.position = last['time-pos']; recovery.seekRevision++ }
      } else controls.set(control.kind === 'track' ? `track:${control.type}` : control.kind, control)
      if (!recovery) perform(() => current.command(control))
    },
    read(): NativePlaybackState {
      if (restoreFailure) throw restoreFailure
      let value = attempt(() => current.read())
      if (seekIntent !== undefined && !value.seeking && Math.abs((value['time-pos'] ?? -100) - seekIntent) < 1.5) seekIntent = undefined
      if (active && current === gpu && (!value.alive || value.error && ['native', 'video'].includes(value.errorKind ?? ''))) {
        last = { ...last, ...value }; fallback(new Error(value.error), 'runtime'); value = cpu.read()
      }
      if (current === gpu) {
        const decoder = value['hwdec-current']
        if (decoder && decoder !== 'no') hadHardwareDecoder = true
        if (decoder === 'no' && hadHardwareDecoder && !value.seeking && !value['eof-reached']) decoderFallback = true
      }
      if (recovery && value.initializing) recovery.started = Date.now()
      if (recovery && Date.now() - recovery.started > 15000) throw new Error('CPU 回退恢复超时')
      restore(value)
      last = recovery ? { ...value, pause: recovery.paused, 'time-pos': recovery.position } : value
      return { ...last, decoderFallback, playbackMode: current === cpu ? 'cpu' : 'gpu', playbackFallback: current === cpu && mode === 'auto' && gpuFailed,
        playbackFallbackReason: current === cpu && mode === 'auto' && gpuFailed ? reason : undefined }
    },
    viewport(...args): void {
      viewport = args
      if (recovery) cpu.viewport(args[0], false, args[2])
      else perform(() => current.viewport(...args))
    },
    render(): void { if (active) attempt(() => current.render()) },
    addSubtitle(file, select = true): void {
      const existing = subtitles.find(item => item.file === file)
      if (existing) existing.select = select
      else subtitles.push({ file, select })
      if (select) {
        if (generated) generated = [generated[0], false, generated[2], generated[3]]
        controls.delete('track:sub')
      }
      // Once restoration starts, the queued subtitles have already been sent.
      // A newly selected sidecar must reach CPU even while its seek is pending.
      if (!recovery || restoring) perform(() => current.addSubtitle(file, select))
    },
    async removeSubtitleFile(file): Promise<void> {
      const key = normalizeSubtitlePath(file, platform)
      for (let index = subtitles.length - 1; index >= 0; index--) {
        if (normalizeSubtitlePath(subtitles[index].file, platform) === key) subtitles.splice(index, 1)
      }
      const selection = controls.get('track:sub')
      if (selection?.kind === 'track' && selection.id !== null
        && externalSubtitleTrackIds(last['track-list'], file, platform).includes(selection.id)) controls.delete('track:sub')
      // Before recovery starts its replacement host has no sidecars to unload.
      if (active && (!recovery || restoring)) await current.removeSubtitleFile?.(file)
    },
    updateGeneratedSubtitle(...args) {
      // AI selects once; later select=false updates only replace its timeline.
      // Retain that intent independently of a failed GPU's inspect(). Manual
      // track controls are replayed afterwards; a sidecar clears it above.
      const selected = args[1] || !!generated && generated[0] === args[0] && generated[1]
      generated = [args[0], selected, args[2], args[3]]
      if (args[1]) controls.delete('track:sub')
      return current.updateGeneratedSubtitle?.(...args)
    },
    removeGeneratedSubtitle(...args) { generated = null; return current.removeGeneratedSubtitle?.(...args) },
    generatedSubtitleSelected: file => current.generatedSubtitleSelected?.(file) ?? false,
    selectedAudioStream: () => current.selectedAudioStream?.() ?? null,
    subtitleCommandErrors: () => current.subtitleCommandErrors?.() ?? 0,
    generatedSubtitleCommandErrors: () => current.generatedSubtitleCommandErrors?.() ?? 0,
    destroy(): void {
      epoch++; active = false; recovery = null; generated = null; restoring = false; restoreFailure = undefined
      source = null; viewport = null; current.destroy()
    }
  }
}
