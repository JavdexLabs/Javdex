import { createFrameEndpoint } from './frameEndpoint'
import { FrameBudget } from './frameBudget'
import { ipcMain, type BrowserWindow, type IpcMainEvent, type WebContents } from 'electron'
import type { CpuFrameBinding } from './playbackHostProtocol'
import { randomUUID } from 'node:crypto'
import type { NativePlaybackState } from './nativePlayback'

interface Bounds { width: number; height: number; scale?: number }
interface Binding { surfaceToken: string; bindingToken: string }
interface CpuFrame { sequence: number; width: number; height: number; stride: number; size: number; delayUs: number; pixels?: Buffer; cpuChannelId?: string
  timeline?: number; renderStartUs?: number; targetTimeUs?: number }
export interface SoftwareProducer {
  readonly directCpuFrames?: boolean
  connectCpuFramePort?(contents: WebContents, binding: CpuFrameBinding): void
  disconnectCpuFramePort?(): void
  create(bounds: Bounds): void
  setBounds(bounds: Bounds): void
  setVisible(value: boolean): void
  nextFrame(writable: boolean): CpuFrame | undefined
  releaseFrame?(sequence: number): void
  resetTiming?(timeline: number): void
  setRenderBudget?(milliseconds: number): void
  captureCover?(note?: (seconds: number) => void): Promise<Buffer>
  command(args: string[], generated?: boolean): void
  generatedSubtitles(operation: 'update' | 'visible' | 'clear', document: string, visible: boolean, revision: number): void
  state(): NativePlaybackState
  inspect(): NativePlaybackState
  destroy(): void
}
const monotonicMs = (): number => Number(process.hrtime.bigint()) / 1e6

/** Copied, bounded CPU frames. This path never imports a shared GPU texture and
 * remains usable with Chromium's software compositor (--disable-gpu). */
export function createSoftwarePlaybackBridge(native: SoftwareProducer, window: BrowserWindow, platform: 'darwin' | 'win32') {
  const label = platform === 'darwin' ? 'macOS' : 'Windows'
  if (!native || typeof native.nextFrame !== 'function') throw new Error(`播放运行库缺少 ${label} CPU 后端，请重新构建并重启应用`)
  const contents = window.webContents, surfaceToken = 'cpu:' + randomUUID()
  let binding: Binding | null = null, stopped = true, requested = false, shown = false
  let timeline = 0, lastSequence = 0, submitted = 0, dimensions = '', lastDrawn = 0
  let failure: Error | undefined, timer: ReturnType<typeof setInterval> | undefined
  const pending = new Map<number, { binding: string; since: number; timeline: number; start?: number; target?: number }>()
  const budget = new FrameBudget()
  let lateness = 0
  const timingNames = ['postMs', 'deliveryMs', 'frameConstructMs', 'writerWaitMs', 'presentWaitMs'] as const
  const timings = Object.fromEntries(timingNames.map(name => [name, { samples: 0, totalMs: 0, maxMs: 0 }])) as Record<typeof timingNames[number], { samples: number; totalMs: number; maxMs: number }>
  const clearPending = (): void => { for (const sequence of pending.keys()) native.releaseFrame?.(sequence); pending.clear() }
  const { matches, clock } = createFrameEndpoint(contents, surfaceToken, () => !stopped, monotonicMs)
  const flush = (): void => {
    timeline++
    budget.reset(); native.setRenderBudget?.(budget.value)
    native.resetTiming?.(timeline)
    if (binding && !contents.isDestroyed()) contents.send('playback:frame-flush', { ...binding, timeline })
  }
  const visibility = (): void => {
    const next = requested && binding !== null
    if (stopped || shown === next) return
    shown = next; flush(); native.setVisible(next)
  }
  const ready = (event: IpcMainEvent, value: unknown): void => {
    if (stopped || !matches(event, value)) return
    if (binding?.bindingToken !== value.bindingToken) clearPending()
    binding = { surfaceToken, bindingToken: value.bindingToken }
    if (native.directCpuFrames) native.connectCpuFramePort?.(contents, binding)
    flush(); visibility()
  }
  const removed = (event: IpcMainEvent, value: unknown): void => {
    if (!matches(event, value) || binding?.bindingToken !== value.bindingToken) return
    // Pixels have already been copied; no native memory is leased to renderer.
    binding = null; clearPending(); visibility(); native.disconnectCpuFramePort?.()
  }
  const released = (event: IpcMainEvent, value: unknown): void => {
    if (stopped || !matches(event, value)) return
    const sequence = (value as Binding & { sequence: number }).sequence
    if (pending.get(sequence)?.binding === value.bindingToken) { pending.delete(sequence); native.releaseFrame?.(sequence) }
  }
  const drawn = (event: IpcMainEvent, value: unknown): void => {
    if (stopped || !matches(event, value) || value.bindingToken !== binding?.bindingToken) return
    const v = value as Binding & { sequence: number; timeline: number; readyTime?: number; submittedTime?: number; cpuTimings?: Record<string, unknown> }
    const frame = pending.get(v.sequence)
    if (frame && frame.binding === v.bindingToken && frame.timeline === timeline && v.timeline === timeline && v.sequence > lastDrawn) {
      lastDrawn = v.sequence; submitted++
      if (process.env.JAVDEX_PLAYBACK_DIAGNOSTICS === '1' && v.cpuTimings) {
        for (const name of timingNames) {
          const value = v.cpuTimings[name]
          if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10000) continue
          const item = timings[name]; item.samples++; item.totalMs += value; item.maxMs = Math.max(item.maxMs, value)
        }
        if (submitted % 30 === 0) console.info('[playback-cpu-timings]', JSON.stringify(timings))
      }
      const now = monotonicMs()
      if (frame.start && frame.target && typeof v.readyTime === 'number' && typeof v.submittedTime === 'number'
        && Number.isFinite(v.readyTime) && Number.isFinite(v.submittedTime) && v.readyTime >= frame.start
        && v.submittedTime >= v.readyTime && v.submittedTime <= now + 10 && now - v.submittedTime < 1000) {
        lateness = v.submittedTime - frame.target
        const next = budget.observe(v.readyTime - frame.start, now)
        if (next !== undefined) native.setRenderBudget?.(next)
      }
    }
  }
  const destroy = (): void => {
    if (stopped) return
    stopped = true; clearInterval(timer)
    try { flush() } catch { /* The consumer can already be gone. */ }
    for (const [name, listener] of listeners) ipcMain.removeListener(name, listener)
    contents.removeListener('destroyed', gone); contents.removeListener('render-process-gone', gone)
    contents.removeListener('did-start-navigation', navigation)
    binding = null; pending.clear(); shown = requested = false
    native.destroy()
  }
  const fail = (message: string): void => {
    failure ??= new Error(message)
    try { destroy() } catch { console.warn('[playback] CPU host cleanup failed') }
  }
  const gone = (): void => fail('播放器页面已关闭')
  const navigation = (_event: unknown, _url: string, inPlace: boolean, main: boolean): void => { if (main && !inPlace) gone() }
  const receiverFailed = (event: IpcMainEvent, value: unknown): void => {
    if (matches(event, value) && value.bindingToken === binding?.bindingToken) fail('CPU 视频画面显示失败')
  }
  const guarded = (listener: (event: IpcMainEvent, value: unknown) => void) => (event: IpcMainEvent, value: unknown): void => {
    try { listener(event, value) }
    catch { fail('CPU 视频帧通道失败') }
  }
  const listeners: Array<[string, (event: IpcMainEvent, value: unknown) => void]> = [
    ['playback:shared-texture-ready', guarded(ready)], ['playback:shared-texture-removed', guarded(removed)],
    ['playback:shared-texture-failed', receiverFailed], ['playback:frame-clock', guarded(clock)],
    ['playback:cpu-frame-released', guarded(released)], ['playback:shared-texture-submitted', guarded(drawn)]
  ]
  const poll = (): void => {
    if (stopped) return
    try {
      if (shown && pending.size >= 2 && [...pending.values()].every(frame => Date.now() - frame.since > 5000))
        throw new Error('CPU 视频帧消费超时')
      const start = monotonicMs()
      const frame = native.nextFrame(shown && pending.size < 2)
      const direct = native.directCpuFrames === true
      if (!frame || !shown || !binding) return
      if (!Number.isSafeInteger(frame.sequence) || frame.sequence <= lastSequence
        || ![frame.width, frame.height, frame.stride, frame.size].every(Number.isSafeInteger)
        || frame.width < 1 || frame.width > 8192 || frame.height < 1 || frame.height > 8192
        || frame.stride < frame.width * 4 || frame.stride > 32768 || frame.stride % 64 !== 0
        || frame.size > 256 * 1024 * 1024 || frame.size !== frame.stride * frame.height
        || (direct ? typeof frame.cpuChannelId !== 'string' || frame.pixels !== undefined
          : frame.cpuChannelId !== undefined || !Buffer.isBuffer(frame.pixels) || frame.pixels.length !== frame.size) || !Number.isFinite(frame.delayUs))
        throw new Error(`Invalid ${label} CPU frame`)
      lastSequence = frame.sequence
      if (frame.timeline !== undefined && frame.timeline !== timeline) { native.releaseFrame?.(frame.sequence); return }
      pending.set(frame.sequence, { binding: binding.bindingToken, since: Date.now(), timeline,
        start: frame.renderStartUs ? frame.renderStartUs / 1000 : undefined, target: frame.targetTimeUs ? frame.targetTimeUs / 1000 : undefined })
      contents.send('playback:cpu-frame', { ...binding, ...frame, timeline,
        targetTime: frame.targetTimeUs !== undefined ? Math.max(0, frame.targetTimeUs / 1000)
          : frame.delayUs > 0 && frame.delayUs <= 100000 ? start + frame.delayUs / 1000 : 0 })
    } catch (error) { fail(error instanceof Error ? error.message : 'CPU 视频帧生产失败') }
  }
  const snapshot = (consume: boolean): NativePlaybackState => ({ ...(consume ? native.state() : native.inspect()),
    sharedTextureSurface: surfaceToken,
    displayProbe: 'not-applicable', presentedFrames: undefined, submittedFrames: submitted, frameTimeline: timeline,
    renderBudgetMs: budget.value, submissionLatenessMs: lateness })
  return {
    create(bounds: Bounds): void {
      stopped = false
      native.create({ ...bounds, scale: bounds.scale ?? 1 })
      for (const [name, listener] of listeners) ipcMain.on(name, listener)
      contents.on('destroyed', gone); contents.on('render-process-gone', gone); contents.on('did-start-navigation', navigation)
      timer = setInterval(poll, 8); timer.unref()
    },
    setBounds(bounds: Bounds): void {
      const next = `${bounds.width}:${bounds.height}:${bounds.scale ?? 1}`
      if (next !== dimensions) { dimensions = next; native.setBounds({ ...bounds, scale: bounds.scale ?? 1 }); flush() }
    },
    setVisible(value: boolean): void { requested = value; visibility() },
    captureCover: (note?: (seconds: number) => void) => native.captureCover!(note),
    command(args: string[], generated = false): void {
      native.command(args, generated)
      if (!generated && (['loadfile', 'seek', 'stop'].includes(args[0]) || args[0] === 'set' && ['pause', 'speed'].includes(args[1]))) flush()
    },
    generatedSubtitles: native.generatedSubtitles.bind(native),
    state(): NativePlaybackState { if (failure) throw failure; return snapshot(true) },
    inspect(): NativePlaybackState { if (failure) throw failure; return snapshot(false) },
    render(): void { if (failure) throw failure },
    destroy
  }
}
