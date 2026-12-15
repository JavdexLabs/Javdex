import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import type { VideoDetail, VideoEditInput } from '@shared/videoTypes'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  api: { videos: {} }, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout
} })
Object.defineProperty(globalThis, 'document', { configurable: true, value: {
  activeElement: null, body: { style: { overflow: '' } }
} })

let renderer: TestRenderer.ReactTestRenderer
afterEach(() => { act(() => renderer?.unmount()) })

const original = { label: '相册', url: 'https://example.org/photos' }
async function openEditor(overrides: Partial<VideoDetail> = {}) {
  const { default: EditMetadataModal } = await import('./EditMetadataModal')
  const video: VideoDetail = {
    id: 1, personal: true, code: '', title: '海边', original_title: null, summary: '夏日', release_date: '2025-06',
    cover_path: null, poster_path: null, maker: null, publisher: null, director: null, series: null,
    maker_organization_id: null, publisher_organization_id: null, director_id: null, series_id: null,
    duration_seconds: null, resolved_duration_seconds: null, rating: 0, scraped_status: 0,
    last_scraped_at: null, updated_at: null, add_time: '2025-06-01T00:00:00.000Z',
    actresses: [], tags: [], resources: [], assets: [], external_stats: [],
    links: [{ ...original, position: 0 }], ...overrides
  }
  const saves: VideoEditInput[] = []
  act(() => {
    renderer = TestRenderer.create(<EditMetadataModal video={video} onCancel={() => {}}
      onSave={async fields => { saves.push(fields) }} />)
  })
  const input = (name: string) => renderer.root.find(node => node.type === 'input' &&
    (node.props['aria-label'] === name || node.props.id === name))
  const button = (name: string) => renderer.root.find(node => node.type === 'button' &&
    (node.props['aria-label'] === name || node.findAllByType('span').some(span => span.children.includes(name))))
  const change = (name: string, value: string) => act(() => { input(name).props.onChange({ target: { value } }) })
  const click = (name: string) => act(() => { button(name).props.onClick() })
  const save = async () => { await act(async () => { button('保存').props.onClick() }) }
  return { saves, input, button, change, click, save }
}

test('personal metadata supports editing, adding, ordering and clearing links without submitting studio fields', async () => {
  const { saves, input, button, change, click, save } = await openEditor()
  assert.equal(input('链接 1 地址').props.value, original.url)
  change('video-edit-title', ' ')
  assert.equal(button('保存').props.disabled, true)
  change('video-edit-title', '海边散步')
  change('链接 1 名称', '照片')
  click('添加链接')
  change('链接 2 名称', '游记')
  change('链接 2 地址', 'https://example.org/trip')
  click('上移链接 2')
  click('添加链接')
  await save()
  assert.deepEqual(saves[0], {
    title: '海边散步', summary: '夏日',
    links: [{ label: '游记', url: 'https://example.org/trip' }, { ...original, label: '照片' }]
  })
  click('删除链接 1')
  click('删除链接 1')
  await save()
  assert.deepEqual(saves[1].links, [])
})

for (const personal of [true, false]) {
  test(`pending ${personal ? 'personal' : 'studio'} metadata only allows related link changes`, async () => {
    const { saves, change, save } = await openEditor({ personal, has_pending_scrape: true, title: null })
    change('链接 1 地址', 'https://example.org/new')
    await save()
    assert.deepEqual(saves, [{ links: [{ ...original, url: 'https://example.org/new' }] }])
  })
}
