import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import TestRenderer, { act, type ReactTestRendererJSON } from 'react-test-renderer'
import { DEFAULT_EDITION_RECOGNITION, DEFAULT_UNCENSORED_PREFIXES } from '@shared/editionRecognition'
import type { CreateMediaLibraryInput, MediaLibraryDetail } from '@shared/mediaLibraryTypes'

Object.defineProperty(globalThis, 'React', {
  configurable: true,
  value: React
})

let createInput: CreateMediaLibraryInput | null = null
let createFailure: Error | null = null
let renderer: TestRenderer.ReactTestRenderer | null = null

const createdLibrary = {
  id: 8,
  name: 'NAS 收藏',
  activeRootCount: 2
} as MediaLibraryDetail

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    api: {
      mediaLibraries: {
        browseMount: async () => ({
          mounts: [],
          current: null,
          directories: []
        }),
        create: async (input: CreateMediaLibraryInput) => {
          createInput = input
          if (createFailure) throw createFailure
          return createdLibrary
        }
      },
      scrape: {
        listPlugins: async () => ['JavDB'],
        listPluginDetails: async () => []
      },
      settings: {
        get: async () => ({ defaultScraper: 'JavDB' }),
        pickFolder: async () => ['/media/a', '/media/a', '/media/b']
      }
    },
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(callback: () => void) {
      callback()
      return 1
    },
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout
  }
})
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { activeElement: null, body: { style: { overflow: '' } } }
})

function renderedText(): string {
  type RenderNode = string | ReactTestRendererJSON | RenderNode[] | null
  const collect = (node: RenderNode): string => {
    if (node == null) return ''
    if (typeof node === 'string') return node
    if (Array.isArray(node)) return node.map(collect).join('')
    return node.children?.map(collect).join('') ?? ''
  }
  return collect(renderer?.toJSON() ?? null)
}

function button(label: string): TestRenderer.ReactTestInstance {
  assert.ok(renderer)
  const match = renderer.root.findAllByType('button').find((candidate) => {
    const text = candidate
      .findAll(() => true)
      .flatMap((node) => node.children)
      .join('')
    return text.includes(label)
  })
  assert.ok(match, `missing button ${label}`)
  return match
}

function submitStep(): void {
  assert.ok(renderer)
  renderer.root.findByProps({ id: 'media-library-create-step-form' }).props.onSubmit({
    preventDefault() {}
  })
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  createInput = null
  createFailure = null
})

afterEach(() => {
  renderer?.unmount()
  renderer = null
})

describe('MediaLibraryCreateModal', () => {
  it('keeps recognition rules in the studio draft until creation and shows the chosen switches before scanning', async () => {
    const { default: MediaLibraryCreateModal } = await import('./MediaLibraryCreateModal')
    const { default: SelectControl } = await import('./SelectControl')
    await act(async () => {
      renderer = TestRenderer.create(<MediaLibraryCreateModal onCancel={() => {}} onCreated={() => {}} />)
    })
    const root = renderer!.root
    act(() => root.findByProps({ placeholder: '例如：本地影片、NAS 收藏' }).props.onChange({ target: { value: '影片' } }))
    act(() => submitStep())
    act(() => submitStep())
    assert.match(renderedText(), /扫描行为.*版本识别.*本地元数据/)
    assert.doesNotMatch(renderedText(), /修改后立即保存|高级设置/)
    const toggle = (name: string) => root.findByProps({ role: 'switch', 'aria-label': name })
    assert.equal(toggle('自动判断原片是否有码').props.checked, true)
    assert.equal(toggle('自动识别文件版本').props.checked, true)
    const add = (label: string, value: string) => {
      const input = root.findByProps({ 'aria-label': label })
      act(() => input.props.onChange({ target: { value } }))
      act(() => input.props.onKeyDown({ key: 'Enter', preventDefault() {} }))
    }
    add('添加厂商标识', 'abc')
    add('添加流出标记', 'lx')
    const select = root.findAllByType(SelectControl).find(item => item.props['aria-label'] === '未找到版本标记时')!
    act(() => select.props.onChange({ target: { value: 'unmarked' } }))
    act(() => toggle('自动判断原片是否有码').props.onChange({ target: { checked: false } }))
    act(() => toggle('自动识别文件版本').props.onChange({ target: { checked: false } }))
    assert.equal(root.findAllByType('details').length, 0)
    act(() => submitStep())
    assert.match(renderedText(), /自动判断原片是否有码关闭.*自动识别文件版本关闭/)
    act(() => button('上一步').props.onClick())
    assert.equal(toggle('自动判断原片是否有码').props.checked, false)
    act(() => toggle('自动识别文件版本').props.onChange({ target: { checked: true } }))
    assert.ok(root.findByProps({ 'aria-label': '移除流出标记 LX' }))
    act(() => submitStep())
    assert.equal(createInput, null)
    await act(async () => submitStep())
    const saved = createInput as CreateMediaLibraryInput | null
    assert.equal(saved?.config?.originalRecognitionEnabled, false)
    assert.deepEqual(saved?.config?.uncensoredPrefixes, [...DEFAULT_UNCENSORED_PREFIXES, 'ABC'])
    assert.deepEqual(saved?.config?.editionRecognition, {
      ...DEFAULT_EDITION_RECOGNITION, unmatched: 'unmarked', leakedTags: [...DEFAULT_EDITION_RECOGNITION.leakedTags, 'LX']
    })
  })

  it('defaults personal cleanup on and submits an explicit opt-out', async () => {
    const { default: MediaLibraryCreateModal } = await import('./MediaLibraryCreateModal')
    act(() => {
      renderer = TestRenderer.create(
        <MediaLibraryCreateModal onCancel={() => {}} onCreated={() => {}} />
      )
    })
    assert.ok(renderer)
    act(() => renderer?.root.findByProps({ 'aria-label': '个人拍摄' }).props.onChange())
    act(() => renderer?.root.findByProps({ placeholder: '例如：本地影片、NAS 收藏' })
      .props.onChange({ target: { value: '旅行' } }))
    act(() => submitStep())
    act(() => submitStep())
    assert.doesNotMatch(renderedText(), /版本识别|自动判断原片是否有码|自动识别文件版本/)
    const cleanup = renderer.root.findByProps({ 'aria-label': '自动移除缺失资源' })
    assert.equal(cleanup.props.checked, true)
    act(() => cleanup.props.onChange({ target: { checked: false } }))
    act(() => submitStep())
    assert.match(renderedText(), /自动移除缺失资源关闭/)
    act(() => submitStep())
    await settle()
    assert.equal(createInput?.config?.removeMissingPersonalResources, false)
  })

  it('validates in place and exposes a keyboard-submit four-step flow', async () => {
    const { default: MediaLibraryCreateModal } = await import('./MediaLibraryCreateModal')
    act(() => {
      renderer = TestRenderer.create(
        <MediaLibraryCreateModal onCancel={() => {}} onCreated={() => {}} />
      )
    })
    assert.ok(renderer)

    assert.equal(
      renderer.root.findByProps({ 'aria-current': 'step' }).props['aria-label'],
      '第 1 步：基本信息'
    )
    assert.equal(button('下一步').props.type, 'submit')
    assert.equal(button('下一步').props.form, 'media-library-create-step-form')
    assert.deepEqual(
      renderer.root.findAllByType('legend').map((legend) => legend.children.join('')),
      ['影片类型', '媒体库图标', '标识颜色']
    )

    act(() => renderer?.root.findByProps({ 'aria-label': '影片' }).props.onClick())
    assert.equal(renderer.root.findByProps({ 'aria-label': '影片' }).props['aria-pressed'], true)
    assert.equal(renderer.root.findByProps({ 'aria-label': '媒体库' }).props['aria-pressed'], false)

    act(() => renderer?.root.findByProps({ 'aria-label': '强调色：玫红' }).props.onClick())
    assert.equal(
      renderer.root.findByProps({ 'aria-label': '强调色：玫红' }).props['aria-pressed'],
      true
    )
    assert.equal(
      renderer.root.findByProps({ 'aria-label': '强调色：中性' }).props['aria-pressed'],
      false
    )

    act(() => submitStep())
    assert.match(renderedText(), /请输入媒体库名称后再继续/)
    assert.equal(
      renderer.root.findByProps({ placeholder: '例如：本地影片、NAS 收藏' }).props['aria-invalid'],
      true
    )

    act(() => {
      renderer?.root
        .findByProps({ placeholder: '例如：本地影片、NAS 收藏' })
        .props.onChange({ target: { value: 'NAS 收藏' } })
    })
    act(() => submitStep())
    assert.match(renderedText(), /来源目录（可选）/)

    act(() => submitStep())
    assert.match(renderedText(), /扫描行为/)
    assert.match(renderedText(), /本地元数据/)
    assert.equal(
      renderer.root.findByProps({ 'aria-label': '自动导入本地 NFO' }).props.checked,
      true
    )
    const interval = renderer.root.findByProps({ min: 5, max: 10_080 })
    act(() => interval.props.onChange({ target: { value: '1' } }))
    act(() => submitStep())
    assert.match(renderedText(), /自动扫描周期必须为 5 到 10080 分钟/)
    assert.equal(interval.props['aria-invalid'], true)

    act(() => interval.props.onChange({ target: { value: '60' } }))
    act(() => submitStep())
    assert.match(renderedText(), /创建后立即扫描/)
    assert.match(renderedText(), /暂不添加/)
    assert.equal(renderer.root.findByProps({ 'aria-label': '创建后立即扫描' }).props.disabled, true)

    act(() => button('上一步').props.onClick())
    assert.match(renderedText(), /扫描行为/)
    const visitedFinalStep = renderer.root.findByProps({
      'aria-label': '第 4 步：首次扫描'
    })
    assert.equal(visitedFinalStep.props.disabled, false)
    act(() => visitedFinalStep.props.onClick())
    assert.match(renderedText(), /创建后立即扫描/)

    await settle()
  })

  it('uses the same four steps remotely and submits mount selections with config and first scan', async () => {
    const { default: MediaLibraryCreateModal } = await import('./MediaLibraryCreateModal')
    const { default: RemoteRootPicker } = await import('../pages/RemoteRootPicker')
    let scan = false
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })
    act(() => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}>
          <MediaLibraryCreateModal
            remoteMode
            onCancel={() => {}}
            onCreated={(_, firstScan) => {
              scan = firstScan
            }}
          />
        </QueryClientProvider>
      )
    })
    await settle()
    act(() =>
      renderer!.root
        .findByProps({ placeholder: '例如：本地影片、NAS 收藏' })
        .props.onChange({ target: { value: '远程收藏' } })
    )
    act(() => submitStep())
    act(() => button('选择目录').props.onClick())
    act(() =>
      renderer!.root
        .findByType(RemoteRootPicker)
        .props.onAdd(
          { mountSelectionId: 'media', relativePath: '中文 子目录' },
          '/media/中文 子目录'
        )
    )
    act(() => submitStep())
    act(() => renderer!.root.findByProps({ role: 'switch', 'aria-label': '自动识别文件版本' })
      .props.onChange({ target: { checked: false } }))
    act(() =>
      renderer!.root
        .findByProps({ 'aria-label': '自动导入本地 NFO' })
        .props.onChange({ target: { checked: false } })
    )
    act(() => submitStep())
    act(() =>
      renderer!.root
        .findByProps({ 'aria-label': '创建后立即扫描' })
        .props.onChange({ target: { checked: true } })
    )
    await act(async () => {
      submitStep()
      await Promise.resolve()
    })
    assert.equal(createInput?.name, '远程收藏')
    assert.equal(createInput?.roots, undefined)
    assert.deepEqual(createInput?.remoteRoots, [
      { mountSelectionId: 'media', relativePath: '中文 子目录' }
    ])
    assert.equal(createInput?.config?.autoImportLocalNfo, false)
    assert.equal(createInput?.config?.editionRecognition?.enabled, false)
    assert.equal(scan, true)
    client.clear()
  })

  it('deduplicates selected roots, submits independent config, and returns root errors to their step', async () => {
    const { default: MediaLibraryCreateModal } = await import('./MediaLibraryCreateModal')
    let createdScanAfterCreate: boolean | null = null
    act(() => {
      renderer = TestRenderer.create(
        <MediaLibraryCreateModal
          onCancel={() => {}}
          onCreated={(_library, scanAfterCreate) => {
            createdScanAfterCreate = scanAfterCreate
          }}
        />
      )
    })
    assert.ok(renderer)

    act(() => {
      renderer?.root
        .findByProps({ placeholder: '例如：本地影片、NAS 收藏' })
        .props.onChange({ target: { value: ' NAS 收藏 ' } })
    })
    act(() => submitStep())
    await act(async () => {
      button('选择目录').props.onClick()
      await Promise.resolve()
    })
    assert.equal(renderer.root.findAllByProps({ title: '/media/a' }).length, 1)
    assert.equal(renderer.root.findAllByProps({ title: '/media/b' }).length, 1)

    act(() => submitStep())
    act(() => {
      renderer?.root
        .findByProps({ 'aria-label': '自动导入本地 NFO' })
        .props.onChange({ target: { checked: false } })
    })
    act(() => submitStep())
    const firstScan = renderer.root.findByProps({
      'aria-label': '创建后立即扫描'
    })
    assert.equal(firstScan.props.disabled, false)
    act(() => firstScan.props.onChange({ target: { checked: true } }))

    createFailure = new Error('根目录与另一个媒体库的来源路径重叠。')
    await act(async () => {
      submitStep()
      await Promise.resolve()
      await Promise.resolve()
    })
    assert.match(renderedText(), /来源路径重叠/)
    assert.equal(
      renderer.root.findByProps({ 'aria-current': 'step' }).props['aria-label'],
      '第 2 步：根目录'
    )

    createFailure = null
    act(() => renderer?.root.findByProps({ 'aria-label': '第 4 步：首次扫描' }).props.onClick())
    await act(async () => {
      submitStep()
      await Promise.resolve()
      await Promise.resolve()
    })

    assert.equal(createInput?.name, 'NAS 收藏')
    assert.deepEqual(createInput?.roots, [
      { path: '/media/a', state: 'active' },
      { path: '/media/b', state: 'active' }
    ])
    assert.equal(createInput?.config?.autoScanIntervalMinutes, 1440)
    assert.equal(createInput?.config?.autoImportLocalNfo, false)
    assert.equal(createdScanAfterCreate, true)
  })
})
