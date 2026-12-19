import assert from 'node:assert/strict'
import { it } from 'node:test'
import { ThumbnailQueue } from './thumbnailQueue'

const started: string[] = []
const loads: TestImage[] = []
class TestImage extends EventTarget {
  top = 0
  complete = false
  naturalWidth = 0
  getBoundingClientRect() { return { top: this.top, bottom: this.top + 100 } }
  decode() { return Promise.resolve() }
  set src(value: string) { started.push(value); loads.push(this) }
}
Object.defineProperty(globalThis, 'window', { configurable: true, value: { innerHeight: 600 } })
Object.defineProperty(globalThis, 'Image', { configurable: true, value: TestImage })

function image(top: number): HTMLImageElement {
  const element = new TestImage()
  element.top = top
  return element as unknown as HTMLImageElement
}

it('prioritizes visible rows and drops queued cards when the viewport changes', async () => {
  started.length = 0
  const queue = new ThumbnailQueue(1)
  const below = image(800), visible = image(10), above = image(-120)
  queue.enqueue(below, 'below')
  const detach = queue.enqueue(visible, 'visible')
  const discard = queue.enqueue(image(20), 'obsolete')
  queue.enqueue(above, 'above')
  await Promise.resolve()
  assert.deepEqual(started, ['visible'])
  detach()
  discard()
  Object.assign(below, { top: 300 })
  await Promise.resolve()
  assert.deepEqual(started, ['visible'], 'detached loads still occupy a slot')
  visible.dispatchEvent(new Event('load'))
  await Promise.resolve()
  assert.deepEqual(started, ['visible', 'below'])
  below.dispatchEvent(new Event('error'))
  await Promise.resolve()
  assert.deepEqual(started, ['visible', 'below', 'above'])
  above.dispatchEvent(new Event('load'))
})

it('does not serialize memory cache hits behind load events', async () => {
  started.length = 0
  const queue = new ThumbnailQueue(1)
  const cached = Object.assign(image(0), { complete: true, naturalWidth: 80 })
  const fresh = image(100)
  queue.enqueue(cached, 'cached')
  queue.enqueue(fresh, 'fresh')
  await Promise.resolve()
  assert.deepEqual(started, ['cached', 'fresh'])
  fresh.dispatchEvent(new Event('load'))
})

it('leaves capacity for newly mounted rows and cancels preloads on a page change', async () => {
  started.length = 0
  loads.length = 0
  const queue = new ThumbnailQueue(4)
  const cancel = queue.preload(['a', 'b', 'c'])
  await Promise.resolve()
  assert.deepEqual(started, ['a', 'b'])
  queue.enqueue(image(0), 'visible')
  await Promise.resolve()
  assert.deepEqual(started, ['a', 'b', 'visible'])
  cancel()
  for (const load of loads) load.dispatchEvent(new Event('load'))
  await Promise.resolve()
  assert.deepEqual(started, ['a', 'b', 'visible'])
})

it('unblocks the grid after a stalled request without double releasing on a late load', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  started.length = 0
  const queue = new ThumbnailQueue(1)
  const stalled = image(0), next = image(100), last = image(200)
  queue.enqueue(stalled, 'stalled')
  queue.enqueue(next, 'next')
  queue.enqueue(last, 'last')
  await Promise.resolve()
  t.mock.timers.tick(15000)
  await Promise.resolve()
  stalled.dispatchEvent(new Event('load'))
  await Promise.resolve()
  assert.deepEqual(started, ['stalled', 'next'])
  next.dispatchEvent(new Event('load'))
  await Promise.resolve()
  assert.deepEqual(started, ['stalled', 'next', 'last'])
  last.dispatchEvent(new Event('load'))
})
