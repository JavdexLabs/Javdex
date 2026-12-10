import assert from 'node:assert/strict'
import { it } from 'node:test'
import React, { createRef } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { FilterPanelShell } from './FilterPanelContent'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })

it('keeps the filter inside the workspace as the player docks and the toolbar reflows', (t) => {
  let workspaceBottom = 640
  let anchorBottom = 152
  const workspace = { getBoundingClientRect: () => ({ bottom: workspaceBottom }) }
  const anchor = { getBoundingClientRect: () => ({ bottom: anchorBottom }) }
  const properties = new Map<string, string>()
  const observed = new Set<unknown>()
  let resize: () => void
  class Observer {
    constructor(callback: () => void) { resize = callback }
    observe(element: unknown): void { observed.add(element) }
    disconnect(): void { observed.clear() }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: Observer })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'ResizeObserver', original)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
  })

  let renderer: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<FilterPanelShell panelRef={createRef<HTMLDivElement>()} />, {
      createNodeMock: () => ({
        parentElement: anchor,
        closest: (selector: string) => selector === 'main' ? workspace : null,
        style: { setProperty: properties.set.bind(properties) }
      })
    })
  })
  assert.ok(observed.has(workspace) && observed.has(anchor))
  assert.equal(properties.get('--filter-space'), '488px')
  workspaceBottom = 532
  resize!()
  assert.equal(properties.get('--filter-space'), '380px')
  anchorBottom = 104
  resize!()
  assert.equal(properties.get('--filter-space'), '428px')
  act(() => renderer.unmount())
  assert.equal(observed.size, 0)
})
