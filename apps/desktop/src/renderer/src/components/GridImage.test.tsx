import assert from 'node:assert/strict'
import { it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { ThemeProvider } from './ThemeProvider'
import { useNextPageThumbnails } from './GridImage'

const requests: string[] = []
class CachedImage extends EventTarget {
  complete = true
  naturalWidth = 100
  set src(value: string) { requests.push(value) }
}
Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
Object.defineProperty(globalThis, 'Image', { configurable: true, value: CachedImage })
Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset: {} } } })
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { api: { settings: { get: async () => ({ privacyModeEnabled: true, privacyModeScopes: ['actressDefaultAvatar'] }) } } }
})

function Page({ start }: { start?: number }): null {
  useNextPageThumbnails({ start, pageSize: 50, totalCount: 152, visibleCount: 50 }, index => `media://avatars/${index}.jpg?size=320`)
  return null
}

it('warms only the current destination, caps speculative work and cancels it in privacy mode', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => { renderer = TestRenderer.create(<Page start={50} />) })
  act(() => renderer.update(<Page start={100} />))
  assert.deepEqual(requests, [])
  t.mock.timers.tick(250)
  await Promise.resolve()
  assert.deepEqual(requests, Array.from({ length: 24 }, (_, i) => `media://avatars/${100 + i}.jpg?size=320`))
  requests.length = 0
  act(() => renderer.update(<Page start={150} />))
  t.mock.timers.tick(250)
  await Promise.resolve()
  assert.deepEqual(requests, ['media://avatars/150.jpg?size=320', 'media://avatars/151.jpg?size=320'])
  requests.length = 0
  act(() => renderer.update(<Page />))
  t.mock.timers.tick(250)
  await Promise.resolve()
  assert.deepEqual(requests, [])
  await act(async () => { renderer.update(<ThemeProvider><Page start={150} /></ThemeProvider>) })
  t.mock.timers.tick(250)
  await Promise.resolve()
  assert.deepEqual(requests, [])
  act(() => renderer.unmount())
})
