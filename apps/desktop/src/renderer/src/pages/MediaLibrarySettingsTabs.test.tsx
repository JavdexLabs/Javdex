import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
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
