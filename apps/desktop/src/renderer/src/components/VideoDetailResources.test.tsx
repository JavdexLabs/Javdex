import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import type { VideoDetail, VideoResourceDetail } from '@shared/videoTypes'
import { resolutionQuality } from '@shared/playbackVersions'
import { VideoDetailSecondaryMeta } from './VideoDetailMeta'
import { resourceMoveTargets } from './videoResourcePresentation'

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
        onRevealResource={() => undefined}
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
  it('labels landscape, portrait and cropped source dimensions independently of the viewing window', () => {
    for (const [width, height, label] of [
      [854, 480, '480p'], [960, 540, '540p'], [1280, 720, '720p'], [1920, 800, '1080p'],
      [1920, 1080, '1080p'], [2560, 1440, '2K'], [3840, 1608, '4K'], [4096, 2160, '4K'], [7680, 4320, '8K']
    ] as const) {
      assert.equal(resolutionQuality(width, height), label)
      assert.equal(resolutionQuality(height, width), label)
    }
  })

  it('keeps version playback and default selection separate and disables missing files', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const played: number[] = []
    const defaults: number[] = []
    const scheduled: number[] = []
    const movie = video([
      resource({ id: 20, kind: 'local' }),
      resource({ id: 21, kind: 'local', is_primary: 0 }),
      resource({ id: 22, kind: 'local', is_primary: 0, is_missing: 1 })
    ])
    act(() => {
      renderer = TestRenderer.create(<PlaybackVersions video={movie} libraryId={1}
        onChange={() => undefined} onPlay={id => played.push(id)} onDefault={id => defaults.push(id)} onNext={id => scheduled.push(id)} />)
    })
    const buttons = (name: string) => renderer!.root.findAllByType('button').filter(b => b.props['aria-label'] === name)
    const play = buttons('播放此版本')
    const pin = buttons('设为默认版本')
    const next = buttons('下一部播放')
    assert.equal(next.length, 3)
    assert.equal(next[2].props.disabled, true)
    act(() => next[1].props.onClick())
    assert.deepEqual(scheduled, [21])
    assert.deepEqual(played, [])
    assert.equal(play.length, 3)
    assert.equal(pin.length, 2)
    assert.ok(play[2].props.disabled && pin[1].props.disabled)
    act(() => play[1].props.onClick())
    assert.deepEqual(played, [21])
    assert.deepEqual(defaults, [])
    act(() => pin[0].props.onClick())
    assert.deepEqual(defaults, [21])
  })

  for (const kind of ['local', 'direct', 'web'] as const) {
    it(`keeps splitting but leaves default selection out of the ${kind} resource menu`, () => {
      const first = resource({ kind, version_key: 'v1', part_number: 1 })
      const second = resource({ kind, id: 12, version_key: 'v1', part_number: 2, is_primary: 0 })
      const split: VideoResourceDetail[] = []
      act(() => {
        renderer = TestRenderer.create(<VideoDetailSecondaryMeta video={video([first, second])}
          onAddResource={() => undefined} onSplitResource={selected => split.push(selected)} />)
      })
      const more = renderer!.root.findAllByType('button').filter(button => button.props['aria-label'] === '更多')
      act(() => more[1].props.onClick())
      const items = renderer!.root.findAllByProps({ role: 'menuitem' })
      assert.ok(!items.some(item => item.children.includes('设为默认版本')))
      const splitItem = items.find(item => item.children.includes('拆分为独立影片'))
      assert.ok(splitItem)
      act(() => splitItem.props.onClick())
      assert.deepEqual(split, [second])
      assert.equal(more[1].props['aria-expanded'], false)
      act(() => more[0].props.onClick())
      assert.doesNotMatch(JSON.stringify(renderer!.toJSON()), /设为默认版本|拆分为独立影片/)
    })
  }

  it('uppercases quality on resources and cover sources without changing names or raw values', async () => {
    const { coverSources } = await import('./VideoCoverPicker')
    const local = resource({ kind: 'local', quality: '4k hdr', display_name: 'sample.mp4', version_label: 'cut A' })
    const link = resource({ id: 12, is_primary: 0, quality: '720p' })
    renderResources([local, link])
    for (const label of ['4K HDR', '720P']) {
      assert.deepEqual(renderer!.root.findByProps({ title: label }).children, [label])
    }
    assert.equal(coverSources(video([local]))[0].label, 'cut A · 4K HDR · sample.mp4')
    assert.equal(local.quality, '4k hdr')
  })

  it('keeps version names separate from content, quality and VR badges', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const movie = video([
      resource({ edition: 'original', version_label: '  ', quality: '1080p', projection: 'flat' }),
      resource({ id: 12, is_primary: 0, edition: 'decensored', version_label: '剪辑版', quality: '4K', projection: 'vr' }),
      resource({ id: 13, is_primary: 0, edition: null, quality: '720p' })
    ])
    function render(original: VideoDetail['original_censorship'], personal = false) {
      act(() => {
        const element = <PlaybackVersions video={{ ...movie, original_censorship: original, personal }} libraryId={1}
          onChange={() => undefined} onPlay={() => undefined} onDefault={() => undefined} />
        if (renderer) renderer.update(element)
        else renderer = TestRenderer.create(element)
      })
    }
    const row = (name: string) => renderer!.root.findByProps({ role: 'group', 'aria-label': name })
    const badges = (name: string) => row(name).findAllByType('span').map(s => s.children[0]).filter(v => typeof v === 'string')
    render('censored')
    assert.doesNotMatch(JSON.stringify(renderer!.toJSON()), /原始有码/)
    assert.deepEqual(row('版本 1').findByType('strong').children, ['版本 1'])
    assert.deepEqual(badges('版本 1'), ['默认版本', '有码', '1080P'])
    assert.deepEqual(badges('剪辑版'), ['破解无码', '4K', 'VR'])
    assert.deepEqual(badges('版本 3'), ['720P'])
    render('uncensored')
    assert.doesNotMatch(JSON.stringify(renderer!.toJSON()), /原始无码/)
    assert.deepEqual(badges('版本 1'), ['默认版本', '无码', '1080P'])
    assert.deepEqual(badges('版本 3'), ['无码', '720P'])
    render(null)
    assert.deepEqual(badges('版本 1'), ['默认版本', '1080P'])
    assert.deepEqual(badges('剪辑版'), ['破解无码', '4K', 'VR'])
    render(null, true)
    assert.deepEqual(badges('剪辑版'), ['4K', 'VR'])
  })

  it('keeps disc controls free of quality labels and only marks known differences as mixed', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const movie = video([
      resource({ id: 1, version_key: 'a', part_number: 1, quality: '4K' }),
      resource({ id: 2, version_key: 'a', part_number: 2, quality: '720p', is_primary: 0 }),
      resource({ id: 3, version_key: 'b', part_number: 1, quality: '1080p', is_primary: 0 }),
      resource({ id: 4, version_key: 'b', part_number: 2, is_primary: 0 }),
      resource({ id: 5, version_key: 'c', part_number: 1, quality: '2160p', is_primary: 0 }),
      resource({ id: 6, version_key: 'c', part_number: 2, quality: '2160P', is_primary: 0 })
    ])
    act(() => {
      renderer = TestRenderer.create(<PlaybackVersions video={movie} libraryId={1}
        onChange={() => undefined} onPlay={() => undefined} onDefault={() => undefined} />)
    })
    const [full, partial, same] = renderer!.root.findAllByProps({ role: 'group' })
    assert.equal(full.findAllByType('span').filter(s => s.children.includes('混合清晰度')).length, 1)
    assert.equal(partial.findAllByType('span').filter(s => s.children.includes('混合清晰度')).length, 0)
    assert.equal(same.findAllByType('span').filter(s => s.children.includes('2160P')).length, 1)
    assert.deepEqual(actionLabels().filter(name => name.startsWith('播放 CD')),
      ['播放 CD1', '播放 CD2', '播放 CD1', '播放 CD2', '播放 CD1', '播放 CD2'])
    assert.doesNotMatch(JSON.stringify(renderer!.toJSON()), /4K|720p|1080p/i)
  })

  it('plays only the selected disc and flags gaps without offering a next-disc action', async () => {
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
    const discs = () => renderer!.root.findAllByType('button').filter(button => button.props['aria-label']?.startsWith('播放 CD'))
    assert.deepEqual(actionLabels(), ['整理版本', '播放 CD1', '播放 CD2'])
    act(() => discs()[0].props.onClick())
    assert.deepEqual(actionLabels(), ['整理版本', '播放 CD1', '播放 CD2'])
    act(() => discs()[1].props.onClick())
    assert.deepEqual(played, [20, 21])
    act(() => renderer!.unmount())
    show(3)
    assert.deepEqual(actionLabels(), ['整理版本', '播放 CD1', '播放 CD3'])
    assert.match(JSON.stringify(renderer!.toJSON()), /缺少 CD/)
  })

  it('offers manual resolution probing for STRM and external HTTP video candidates only among links', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const movie = video([
      resource({ id: 11, kind: 'web', strm_source_path: 'movie.strm' }),
      resource({ id: 12, kind: 'direct', is_primary: 0 }),
      resource({ id: 13, kind: 'web', is_primary: 0 }),
      resource({ id: 14, kind: 'magnet', is_primary: 0 }),
      resource({ id: 15, kind: 'ed2k', is_primary: 0 }),
      resource({ id: 16, kind: 'direct', is_primary: 0, is_missing: 1 })
    ])
    act(() => {
      renderer = TestRenderer.create(<PlaybackVersions video={movie} libraryId={1}
        onChange={() => undefined} onPlay={() => undefined} onDefault={() => undefined} />)
    })
    act(() => renderer!.root.findByProps({ 'aria-label': '整理版本' }).props.onClick())
    const fields = renderer!.root.findAllByType('fieldset')
    assert.deepEqual(fields.map(field => field.findAllByType('button').some(item =>
      item.props['aria-label'] === '探测清晰度')), [true, true, true, false, false, false])
  })

  it('keeps only compatible content marks across all versions when the release changes', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const { default: SelectControl } = await import('./SelectControl')
    const movie = video([
      resource({ id: 11, edition: 'original', quality: '4K' }),
      resource({ id: 12, edition: 'decensored', is_primary: 0, projection: 'vr' })
    ])
    act(() => {
      renderer = TestRenderer.create(<PlaybackVersions video={movie} libraryId={1}
        onChange={() => undefined} onPlay={() => undefined} onDefault={() => undefined} />)
    })
    const open = () => act(() => renderer!.root.findByProps({ 'aria-label': '整理版本' }).props.onClick())
    const fields = (name: string) => renderer!.root.findAllByType(SelectControl)
      .filter(field => field.props['aria-label'] === name)
    const editions = () => fields('版本内容').map(field => field.props.value)
    const change = (value: string) => act(() =>
      fields('原始发行状态')[0].props.onChange({ target: { value } }))

    open()
    assert.ok(fields('版本内容').every(field => field.props.disabled))
    change('')
    assert.deepEqual(editions(), ['original', 'decensored'], 'reselecting the same status preserves existing hints')
    change('censored')
    assert.deepEqual(editions(), ['original', 'decensored'])
    const field = fields('版本内容')[1]
    assert.ok(React.Children.toArray(field.props.children).some(child =>
      React.isValidElement<{ value: string }>(child) && child.props.value === 'leaked'))
    act(() => field.props.onChange({ target: { value: 'leaked' } }))
    assert.deepEqual(editions(), ['original', 'leaked'])
    change('uncensored')
    assert.deepEqual(editions(), ['original', 'original'])
    assert.ok(fields('版本内容').every(field => field.props.disabled))
    assert.deepEqual(fields('画面格式').map(field => field.props.value), ['', 'vr'])
    change('')
    assert.deepEqual(editions(), ['', ''])
    assert.ok(fields('版本内容').every(field => field.props.disabled))
    change('censored')
    assert.deepEqual(editions(), ['', ''])
    assert.ok(fields('版本内容').every(field => !field.props.disabled))
    change('uncensored')
    assert.deepEqual(editions(), ['original', 'original'])
    act(() => renderer!.root.findAllByType('button').find(button =>
      button.findAllByType('span').some(span => span.children.includes('取消')))!.props.onClick())
    open()
    assert.deepEqual(editions(), ['original', 'decensored'])
    assert.equal(movie.resources[1].edition, 'decensored')
  })

  it('locks unmarked versions of a previously uncensored release to original in the draft', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const movie = video([resource({ edition: null })])
    movie.original_censorship = 'uncensored'
    act(() => {
      renderer = TestRenderer.create(<PlaybackVersions video={movie} libraryId={1}
        onChange={() => undefined} onPlay={() => undefined} onDefault={() => undefined} />)
    })
    act(() => renderer!.root.findByProps({ 'aria-label': '整理版本' }).props.onClick())
    const edition = renderer!.root.findAllByType('button').find(item => item.props['aria-label'] === '版本内容')!
    assert.ok(edition.props.disabled)
    assert.deepEqual(edition.findByType('span').children, ['原版'])
    assert.equal(movie.resources[0].edition, null)
  })

  it('allows correcting an isolated disc without silently renumbering or changing the saved resource', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const movie = video([resource({ id: 21, part_number: 2 })])
    act(() => {
      renderer = TestRenderer.create(<PlaybackVersions video={movie} libraryId={1}
        onChange={() => undefined} onPlay={() => undefined} onDefault={() => undefined} />)
    })
    act(() => renderer!.root.findByProps({ 'aria-label': '整理版本' }).props.onClick())
    const reset = () => renderer!.root.findAllByType('button').find(item =>
      item.findAllByType('span').some(span => span.children.includes('改为单文件')))
    assert.equal(renderer!.root.findAllByProps({ 'aria-label': '盘号' }).length, 0)
    act(() => reset()!.props.onClick())
    assert.equal(reset(), undefined)
    assert.equal(movie.resources[0].part_number, 2)
  })

  it('preserves a version draft and blocks stale writes when the resource list changes', async () => {
    const { default: PlaybackVersions } = await import('./PlaybackVersions')
    const view = (id: number, revision = 1) => <PlaybackVersions video={{ ...video([resource({ id })]), generation: 1, revision }} libraryId={1}
      onChange={() => undefined} onPlay={() => undefined} onDefault={() => undefined} />
    act(() => { renderer = TestRenderer.create(view(11)) })
    const button = (name: string) => renderer!.root.findAllByType('button').find(item =>
      item.props['aria-label'] === name || item.findAllByType('span').some(span => span.children.includes(name)))!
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
    act(() => renderer!.update(view(12, 2)))
    assert.ok(button('保存整理').props.disabled, 'metadata changed while resources remained the same')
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

  for (const target of [
    resource({ kind: 'local', display_locator: 'a.mp4' }),
    resource({ kind: 'direct', strm_source_path: '/library/a.strm' })
  ]) {
    it(`keeps subtitle management in the more menu for ${target.kind} resources`, () => {
      renderResources([target])
      assert.doesNotMatch(JSON.stringify(renderer!.toJSON()), /检查外挂字幕|字幕管理/)
      act(() => renderer!.root.findByProps({ 'aria-label': '更多' }).props.onClick())
      const items = renderer!.root.findAllByProps({ role: 'menuitem' })
      assert.ok(items.some(item => item.children.includes('字幕管理')))
    })
  }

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

  for (const [label, target] of [
    ['播放 STRM', resource({ strm_source_path: '/library/TEST-001.strm' })],
    ['播放视频直链', resource({ kind: 'direct' })]
  ] as const) it(`offers both player overrides for ${label}`, () => {
    const played: unknown[] = []
    act(() => {
      renderer = TestRenderer.create(<VideoDetailSecondaryMeta video={video([target])}
        onAddResource={() => undefined}
        onNextResource={id => played.push({ id, next: true })}
        onBuiltinResource={id => played.push({ id, builtin: true })}
        onOpenResource={(id, player) => played.push({ id, player })} />)
    })
    const click = (label: string) => act(() => renderer!.root.findAllByType('button').find(button =>
      button.props['aria-label'] === label || button.children.includes(label))!.props.onClick())
    click(label)
    click('更多')
    assert.equal(JSON.stringify(renderer?.toJSON()).includes('字幕管理'), Boolean(target.strm_source_path))
    click('使用内置播放器打开')
    click('更多')
    click('使用外部播放器打开')
    click('更多')
    click('下一部播放')
    assert.deepEqual(played, [{ id: target.id, player: undefined }, { id: target.id, builtin: true },
      { id: target.id, player: 'external' }, { id: target.id, next: true }])
  })

  for (const target of [
    resource({ kind: 'local', display_locator: '/library/a.mp4' }),
    resource({ kind: 'direct', strm_source_path: '/library/a.strm' }),
    resource({ kind: 'web', strm_source_path: '/library/b.strm' })
  ]) {
    it(`hides individual moves for folder-managed ${target.kind} resources`, () => {
      renderResources([target], () => assert.fail('folder-managed resources cannot move individually'))
      act(() => renderer!.root.findByProps({ 'aria-label': '更多' }).props.onClick())
      const menu = JSON.stringify(renderer!.toJSON())
      assert.doesNotMatch(menu, /移动到其它媒体库/)
      assert.match(menu, /在文件夹中显示/)
    })

    it(`hides folder actions for ${target.kind} when the desktop cannot reveal files`, () => {
      act(() => {
        renderer = TestRenderer.create(<VideoDetailSecondaryMeta video={video([target])} onAddResource={() => undefined} />)
      })
      act(() => renderer!.root.findByProps({ 'aria-label': '更多' }).props.onClick())
      assert.doesNotMatch(JSON.stringify(renderer!.toJSON()), /在文件夹中显示/)
    })
  }

  for (const kind of ['direct', 'web', 'magnet', 'ed2k'] as const) {
    it(`keeps the move action for standalone ${kind} links`, () => {
      const moved: VideoResourceDetail[] = []
      const target = resource({ kind })
      renderResources([target], selected => moved.push(selected))
      act(() => renderer!.root.findByProps({ 'aria-label': '更多' }).props.onClick())
      const move = renderer!.root.findAllByProps({ role: 'menuitem' }).find(item => item.children.includes('移动到其它媒体库'))
      assert.ok(move)
      act(() => move.props.onClick())
      assert.deepEqual(moved, [target])
    })
  }

  it('hides moves without another active non-personal library', () => {
    const source = { id: 1, status: 'active', productionType: 'studio' } as const
    const personal = { id: 2, status: 'active', productionType: 'personal' } as const
    const archived = { id: 3, status: 'archived', productionType: 'studio' } as const
    const target = { id: 4, status: 'active', productionType: 'studio' } as const
    const libraries = [source, personal, archived, target]
    assert.deepEqual(resourceMoveTargets(libraries, 1), [target])
    assert.deepEqual(resourceMoveTargets(libraries, 2), [])
    assert.deepEqual(resourceMoveTargets(libraries, 3), [])
    assert.deepEqual(resourceMoveTargets([source, personal, archived], 1), [])
    renderResources([resource()])
    act(() => renderer!.root.findByProps({ 'aria-label': '更多' }).props.onClick())
    assert.doesNotMatch(JSON.stringify(renderer!.toJSON()), /移动到其它媒体库/)
  })
})
