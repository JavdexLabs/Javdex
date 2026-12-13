import assert from 'node:assert/strict'
import { it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PersonalCoverCommand } from '@shared/mediaLibraryTypes'

it('previews a scoped batch before submitting its token and allows cancelling the running job', async () => {
  const calls: PersonalCoverCommand[] = []
  let running = false
  const personalCovers = async (command: PersonalCoverCommand) => {
    calls.push(command)
    if (command.action === 'start') running = true
    if (command.action === 'cancel') running = false
    return { running, total: 3, saved: 0, failed: 0, skipped: 0, cancelled: false, token: 'test-preview' }
  }
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { api: { mediaLibraries: { personalCovers } } }
  })
  const { default: Panel } = await import('./PersonalCoverPanel')
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })
  let view!: TestRenderer.ReactTestRenderer
  await act(async () => {
    view = TestRenderer.create(
      <QueryClientProvider client={client}>
        <Panel disabled={false} libraryId={9} />
      </QueryClientProvider>
    )
  })
  const click = async (name: string) => {
    const button = view.root.findAllByType('button').find((b) =>
      b.findAllByType('span').some((s) => s.children.join('').includes(name))
    )
    assert.ok(button, name)
    assert.equal(button.props.disabled, false)
    await act(async () => {
      button.props.onClick()
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
  }
  try {
    await click('预览补齐范围')
    assert.equal(running, false)
    await click('确认补齐 3 部')
    assert.equal(running, true)
    await click('取消任务')
    assert.deepEqual(calls.filter((c) => c.action !== 'status'), [
      { libraryId: 9, action: 'preview' },
      { libraryId: 9, action: 'start', token: 'test-preview' },
      { libraryId: 9, action: 'cancel' }
    ])
  } finally {
    view.unmount()
    client.clear()
  }
})
