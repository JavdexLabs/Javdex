import assert from 'node:assert/strict'
import { it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { createMediaLibraryDraft } from '../mediaLibrarySettingsState'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {} } })

it('uses the shared switch for home discovery and keeps changes in the settings draft', async () => {
  const { DisplaySettingsTab } = await import('./MediaLibrarySettingsTabs')
  const config = createMediaLibraryDraft().config
  const changes: unknown[] = []
  let saves = 0
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(<DisplaySettingsTab configDraft={config} productionType="studio" formDisabled={false}
      updateConfigDraft={(key, value) => { changes.push([key, value]) }}
      saveConfig={async () => { saves += 1 }} />)
  })
  try {
    const control = renderer.root.findByProps({ role: 'switch' })
    assert.equal(control.type, 'input')
    await act(async () => control.props.onChange({ target: { checked: false } }))
    assert.deepEqual(changes, [['includeInHomeDiscovery', false]])
    assert.equal(saves, 0)
  } finally {
    renderer.unmount()
  }
})

it('omits code sorting from personal library defaults', async () => {
  const { default: SelectControl } = await import('../components/SelectControl')
  const { DisplaySettingsTab } = await import('./MediaLibrarySettingsTabs')
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(<DisplaySettingsTab configDraft={createMediaLibraryDraft().config}
      productionType="personal" formDisabled={false} updateConfigDraft={() => undefined} />)
  })
  try {
    const sort = renderer.root.findAllByType(SelectControl)[0]
    const values = React.Children.toArray(sort.props.children)
      .filter((option): option is React.ReactElement<{ value: string }> => React.isValidElement(option))
      .map(option => option.props.value)
    assert.ok(values.includes('add_time'))
    assert.ok(!values.includes('code'))
  } finally {
    renderer.unmount()
  }
})

it('offers only the automatic cover switch in local and remote personal library options', async () => {
  const { default: Field } = await import('../components/MediaLibraryProductionField')
  const draft = { ...createMediaLibraryDraft(), productionType: 'personal' as const }
  const changes: unknown[] = []
  const props = { draft, disabled: false, onChange: (patch: unknown) => { changes.push(patch) } }
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => { renderer = TestRenderer.create(<Field {...props} />) })
  try {
    const coverSwitch = () => renderer.root.findByProps({ role: 'switch' })
    assert.equal(coverSwitch().props.checked, true)
    await act(async () => coverSwitch().props.onChange({ target: { checked: false } }))
    assert.deepEqual(changes, [{ productionType: 'personal', autoPersonalCover: false }])
    await act(async () => renderer.update(<Field {...props} remoteMode />))
    assert.equal(coverSwitch().props.checked, true)
    await act(async () => renderer.update(<Field {...props} remoteMode draft={{ ...draft, autoPersonalCover: true,
      personalCoverDevice: { name: '书房电脑', current: false, pending: 3 } }} />))
    const takeover = renderer.root.findAllByType('button').find(button => button.findAllByType('span').some(span => span.children.includes('改为本机执行')))
    assert.ok(takeover)
    await act(async () => takeover.props.onClick())
    assert.deepEqual(changes.at(-1), { takeOverCovers: true })
    await act(async () => renderer.update(<Field {...props} draft={{...draft, productionType:'studio'}} />))
    assert.equal(renderer.root.findAllByProps({ role: 'switch' }).length, 0)
  } finally {
    renderer.unmount()
  }
})
