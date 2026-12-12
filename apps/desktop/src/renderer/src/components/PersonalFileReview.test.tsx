import assert from 'node:assert/strict'
import { it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PAGE_SIZE_MAX } from '@shared/protocol/limits'
import type { MediaLibraryDetail, PersonalReview } from '@shared/mediaLibraryTypes'

it('retains same-directory selections across pages and submits the selected file IDs only', async () => {
  const file = (id: number, directory = '旅行') => ({
    id,
    rootId: 1,
    name: id + '.mp4',
    directory,
    size: 100
  })
  const library = {
    id: 9,
    roots: [{ id: 1, path: '/media' }],
    hasMorePersonalCandidates: true,
    personalCandidates: [file(11), file(12)]
  } as MediaLibraryDetail
  const requests: PersonalReview[] = []
  const mediaLibraries = {
    get: async (id: number, offset: number) => {
      assert.deepEqual([id, offset], [9, PAGE_SIZE_MAX])
      return {
        ...library,
        hasMorePersonalCandidates: false,
        personalCandidates: [file(21), file(22, '日常')]
      }
    },
    reviewFiles: async (request: PersonalReview) => {
      requests.push(request)
    }
  }
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      setTimeout,
      clearTimeout,
      api: { mediaLibraries, videos: { list: async () => ({ items: [] }) } }
    }
  })
  const { default: Review } = await import('./PersonalFileReview')
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  let view!: TestRenderer.ReactTestRenderer
  await act(async () => {
    view = TestRenderer.create(
      <QueryClientProvider client={client}>
        <Review disabled={false} library={library} refresh={async () => undefined} />
      </QueryClientProvider>
    )
  })
  const click = async (name: string) => {
    const button = view.root
      .findAllByType('button')
      .find((item) => item.findAllByType('span').some((span) => span.children.join('').includes(name)))
    assert.ok(button && !button.props.disabled, name)
    await act(async () => {
      button.props.onClick()
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
  }
  const boxes = () => view.root.findAllByType('input').filter((el) => el.props.type === 'checkbox')
  try {
    act(() => boxes()[1].props.onChange())
    await click('下一页')
    assert.ok(boxes()[1].props.disabled)
    act(() => boxes()[0].props.onChange())
    await click('新建为一部影片')
    assert.deepEqual(requests, [{ libraryId: 9, action: 'create', fileIds: [12, 21] }])
  } finally {
    view.unmount()
    client.clear()
  }
})
