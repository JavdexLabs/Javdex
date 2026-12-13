import assert from 'node:assert/strict'
import { it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import type { DesktopAppearance } from '@shared/desktop/appearance'
import { readCachedAppearance } from '../theme'

it('applies changes immediately, serializes writes and rolls back to the last confirmed appearance', async (t) => {
  const classic: DesktopAppearance = { theme: 'slate', appearanceMode: 'classic', glassTone: 'day' }
  const day: DesktopAppearance = { ...classic, appearanceMode: 'glass' }
  const night: DesktopAppearance = { ...day, glassTone: 'night' }
  const storage = new Map<string, string>()
  const dataset: Record<string, string> = {}
  const requests: { patch: DesktopAppearance; accept: () => void; reject: () => void }[] = []
  const settings = {
    get: async () => ({ ...classic, privacyModeEnabled: true, privacyModeScopes: ['covers'] }),
    update: (patch: DesktopAppearance) => new Promise<void>((accept, reject) => {
      requests.push({ patch, accept, reject: () => reject(new Error('write failed')) })
    })
  }
  const globals = {
    React,
    window: { api: { settings } },
    document: { documentElement: { dataset } },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value)
    }
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const { ThemeProvider, useTheme } = await import('./ThemeProvider')
  let current!: ReturnType<typeof useTheme>
  function Consumer() {
    current = useTheme()
    return null
  }
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => { renderer = TestRenderer.create(<ThemeProvider><Consumer /></ThemeProvider>) })
  t.after(() => renderer.unmount())
  assert.equal(dataset.theme, 'slate')
  assert.equal(dataset.privacyCovers, 'true')
  assert.deepEqual(readCachedAppearance(), classic)
  assert.equal(requests.length, 0)

  let first!: Promise<void>
  let second!: Promise<void>
  await act(async () => {
    first = current.setAppearance(day)
    second = current.setAppearance(night)
  })
  assert.equal(dataset.theme, 'glass-night')
  assert.deepEqual(readCachedAppearance(), classic)
  assert.deepEqual(requests.map(r => r.patch), [day])
  await act(async () => {
    requests[0].accept()
    await first
  })
  assert.deepEqual(readCachedAppearance(), day)
  assert.equal(dataset.theme, 'glass-night')
  assert.deepEqual(requests[1].patch, night)
  await act(async () => {
    requests[1].reject()
    await assert.rejects(second, /write failed/)
  })
  assert.deepEqual(current.appearance, day)
  assert.equal(dataset.theme, 'glass-day')
  assert.deepEqual(readCachedAppearance(), day)
  assert.equal(dataset.privacyCovers, 'true')

  await act(async () => {
    first = current.setAppearance(classic)
    second = current.setAppearance(night)
  })
  await act(async () => {
    requests[2].reject()
    await first
  })
  assert.equal(dataset.theme, 'glass-night')
  assert.deepEqual(readCachedAppearance(), day)
  await act(async () => {
    requests[3].accept()
    await second
  })
  assert.deepEqual(current.appearance, night)
  assert.deepEqual(readCachedAppearance(), night)
})
