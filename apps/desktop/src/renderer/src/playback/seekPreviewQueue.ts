interface Frame { image: string; seconds: number; exact: boolean }
const bucket = (seconds: number) => Math.floor(seconds / 2)

/** One hover target, one decoder request and a session-local LRU of compressed thumbnails. */
export function createSeekPreviewQueue(
  read: (seconds: number, exact: boolean) => Promise<string | null>,
  display: (image: string | null) => void,
  cancelNetwork?: () => void
) {
  const frames = new Map<number, Frame>()
  let bytes = 0
  let target: { seconds: number; x: number } | null = null
  let lastX: number | undefined
  let generation = 0
  let running = false
  let readingKey: number | undefined
  let pending: 'fast' | 'exact' | null = null
  let fast: ReturnType<typeof setTimeout> | undefined
  let settled: ReturnType<typeof setTimeout> | undefined

  function cancelRead(): void {
    if (!cancelNetwork || readingKey == null) return
    readingKey = undefined
    generation++
    cancelNetwork()
  }

  function cache(frame: Frame): void {
    const key = bucket(frame.seconds)
    const old = frames.get(key)
    if (old) { bytes -= old.image.length * 2; frames.delete(key) }
    frames.set(key, frame)
    bytes += frame.image.length * 2
    while (frames.size > 120 || bytes > 4 * 1024 * 1024) {
      const [first, value] = frames.entries().next().value!
      frames.delete(first)
      bytes -= value.image.length * 2
    }
  }

  async function pump(): Promise<void> {
    if (running || !pending || target == null) return
    const { seconds, x } = target
    const request = generation
    const exact = pending === 'exact'
    pending = null
    if (!exact && frames.has(bucket(seconds))) return
    running = true
    readingKey = bucket(seconds)
    try {
      const image = await read(seconds, exact)
      if (!image || target == null || request !== generation) return
      cache({ image, seconds, exact })
      // A slow keyframe may arrive between pointer events. Never replace a cached target.
      const nearby = bucket(target.seconds) === bucket(seconds) ||
        (settled != null && !frames.has(bucket(target.seconds)) && Math.abs(x - target.x) <= 16)
      if (target.seconds === seconds || !exact && nearby || cancelNetwork && bucket(target.seconds) === bucket(seconds)) {
        lastX = x
        display(image)
      }
    } catch { /* Keep the time label available when the reader is unavailable. */ }
    finally { readingKey = undefined; running = false; void pump() }
  }

  function move(seconds: number, x: number): void {
    if (seconds === target?.seconds) return
    target = { seconds, x }
    if (pending === 'exact') pending = null
    clearTimeout(settled)
    settled = undefined
    const key = bucket(seconds)
    if (readingKey !== key) cancelRead()
    const hit = frames.get(key)
    if (hit) {
      lastX = x
      display(hit.image)
      frames.delete(key)
      frames.set(key, hit)
      if (cancelNetwork || hit.exact && hit.seconds === seconds) return
    } else if (lastX != null && (cancelNetwork || Math.abs(x - lastX) > 48)) {
      // Hold the preceding frame between nearby samples, but never across a large jump.
      lastX = undefined
      display(null)
    }
    if (cancelNetwork && readingKey === key) return
    if (!cancelNetwork && !hit && !fast && pending !== 'fast') {
      // Throttle motion without postponing every request until the pointer stops.
      fast = setTimeout(() => { fast = undefined; pending = 'fast'; void pump() }, 80)
    }
    settled = setTimeout(() => {
      settled = undefined
      if (lastX != null && !frames.has(key)) {
        lastX = undefined
        display(null)
      }
      pending = 'exact'
      void pump()
    }, cancelNetwork ? 600 : 200)
  }

  function hide(): void {
    cancelRead()
    generation++
    target = null
    lastX = undefined
    pending = null
    clearTimeout(fast)
    clearTimeout(settled)
    fast = undefined
    settled = undefined
  }
  return { move, hide }
}
