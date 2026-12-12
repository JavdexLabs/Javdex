import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import type { VideoDetail, VideoResourceDetail } from '@shared/videoTypes'
import { VideoDetailSecondaryMeta } from './VideoDetailMeta'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout,
    clearTimeout
  }
})
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: {
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  }
})

let renderer: TestRenderer.ReactTestRenderer | null = null

afterEach(() => {
  renderer?.unmount()
  renderer = null
})

function resource(overrides: Partial<VideoResourceDetail> = {}): VideoResourceDetail {
  return {
    id: 11,
    library_id: 1,
    video_id: 1,
    root_id: null,
    kind: 'web',
    size_bytes: null,
    duration_seconds: null,
    file_mtime_ms: null,
    display_name: null,
    strm_source_path: null,
    is_primary: 1,
    add_time: '2026-01-01T00:00:00.000Z',
    display_locator: 'example.com / resource',
    ...overrides
  }
}

function video(resources: VideoResourceDetail[]): VideoDetail {
  return {
    id: 1,
    code: 'TEST-001',
    title: null,
    original_title: null,
    summary: null,
    cover_path: null,
    poster_path: null,
    release_date: null,
    maker: null,
    publisher: null,
    maker_organization_id: null,
    publisher_organization_id: null,
    series: null,
    director: null,
    series_id: null,
    director_id: null,
    duration_seconds: null,
    resolved_duration_seconds: null,
    scraped_status: 0,
    last_scraped_at: null,
    updated_at: null,
    add_time: '2026-01-01T00:00:00.000Z',
    rating: 0,
    actresses: [],
    tags: [],
    resources,
    assets: [],
    external_stats: [],
    links: []
  }
}

function renderResources(
  resources: VideoResourceDetail[],
  onMoveResource?: (resource: VideoResourceDetail) => void
): void {
  act(() => {
    renderer = TestRenderer.create(
      <VideoDetailSecondaryMeta
        video={video(resources)}
        onMoveResource={onMoveResource}
        onCheckSubtitles={async () => ({
          files: [{name:'a.srt', path:'a.srt', source:'directory', available:true, error:null}], error:null
        })}
        onRemoveResource={() => undefined}
        onAddResource={() => undefined}
      />
    )
  })
}

function actionLabels(): string[] {
  return (
    renderer?.root
      .findAllByType('button')
      .map((button) => button.props['aria-label'])
      .filter((label): label is string => typeof label === 'string') ?? []
  )
}

describe('video detail resource actions', () => {
  it('orders discs, offers a manual next action and keeps a gap from being skipped', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const played: number[] = []
    function show(lastPart: number) {
      const movie = video([
        resource({ id: 21, version_key: 'x', part_number: lastPart, is_primary: 0 }),
        resource({ id: 20, version_key: 'x', part_number: 1 })
      ])
      act(() => {
        renderer = TestRenderer.create(<PlaybackVersions video={movie} libraryId={1}
          onChange={() => undefined} onPlay={id => played.push(id)} onDefault={() => assert.fail('manual playback changed the default')} />)
      })
    }
    show(2)
    const next = () => renderer!.root.findAllByType('button').find(button => button.findAllByType('span').some(span => span.children.includes('下一盘')))
    assert.ok(JSON.stringify(renderer!.toJSON()).indexOf('CD1') < JSON.stringify(renderer!.toJSON()).indexOf('CD2'))
    act(() => next()!.props.onClick())
    assert.deepEqual(played, [21])
    act(() => renderer!.unmount())
    show(3)
    assert.equal(next(), undefined)
    assert.match(JSON.stringify(renderer!.toJSON()),/缺少 CD/)
  })

  it('preserves a version draft and blocks stale writes when the resource list changes', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const view = (id: number) => <PlaybackVersions video={video([resource({ id })])} libraryId={1}
      onChange={() => undefined} onPlay={() => undefined} onDefault={() => undefined} />
    act(() => { renderer = TestRenderer.create(view(11)) })
    const button = (name: string) => renderer!.root.findAllByType('button').find(item =>
      item.findAllByType('span').some(span => span.children.includes(name)))!
    const label = () => renderer!.root.findByProps({ 'aria-label': '版本名称' })
    act(() => button('整理版本').props.onClick())
    act(() => label().props.onChange({ target: { value: '草稿' } }))
    act(() => renderer!.update(view(12)))
    assert.equal(label().props.value, '草稿')
    assert.ok(button('保存整理').props.disabled)
    assert.match(JSON.stringify(renderer!.toJSON()), /播放资源已变化/)
    act(() => button('取消').props.onClick())
    act(() => button('整理版本').props.onClick())
    assert.equal(label().props.value, '')
    assert.ok(!button('保存整理').props.disabled)
  })

  it('shows copy and external-open actions instead of play for link resources', () => {
    renderResources([resource()])

    const labels = actionLabels()
    assert.ok(labels.includes('复制链接'))
    assert.ok(labels.includes('打开网页链接'))
    assert.ok(!labels.some((label) => label.includes('播放')))

    const copyButton = renderer?.root.findByProps({ 'aria-label': '复制链接' })
    const openButton = renderer?.root.findByProps({ 'aria-label': '打开网页链接' })
    assert.match(String(copyButton?.findByType('svg').props.className), /lucide-copy/)
    assert.match(String(openButton?.findByType('svg').props.className), /lucide-external-link/)
  })

  it('checks external subtitles for one resource only on request', async () => {
    renderResources([resource({kind:'local',display_locator:'a.mp4'})])
    const check = renderer!.root.findAllByType('button')
      .find(button => button.findAllByType('span').some(span => span.children.includes('检查外挂字幕')))
    assert.ok(check)
    await act(async () => { check.props.onClick() })
    assert.match(JSON.stringify(renderer!.toJSON()), /外挂字幕 1\/1 可用/)
    assert.deepEqual(renderer!.root.findByType('details').children.slice(1), ['a.srt'])
  })

  it('keeps the play action for local resources', () => {
    renderResources([
      resource({
        kind: 'local',
        display_locator: 'D:\\Videos\\TEST-001.mp4',
        display_name: 'TEST-001.mp4'
      })
    ])

    assert.ok(actionLabels().includes('播放此文件'))
  })

  it('shows actual link kind, STRM hosting, masked target, and source path together', () => {
    renderResources([
      resource({
        kind: 'direct',
        display_name: 'CDN 版本',
        display_locator: 'cdn.example / TEST-001.mp4',
        strm_source_path: '/library/TEST-001.strm'
      })
    ])

    const output = JSON.stringify(renderer?.toJSON())
    assert.match(output, /视频直链/)
    assert.match(output, /STRM 托管/)
    assert.match(output, /cdn\.example \/ TEST-001\.mp4/)
    assert.match(output, /\/library\/TEST-001\.strm/)
    assert.ok(actionLabels().includes('播放 STRM'))

    act(() => {
      renderer?.root.findByProps({ 'aria-label': '更多' }).props.onClick()
    })
    const menu = JSON.stringify(renderer?.toJSON())
    assert.match(menu, /在文件夹中显示/)
    assert.match(menu, /删除 STRM 源文件/)
    assert.doesNotMatch(menu, /编辑 STRM 文本|打开 STRM 文本/)
  })

  it('offers both player overrides for an extensionless STRM resource', () => {
    const target = resource({ strm_source_path: '/library/TEST-001.strm' })
    const played: unknown[] = []
    act(() => {
      renderer = TestRenderer.create(<VideoDetailSecondaryMeta video={video([target])}
        onAddResource={() => undefined}
        onBuiltinResource={id => played.push({ id, builtin: true })}
        onOpenResource={(id, player) => played.push({ id, player })} />)
    })
    const click = (label: string) => act(() => renderer!.root.findAllByType('button').find(button =>
      button.props['aria-label'] === label || button.children.includes(label))!.props.onClick())
    click('播放 STRM')
    click('更多')
    click('使用内置播放器打开')
    click('更多')
    click('使用外部播放器打开')
    assert.deepEqual(played, [{ id: target.id, player: undefined }, { id: target.id, builtin: true }, { id: target.id, player: 'external' }])
  })

  it('exposes the cross-library move command for both links and root-managed resources', () => {
    const moved: VideoResourceDetail[] = []
    const target = resource()
    renderResources([target], (selected) => moved.push(selected))

    act(() => {
      renderer?.root.findByProps({ 'aria-label': '更多' }).props.onClick()
    })
    const linkMove = renderer?.root
      .findAllByType('button')
      .find((button) => button.children.join('') === '移动到其它媒体库')
    assert.ok(linkMove)
    act(() => linkMove.props.onClick())
    assert.deepEqual(moved, [target])

    const local = resource({ kind: 'local', display_locator: '/library/TEST-001.mp4' })
    renderResources([local], (selected) => moved.push(selected))
    act(() => {
      renderer?.root.findByProps({ 'aria-label': '更多' }).props.onClick()
    })
    const localMove = renderer?.root
      .findAllByType('button')
      .find((button) => button.children.join('') === '移动到其它媒体库')
    assert.ok(localMove, 'local resources keep an explicit command that can explain root migration')
    act(() => localMove.props.onClick())
    assert.equal(moved.at(-1), local)
  })
})
