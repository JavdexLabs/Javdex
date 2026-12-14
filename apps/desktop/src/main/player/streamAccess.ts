import { setTimeout as delay } from 'node:timers/promises'

export type StreamPriority = 'realtime' | 'interactive' | 'background'
const rank = { realtime: 0, interactive: 1, background: 2 }
interface Waiter { priority: StreamPriority; start(): void }
interface Lane { queue: Waiter[]; running: boolean }
interface Penalty { until: number; strikes: number }

/** Schedule desktop readers by entry origin. Never retain signed paths or stall the player itself. */
export function createStreamAccess() {
  const lanes = new Map<string, Lane>()
  const penalties = new Map<string, Penalty>()
  const requests = new Map<string, number[]>()
  let busy = false
  let interrupt = new AbortController()
  const paused = new Set<() => void>()

  function playback(value: boolean): void {
    if (busy === value) return
    busy = value
    if (busy) interrupt.abort()
    else {
      interrupt = new AbortController()
      for (const resume of paused) resume()
    }
  }

  // Cover capture and batch inspection may be interrupted by playback. Reopen them on idle.
  async function onIdle<T>(signal: AbortSignal, work: (active: AbortSignal) => Promise<T>): Promise<T> {
    for (;;) {
      signal.throwIfAborted()
      if (busy) {
        await new Promise<void>((resolve, reject) => {
          const abort = () => { paused.delete(resume); reject(signal.reason) }
          const resume = () => { paused.delete(resume); signal.removeEventListener('abort', abort); resolve() }
          paused.add(resume)
          signal.addEventListener('abort', abort, { once: true })
        })
        continue
      }
      const playing = interrupt.signal
      try { return await work(AbortSignal.any([signal, playing])) }
      catch (error) {
        if (!playing.aborted || signal.aborted) throw error
      }
    }
  }

  function check(origin: string): void {
    const penalty = penalties.get(origin)
    if (penalty && penalty.until > Date.now()) {
      throw new StreamAccessError('视频源请求已暂停，请在 ' + Math.ceil((penalty.until - Date.now()) / 1000) + ' 秒后重试')
    }
  }

  // Even valid tiny ranges and redirect chains must not create an unbounded request burst.
  async function beforeRequest(origin: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted()
      check(origin)
      const now = performance.now()
      const starts = requests.get(origin) ?? []
      while (starts.length && starts[0] <= now - 1000) starts.shift()
      if (starts.length < 24) {
        starts.push(now)
        if (requests.size >= 256 && !requests.has(origin)) requests.delete(requests.keys().next().value!)
        requests.set(origin, starts)
        return
      }
      await delay(Math.ceil(starts[0] + 1000 - now), undefined, { signal })
    }
  }

  function backoff(origin: string, retryAfter?: string): void {
    const now = Date.now()
    const old = penalties.get(origin)
    const strikes = old && old.until + 60000 > now ? Math.min(6, old.strikes + 1) : 1
    const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : NaN
    const requested = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(retryAfter ?? '')
    const until = Math.max(now + 1000 * 2 ** strikes, Number.isFinite(requested) ? requested : 0, old?.until ?? 0)
    for (const [key, value] of penalties) if (value.until + 60000 < now) penalties.delete(key)
    if (!old && penalties.size >= 256) penalties.delete(penalties.keys().next().value!)
    penalties.set(origin, { until, strikes })
  }

  function run<T>(locator: string, priority: StreamPriority, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const origin = new URL(locator).origin
    return new Promise<T>((resolve, reject) => {
      signal.throwIfAborted()
      check(origin)
      const lane: Lane = lanes.get(origin) ?? { queue: [], running: false }
      lanes.set(origin, lane)
      const pump = () => {
        if (lane.running) return
        const next = lane.queue.shift()
        if (!next) { lanes.delete(origin); return }
        lane.running = true
        next.start()
      }
      const abort = () => {
        const index = lane.queue.indexOf(waiter)
        if (index >= 0) lane.queue.splice(index, 1)
        reject(signal.reason)
      }
      const waiter: Waiter = { priority, start: () => {
        signal.removeEventListener('abort', abort)
        void Promise.resolve().then(() => {
          signal.throwIfAborted()
          check(origin)
          return work()
        }).then(resolve, reject).finally(() => { lane.running = false; pump() })
      } }
      signal.addEventListener('abort', abort, { once: true })
      lane.queue.push(waiter)
      lane.queue.sort((a, b) => rank[a.priority] - rank[b.priority])
      pump()
    })
  }
  return { run, playback, onIdle, check, beforeRequest, backoff }
}

export class StreamAccessError extends Error {}
export const streamAccess = createStreamAccess()
