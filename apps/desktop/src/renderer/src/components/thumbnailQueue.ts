/** A detached img can still finish its media:// request in Electron. Only
 * assign src when a slot is available, so unmounted rows can leave the queue. */
export class ThumbnailQueue {
  private readonly pending = new Map<HTMLImageElement, string>()
  private readonly preloads = new Map<HTMLImageElement, string>()
  private active = 0
  private scheduled = false

  constructor(private readonly limit: number) {}

  enqueue(image: HTMLImageElement, src: string): () => void {
    this.pending.set(image, src)
    this.schedule()
    return () => { this.pending.delete(image) }
  }

  preload(sources: string[]): () => void {
    const images = sources.map(src => {
      const image = new Image()
      image.fetchPriority = 'low'
      // Fetching alone can leave the entire first screen to decode on click.
      image.addEventListener('load', () => { void image.decode().catch(() => {}) }, { once: true })
      this.preloads.set(image, src)
      return image
    })
    this.schedule()
    return () => { for (const image of images) this.preloads.delete(image) }
  }

  private schedule(): void {
    if (this.scheduled || this.active >= this.limit || (!this.pending.size && !this.preloads.size)) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      // Read geometry in one pass before assigning any sources. Re-evaluate
      // after each batch since overscan rows may have moved into view.
      const batch = Array.from(this.pending, ([image, src]) => {
        const rect = image.getBoundingClientRect()
        const distance = Math.max(0, -rect.bottom, rect.top - window.innerHeight)
        return { image, src, distance }
      })
      batch.sort((a, b) => a.distance - b.distance)
      for (const { image, src } of batch) {
        if (this.active >= this.limit) break
        this.pending.delete(image)
        this.start(image, src)
      }
      // Only use spare capacity for the next page. Keep slots free for a
      // direction change or navigation even on a slow connection.
      for (const [image, src] of this.preloads) {
        if (this.active >= Math.min(2, this.limit)) break
        this.preloads.delete(image)
        this.start(image, src)
      }
    })
  }

  private start(image: HTMLImageElement, src: string): void {
    this.active++
    const finish = (): void => {
      clearTimeout(timeout)
      image.removeEventListener('load', finish)
      image.removeEventListener('error', finish)
      this.active--
      this.schedule()
    }
    // Don't let a stalled share or a discarded element block future grids.
    const timeout = setTimeout(finish, 15000)
    image.addEventListener('load', finish)
    image.addEventListener('error', finish)
    image.src = src
    // A recently displayed image can be available synchronously in Chromium.
    if (image.complete && image.naturalWidth > 0) finish()
  }
}
