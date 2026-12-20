import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { DEFAULT_EDITION_RECOGNITION, DEFAULT_UNCENSORED_PREFIXES, type EditionRecognition } from '@shared/editionRecognition'
import {
  DEFAULT_MEDIA_LIBRARY_CONFIG,
  type MediaLibraryDetail
} from '@shared/mediaLibraryTypes'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { api: { scan: { revealAuditFile: async () => ({ ok: true }) } } }
})

let renderer: TestRenderer.ReactTestRenderer | null = null

function nodeText(node: TestRenderer.ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : nodeText(child)))
    .join('')
}

afterEach(() => {
  renderer?.unmount()
  renderer = null
})

const library = {
  productionType: 'studio',
  id: 1,
  name: '测试媒体库',
  icon: 'library',
  color: 'slate',
  position: 0,
  status: 'active',
  isDefault: true,
  revision: 1,
  createdAt: '2026-09-05T00:00:00.000Z',
  updatedAt: '2026-09-05T00:00:00.000Z',
  config: { libraryId: 1, revision: 1, ...DEFAULT_MEDIA_LIBRARY_CONFIG },
  roots: [],
  rootCount: 0,
  activeRootCount: 0,
  pendingRemovalRootCount: 0,
  pendingCleanupJobCount: 0,
  pendingScanGroupCount: 0,
  disabledRootCount: 0,
  archivedRootCount: 0
} satisfies MediaLibraryDetail

it('offers remote network registration and only exposes empty cleanup for the affected root', async () => {
  const { SourcesSettingsTab } = await import('./MediaLibrarySettingsTabs')
  const calls: unknown[] = []
  const unused = async () => { assert.fail('unexpected root action') }
  const root = {
    id: 7, libraryId: 1, path: '/media/A', normalizedPath: '/media/A', realPath: '/media/A',
    normalizedRealPath: '/media/A', deviceId: '23', inode: '97', position: 0, state: 'active' as const,
    createdAt: library.createdAt, updatedAt: library.updatedAt
  }
  const networkStatus = {
    state: 'empty' as const, message: '请核对共享', source: 'nfs://host/share · /B',
    storage: { protocol: 'NFS' as const, version: '4.2', server: 'host', share: '/share', relativePath: '/B' },
    checkedAt: library.updatedAt, canRestoreLocal: true
  }
  await act(async () => {
    renderer = TestRenderer.create(
      <SourcesSettingsTab library={{ ...library, roots: [root, { ...root, id: 8, path: '/media/B', networkStatus }] }}
        remoteMode formDisabled={false} addRoots={unused} requestRootMigration={unused}
        remounts={new Map()} requestRootRemount={unused}
        requestRootRemoval={unused} cancelRootRemoval={unused} toggleRoot={unused}
        requestNetworkRoot={value => calls.push(value)} />
    )
  })
  assert.match(nodeText(renderer!.root), /NFS 4\.2 · 清理已冻结 · 请核对共享/)
  const buttons = renderer!.root.findAllByType('button')
  for (const label of ['登记网络迁移', '核对空目录']) {
    const matching = buttons.filter(button => nodeText(button) === label)
    assert.equal(matching.length, 1)
    matching[0].props.onClick()
  }
  assert.deepEqual(calls, [
    { action: 'register', libraryId: 1, rootId: 7 },
    { action: 'confirmEmpty', libraryId: 1, rootId: 8 }
  ])
})

it('offers explicit remount confirmation only for the affected local root', async () => {
  const { SourcesSettingsTab } = await import('./MediaLibrarySettingsTabs')
  const preview = {
    libraryId: 1, rootId: 7, path: '/media', libraryRevision: 1, impactRevision: 'a'.repeat(64),
    previousDeviceId: '23', currentDeviceId: '35', resourceCount: 3, pendingScanResourceCount: 0,
    unrecognizedFileCount: 0
  }
  const root = {
    id: 7, libraryId: 1, path: '/media', normalizedPath: '/media', realPath: '/media',
    normalizedRealPath: '/media', deviceId: '23', inode: '97', position: 0, state: 'disabled' as const,
    createdAt: library.createdAt, updatedAt: library.updatedAt
  }
  const calls: unknown[] = []
  const unused = async () => { assert.fail('expected an explicit confirmation') }
  const render = (remoteMode: boolean, changed: boolean) => (
    <SourcesSettingsTab
      library={{ ...library, roots: [root] }}
      remoteMode={remoteMode} formDisabled={false} addRoots={unused}
      requestRootMigration={unused} requestRootRemoval={unused} cancelRootRemoval={unused} toggleRoot={unused}
      remounts={changed ? new Map([[root.id, preview]]) : new Map()}
      requestRootRemount={value => calls.push(value)}
    />
  )
  await act(async () => { renderer = TestRenderer.create(render(false, true)) })
  const actions = () => renderer!.root.findAllByType('button').map(nodeText)
  assert.match(nodeText(renderer!.root), /已停用 · 挂载设备号已变化/)
  assert.ok(!actions().includes('启用') && !actions().includes('移除'))
  const remount = renderer!.root.findAllByType('button').find(button => nodeText(button) === '重新确认挂载')
  assert.ok(remount)
  await act(async () => remount.props.onClick())
  assert.deepEqual(calls, [preview])
  for (const normal of [render(true, true), render(false, false)]) {
    await act(async () => renderer!.update(normal))
    assert.ok(actions().includes('启用') && actions().includes('移除'))
    assert.ok(!actions().includes('重新确认挂载'))
  }
})

it('shows one independent recognition panel after scan settings only for studio libraries', async () => {
  const { SourcesAndScanSettingsTab } = await import('./MediaLibrarySettingsTabs')
  const updates: Array<[string, unknown]> = []
  const unused = async () => assert.fail('Unexpected source change')
  const render = (current: MediaLibraryDetail) => (
    <SourcesAndScanSettingsTab
      libraryId={current.id} library={current} scan={{ running: false } as never}
      latestScanSummary={null} configDraft={current.config} configSaving={false} formDisabled={false}
      updateConfigImmediately={async (key, value) => { updates.push([key, value]) }}
      navigate={() => undefined} remounts={new Map()} requestRootRemount={unused}
      addRoots={unused} requestRootMigration={unused} requestRootRemoval={unused}
      cancelRootRemoval={unused} toggleRoot={unused}
    />
  )
  await act(async () => { renderer = TestRenderer.create(render(library)) })
  const root = renderer!.root
  assert.deepEqual(root.findAllByType('h4').map(nodeText), ['来源目录', '扫描导入', '扫描设置', '版本识别'])
  const panel = root.findByProps({ 'aria-label': '版本识别' })
  const switches = panel.findAllByProps({ role: 'switch' })
  assert.equal(switches.length, 2)
  assert.equal(panel.findAllByType('details').length, 3)
  await act(async () => {
    for (const toggle of switches) toggle.props.onChange({ target: { checked: false } })
  })
  assert.deepEqual(updates, [
    ['originalRecognitionEnabled', false],
    ['editionRecognition', { ...DEFAULT_EDITION_RECOGNITION, enabled: false }]
  ])
  await act(async () => renderer!.update(render({ ...library, id: 2, config: {
    ...library.config, libraryId: 2, originalRecognitionEnabled: false, uncensoredPrefixes: ['ABC']
  } })))
  assert.doesNotMatch(nodeText(root), /无码番号白名单/)
  assert.match(nodeText(root), /流出标记/)
  await act(async () => renderer!.update(render({ ...library, productionType: 'personal' })))
  assert.doesNotMatch(nodeText(root), /版本识别|自动判断原片是否有码|自动识别文件版本/)
})

describe('ScanSettingsTab', () => {
  it('defaults personal libraries to cleanup and lets the user keep missing resources', async () => {
    const { ScanSettingsTab } = await import('./MediaLibrarySettingsTabs')
    const updates: Array<[string, unknown]> = []
    await act(async () => {
      renderer = TestRenderer.create(
        <ScanSettingsTab
          libraryId={library.id}
          library={{ ...library, productionType: 'personal' }}
          scan={{ running: false } as never}
          latestScanSummary={null}
          configDraft={DEFAULT_MEDIA_LIBRARY_CONFIG}
          updateConfigImmediately={async (key, value) => { updates.push([key, value]) }}
          formDisabled={false}
          navigate={() => undefined}
        />
      )
    })
    assert.doesNotMatch(nodeText(renderer!.root), /自动识别文件版本|无码番号白名单/)
    const row = renderer!.root.findAllByType('label').find(item => nodeText(item).includes('自动移除缺失资源'))
    assert.ok(row)
    const toggle = row.findByProps({ role: 'switch' })
    assert.equal(toggle.props.checked, true)
    await act(async () => toggle.props.onChange({ target: { checked: false } }))
    assert.deepEqual(updates, [['removeMissingPersonalResources', false]])
  })

  it('renders scan rule defaults and saves switch changes immediately', async () => {
    const { ScanSettingsTab } = await import('./MediaLibrarySettingsTabs')
    const updates: Array<[string, unknown]> = []
    act(() => {
      renderer = TestRenderer.create(
        <ScanSettingsTab
          libraryId={library.id}
          library={library}
          scan={{
            running: false,
            cancelling: false,
            activeRunId: null,
            progress: null,
            error: null,
            latest: null,
            start: async () => undefined,
            cancel: async () => undefined,
            refreshLatest: async () => undefined
          } as never}
          latestScanSummary={null}
          configDraft={DEFAULT_MEDIA_LIBRARY_CONFIG}
          updateConfigImmediately={async (key, value) => {
            updates.push([key, value])
          }}
          formDisabled={false}
          navigate={() => undefined}
        />
      )
    })

    assert.doesNotMatch(nodeText(renderer!.root), /无码番号白名单|自动识别文件版本|流出标记/)
    const switchFor = (title: string) => {
      const row = renderer!.root.findAllByType('label').find((candidate) => nodeText(candidate).includes(title))
      assert.ok(row)
      return row.findByProps({ role: 'switch' })
    }
    const nfo = switchFor('自动导入本地 NFO')
    const filename = switchFor('直接用文件名作为番号导入')
    assert.equal(nfo.props.checked, true)
    assert.equal(filename.props.checked, false)

    await act(async () => {
      nfo.props.onChange({ target: { checked: false } })
      filename.props.onChange({ target: { checked: true } })
    })

    assert.deepEqual(updates, [['autoImportLocalNfo', false], ['useFilenameAsCode', true]])
  })
})

it('distinguishes scan history loading, failure with retry and an empty result', async () => {
  const { ScanSettingsTab } = await import('./MediaLibrarySettingsTabs')
  let retries = 0
  const render = (latestLoading: boolean, latestError: string | null) => (
    <ScanSettingsTab libraryId={library.id} library={library}
      scan={{running:false,cancelling:false,activeRunId:null,progress:null,error:null,latest:null,
        latestLoading,latestError,start:async()=>undefined,cancel:async()=>undefined,
        refreshLatest:async()=>{retries++}} as never}
      latestScanSummary={null}
      configDraft={DEFAULT_MEDIA_LIBRARY_CONFIG} updateConfigImmediately={async()=>undefined}
      formDisabled={false} navigate={()=>undefined}/>
  )
  await act(async()=>{renderer=TestRenderer.create(render(true,null))})
  assert.match(nodeText(renderer!.root),/正在加载扫描记录/)
  assert.doesNotMatch(nodeText(renderer!.root),/尚无扫描记录/)
  await act(async()=>renderer!.update(render(false,'injected')))
  assert.match(nodeText(renderer!.root),/扫描记录加载失败：injected/)
  const retry=renderer!.root.findAllByType('button').find(node=>nodeText(node)==='重试')
  assert.ok(retry)
  await act(async()=>retry.props.onClick());assert.equal(retries,1)
  await act(async()=>renderer!.update(render(false,null)))
  assert.match(nodeText(renderer!.root),/尚无扫描记录/)
})

it('opens the library scan details in the task center without querying pages in settings', async () => {
  const { ScanSettingsTab } = await import('./MediaLibrarySettingsTabs')
  const summary = {
    libraryId: 1, runId: 'header-only', configRevision: 1, trigger: 'manual',
    startedAt: '2026-09-11T00:00:00Z', finishedAt: '2026-09-11T00:01:00Z',
    status: 'completed_with_errors', scannedFiles: 33, resourcesAdded: 2, resourcesUpdated: 0, resourcesRemoved: 0,
    primaryResourcesPromoted: 0, videosDeleted: 0, skippedFiles: 30, failedFiles: 1, pendingScanGroups: 0,
    pendingScanResources: 0, offlineFolders: [], errorSummary: 'failed'
  } satisfies import('@shared/libraryTypes').LibraryScanSummary
  const routes: unknown[] = []
  let reads = 0
  window.api.scan.getAuditViewPage = async () => { reads++; throw new Error('Unexpected page query') }
  await act(async () => {
    renderer = TestRenderer.create(
      <ScanSettingsTab libraryId={library.id} library={library} scan={{ running: false } as never}
        latestScanSummary={summary} configDraft={DEFAULT_MEDIA_LIBRARY_CONFIG}
        updateConfigImmediately={async () => undefined} formDisabled={false} navigate={path => { routes.push(path) }} />
    )
  })
  assert.match(nodeText(renderer!.root), /33 个文件/)
  assert.doesNotMatch(nodeText(renderer!.root), /异常与待办/)
  const open = renderer!.root.findAllByType('button').find(node => nodeText(node) === '查看扫描明细')
  assert.ok(open)
  await act(async () => open.props.onClick())
  assert.deepEqual(routes, ['/tasks?tab=scan&library=1'])
  assert.equal(reads, 0)
})

describe('EditionRecognitionSettings', () => {
  const disclosure = (title: string) => renderer!.root.findAllByType('details')
    .find(section => nodeText(section.findByType('summary')).startsWith(title))!
  const reset = (title: string) => disclosure(title).findAllByType('button')
    .find(button => button.props['aria-label'] === `恢复${title}的默认规则`)!
  const unused = () => assert.fail('Unexpected configuration update')

  it('uses standard switch rows and shows only the three editable rule disclosures', async () => {
    const { default: EditionRecognitionSettings } = await import('../components/settings/EditionRecognitionSettings')
    const { default: SettingsSwitchRow } = await import('../components/SettingsSwitchRow')
    const { SettingsDisclosure, SettingsRow } = await import('../components/settings/SettingsPrimitives')
    await act(async () => {
      renderer = TestRenderer.create(<EditionRecognitionSettings config={DEFAULT_MEDIA_LIBRARY_CONFIG}
        disabled={false} onChangeRules={unused} onChangeOriginal={unused} onChangePrefixes={unused} />)
    })
    const root = renderer!.root
    assert.equal(root.findAllByProps({ role: 'dialog' }).length, 0)
    assert.deepEqual(root.findAllByType(SettingsSwitchRow).map(row => row.props.title), [
      '自动判断原片是否有码', '自动识别文件版本'
    ])
    assert.equal(root.findByType(SettingsRow).props.title, '未找到版本标记时')
    assert.equal(root.findAllByType(SettingsDisclosure).length, 3)
    assert.doesNotMatch(nodeText(root), /高级设置|所有厂商制作库共用|仅当前库/)
    for (const [title, count, method] of [
      ['无码番号白名单', 12, '匹配完整番号前缀'], ['破解无码标记', 12, '匹配独立标记'], ['流出标记', 8, '匹配独立标记']
    ] as const) {
      const section = disclosure(title)
      assert.ok(!section.props.open)
      assert.equal(nodeText(section.findByType('summary')), `${title} · ${count} 项 · ${method}`)
      assert.equal(section.findAllByType('input').length, 1)
      assert.match(nodeText(section), /不区分大小写/)
      assert.ok(reset(title).props.disabled)
    }
    assert.match(nodeText(disclosure('破解无码标记')), /不能匹配 ABC-123-UCC/)
  })

  it('toggles original recognition while preserving the library prefixes and file version switch', async () => {
    const { default: EditionRecognitionSettings } = await import('../components/settings/EditionRecognitionSettings')
    const changes: boolean[] = []
    function Harness() {
      const [enabled, setEnabled] = React.useState<boolean>()
      return <EditionRecognitionSettings disabled={false}
        config={{ ...DEFAULT_MEDIA_LIBRARY_CONFIG, originalRecognitionEnabled: enabled, uncensoredPrefixes: ['ABC'] }}
        onChangeOriginal={next => { changes.push(next); setEnabled(next) }}
        onChangePrefixes={unused} onChangeRules={unused} />
    }
    await act(async () => { renderer = TestRenderer.create(<Harness />) })
    const root = renderer!.root
    const switches = () => root.findAllByType('input').filter(input => input.props.role === 'switch')
    assert.deepEqual(switches().map(input => input.props.checked), [true, true])
    assert.equal(switches()[0].props['aria-label'], '自动判断原片是否有码')
    act(() => switches()[0].props.onChange({ target: { checked: false } }))
    assert.deepEqual(switches().map(input => input.props.checked), [false, true])
    assert.doesNotMatch(nodeText(root), /无码番号白名单/)
    assert.match(nodeText(root), /仅识别已标为原始有码的影片/)
    assert.ok(disclosure('破解无码标记'))
    act(() => switches()[0].props.onChange({ target: { checked: true } }))
    assert.deepEqual(changes, [false, true])
    assert.ok(root.findByProps({ 'aria-label': '移除厂商标识 ABC' }))
  })

  it('keeps the editor focusable and blocks additional writes while saving', async () => {
    const { default: EditionRecognitionSettings } = await import('../components/settings/EditionRecognitionSettings')
    const render = (saving: boolean) => <EditionRecognitionSettings config={DEFAULT_MEDIA_LIBRARY_CONFIG}
      disabled saving={saving} onChangeRules={unused} onChangeOriginal={unused} onChangePrefixes={unused} />
    await act(async () => { renderer = TestRenderer.create(render(true)) })
    const input = () => renderer!.root.findByProps({ 'aria-label': '添加流出标记' })
    assert.equal(input().props.disabled, false)
    assert.equal(input().props.readOnly, true)
    assert.equal(reset('流出标记').props.disabled, true)
    act(() => input().props.onKeyDown({ key: 'Backspace' }))
    act(() => input().props.onPaste({ clipboardData: { getData: () => 'LX,LY' }, preventDefault() {} }))
    act(() => renderer!.update(render(false)))
    assert.equal(input().props.disabled, true)
  })

  it('prevents a reset from placing a marker in both groups', async () => {
    const { default: EditionRecognitionSettings } = await import('../components/settings/EditionRecognitionSettings')
    const rules = { ...DEFAULT_EDITION_RECOGNITION, leakedTags: [], decensoredTags: ['LEAK'] }
    await act(async () => {
      renderer = TestRenderer.create(<EditionRecognitionSettings
        config={{ ...DEFAULT_MEDIA_LIBRARY_CONFIG, editionRecognition: rules }} disabled={false}
        onChangeRules={unused} onChangeOriginal={unused} onChangePrefixes={unused} />)
    })
    assert.equal(reset('流出标记').props.disabled, true)
    assert.match(nodeText(renderer!.root), /请先从另一组移除冲突标记/)
  })

  it('edits and resets the library prefixes independently of disabled edition tagging', async () => {
    const { default: EditionRecognitionSettings } = await import('../components/settings/EditionRecognitionSettings')
    const updates: string[][] = []
    function Harness() {
      const [prefixes, setPrefixes] = React.useState(['HEYZO'])
      return <EditionRecognitionSettings disabled={false}
        config={{ ...DEFAULT_MEDIA_LIBRARY_CONFIG, uncensoredPrefixes: prefixes,
          editionRecognition: { ...DEFAULT_EDITION_RECOGNITION, enabled: false } }}
        onChangeRules={unused} onChangeOriginal={unused} onChangePrefixes={next => { updates.push(next); setPrefixes(next) }} />
    }
    await act(async () => { renderer = TestRenderer.create(<Harness />) })
    const root = renderer!.root
    assert.doesNotMatch(nodeText(root), /所有厂商制作库共用|仅当前库/)
    assert.doesNotMatch(nodeText(root), /流出标记/)
    const input = () => root.findByProps({ 'aria-label': '添加厂商标识' })
    act(() => root.findByProps({ 'aria-label': '移除厂商标识 HEYZO' }).props.onClick({ stopPropagation() {} }))
    assert.deepEqual(updates.at(-1), [])
    act(() => input().props.onPaste({ clipboardData: { getData: () => 'abc，FC2' }, preventDefault() {} }))
    assert.equal(input().props.value, 'abc，FC2')
    assert.equal(input().props['aria-invalid'], true)
    assert.equal(updates.length, 1)
    act(() => input().props.onPaste({ clipboardData: { getData: () => 'abc，1pondo' }, preventDefault() {} }))
    assert.equal(input().props.value, '')
    assert.equal(input().props['aria-invalid'], undefined)
    assert.deepEqual(updates.at(-1), ['ABC', '1PON'])
    act(() => input().props.onChange({ target: { value: '1pon' } }))
    act(() => input().props.onKeyDown({ key: 'Enter', preventDefault() {} }))
    assert.match(nodeText(root.findByProps({ role: 'alert' })), /别名已在白名单/)
    assert.equal(updates.length, 2)
    act(() => reset('无码番号白名单').props.onClick())
    assert.deepEqual(updates.at(-1), DEFAULT_UNCENSORED_PREFIXES)
    assert.equal(root.findAllByProps({ role: 'alert' }).length, 0)
    assert.equal(root.findAllByProps({ 'aria-label': '添加流出标记' }).length, 0)
  })

  it('edits studio markers, rejects conflicts and preserves custom rules while disabled', async () => {
    const { default: EditionRecognitionSettings } = await import('../components/settings/EditionRecognitionSettings')
    const { default: SelectControl } = await import('../components/SelectControl')
    const updates: EditionRecognition[] = []
    function Harness() {
      const [rules, setRules] = React.useState(DEFAULT_EDITION_RECOGNITION)
      return <EditionRecognitionSettings disabled={false}
        config={{ ...DEFAULT_MEDIA_LIBRARY_CONFIG, editionRecognition: rules }}
        onChangeOriginal={unused} onChangePrefixes={unused} onChangeRules={next => { updates.push(next); setRules(next) }} />
    }
    await act(async () => { renderer = TestRenderer.create(<Harness />) })
    const root = renderer!.root
    const input = () => root.findByProps({ 'aria-label': '添加流出标记' })
    const toggle = () => root.findByProps({ 'aria-label': '自动识别文件版本', role: 'switch' })
    act(() => input().props.onChange({ target: { value: 'uc' } }))
    act(() => input().props.onKeyDown({ key: 'Enter', preventDefault() {} }))
    assert.match(nodeText(root.findByProps({ role: 'alert' })), /不能同时/)
    assert.equal(updates.length, 0)
    act(() => input().props.onChange({ target: { value: '' } }))
    assert.equal(root.findAllByProps({ role: 'alert' }).length, 0)
    act(() => input().props.onPaste({ clipboardData: { getData: () => 'lx， Ly' }, preventDefault() {} }))
    assert.deepEqual(updates.at(-1)?.leakedTags.slice(-2), ['LX', 'LY'])
    act(() => root.findByProps({ 'aria-label': '移除流出标记 LY' }).props.onClick({ stopPropagation() {} }))
    const select = root.findAllByType(SelectControl).find(item => item.props['aria-label'] === '未找到版本标记时')!
    act(() => select.props.onChange({ target: { value: 'unmarked' } }))
    act(() => toggle().props.onChange({ target: { checked: false } }))
    assert.equal(root.findAllByProps({ 'aria-label': '添加流出标记' }).length, 0)
    assert.equal(updates.at(-1)?.enabled, false)
    act(() => toggle().props.onChange({ target: { checked: true } }))
    assert.deepEqual(updates.at(-1), {
      ...DEFAULT_EDITION_RECOGNITION, unmatched: 'unmarked', leakedTags: [...DEFAULT_EDITION_RECOGNITION.leakedTags, 'LX']
    })
    act(() => reset('流出标记').props.onClick())
    assert.deepEqual(updates.at(-1), { ...DEFAULT_EDITION_RECOGNITION, unmatched: 'unmarked' })
  })
})
