import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })

const storage = new Map<string, string>()
let resolveSettings: ((settings: Record<string, unknown>) => void) | null = null

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
    setItem: (key: string, value: string) => storage.set(key, value)
  }
})
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    api: {
      settings: {
        get: () =>
          new Promise<Record<string, unknown>>((resolve) => {
            resolveSettings = resolve
          }),
        update: async (patch: Record<string, unknown>) => patch
      }
    }
  }
})
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { documentElement: { dataset: {} } }
})

let renderer: TestRenderer.ReactTestRenderer | null = null

afterEach(() => {
  renderer?.unmount()
  renderer = null
  resolveSettings = null
  storage.clear()
})

describe('DisplayModeProvider', () => {
  it('uses the last confirmed cover layout on the first render and reconciles it with settings', async (t) => {
    const { DisplayModeProvider, useDisplayMode } = await import('./DisplayModeContext')
    let display!: ReturnType<typeof useDisplayMode>
    function Harness() { display = useDisplayMode(); return null }
    const mount = async () => {
      await act(async () => {
        renderer?.unmount()
        renderer = TestRenderer.create(<DisplayModeProvider><Harness /></DisplayModeProvider>)
      })
    }
    await mount()
    await act(async () => resolveSettings?.({ coverDisplayMode: 'landscape', coverSizePreset: 'lg' }))
    t.mock.method(window.api.settings, 'update', async (value: object) => {
      if ('coverDisplayMode' in value) throw new Error('write failed')
      return value
    })
    await act(async () => {
      await display.persistCoverSize('xl')
      assert.equal(await display.persistCoverMode('portrait'), false)
    })
    await mount()
    assert.equal(display.mode, 'landscape')
    assert.equal(display.coverSize, 'xl')
    await act(async () => resolveSettings?.({ coverDisplayMode: 'portrait', coverSizePreset: 'sm' }))
    assert.equal(display.mode, 'portrait')
    assert.equal(display.coverSize, 'sm')
  })

  it('keeps a toolbar ratio chosen during startup and restores the saved ratio if a later write fails', async (t) => {
    const { DisplayModeProvider, useDisplayMode } = await import('./DisplayModeContext')
    storage.set('coverDisplayMode', 'landscape')
    let finish!: (value: object) => void
    let fail!: (reason: Error) => void
    const update = t.mock.method(window.api.settings, 'update', () => new Promise<object>((resolve, reject) => {
      finish = resolve
      fail = reject
    }))
    let display!: ReturnType<typeof useDisplayMode>
    function Harness() { display = useDisplayMode(); return null }
    await act(async () => { renderer = TestRenderer.create(<DisplayModeProvider><Harness /></DisplayModeProvider>) })
    assert.equal(display.mode, 'landscape')
    act(() => { void display.persistCoverMode('portrait') })
    await act(async () => resolveSettings?.({ coverDisplayMode: 'portrait' }))
    assert.equal(display.mode, 'portrait')
    assert.deepEqual(update.mock.calls.map(call => call.arguments), [[{ coverDisplayMode: 'portrait' }]])
    await act(async () => finish({ coverDisplayMode: 'portrait' }))
    assert.equal(storage.has('coverDisplayMode'), false)

    act(() => { void display.persistCoverMode('landscape') })
    assert.equal(display.mode, 'landscape')
    await act(async () => fail(new Error('write failed')))
    assert.equal(display.mode, 'portrait')
    assert.equal(display.coverSize, 'md')
  })

  it('preserves the latest choice across out-of-order saves and restores the last saved size on failure', async (t) => {
    const { DisplayModeProvider, useDisplayMode } = await import('./DisplayModeContext')
    const requests: { resolve: (value: object) => void; reject: () => void }[] = []
    t.mock.method(window.api.settings, 'update', () => new Promise<object>((resolve, reject) => {
      requests.push({ resolve, reject })
    }))
    let display!: ReturnType<typeof useDisplayMode>
    function Harness() { display = useDisplayMode(); return null }
    await act(async () => { renderer = TestRenderer.create(<DisplayModeProvider><Harness /></DisplayModeProvider>) })
    act(() => { void display.persistListPageSize(20); void display.persistListPageSize(50) })
    await act(async () => requests[1].resolve({ listPageSize: 50 }))
    await act(async () => requests[0].resolve({ listPageSize: 20 }))
    assert.equal(display.listPageSize, 50)
    act(() => { void display.persistListPageSize(100) })
    await act(async () => requests[2].reject())
    assert.equal(display.listPageSize, 50)
  })

  it('loads and exposes the application-wide cover mode', async () => {
    const { DisplayModeProvider, useDisplayMode } = await import('./DisplayModeContext')

    function Harness(): JSX.Element {
      const { mode, coverSize, listLoadMode, listPageSize } = useDisplayMode()
      return (
        <span
          data-mode={mode}
          data-cover-size={coverSize}
          data-load-mode={listLoadMode}
          data-page-size={listPageSize}
        >
          {mode}
        </span>
      )
    }

    await act(async () => {
      renderer = TestRenderer.create(
        <DisplayModeProvider>
          <Harness />
        </DisplayModeProvider>
      )
      await Promise.resolve()
    })
    assert.ok(renderer)
    assert.equal(renderer.root.findByType('span').props['data-mode'], 'portrait')
    assert.equal(renderer.root.findByType('span').props['data-cover-size'], 'md')
    assert.equal(renderer.root.findByType('span').props['data-load-mode'], 'scroll')
    assert.equal(renderer.root.findByType('span').props['data-page-size'], 100)

    await act(async () => {
      resolveSettings?.({
        coverDisplayMode: 'landscape',
        coverSizePreset: 'lg',
        listLoadMode: 'paged',
        listPageSize: 50,
        showVideoResourceTypeBadges: false
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    assert.equal(renderer.root.findByType('span').props['data-mode'], 'landscape')
    assert.equal(renderer.root.findByType('span').props['data-cover-size'], 'lg')
    assert.equal(renderer.root.findByType('span').props['data-load-mode'], 'paged')
    assert.equal(renderer.root.findByType('span').props['data-page-size'], 50)
  })
})
