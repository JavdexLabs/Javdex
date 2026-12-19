import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInteractionLayers } from './interactionLayers'

function escape(extra = {}) {
  return Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', ...extra }) as KeyboardEvent
}

test('ownership beats child-before-parent registration, Escape dismisses only the top layer', () => {
  const stack = createInteractionLayers()
  const calls: string[] = []
  const removeChild = stack.register({ id: 'select', parentId: 'dialog', root: () => null, dismiss: () => calls.push('select') })
  const removeParent = stack.register({ id: 'dialog', modal: true, root: () => null, dismiss: () => calls.push('dialog') })
  stack.handleKey(escape())
  assert.deepEqual(calls, ['select'])
  assert.equal(stack.isTop('dialog'), false)
  assert.equal(stack.isActiveModal('dialog'), true, 'a child select owns keys, while its dialog remains the active modal')
  const removeNested = stack.register({ id: 'nested', parentId: 'dialog', modal: true, root: () => null })
  assert.equal(stack.isActiveModal('dialog'), false)
  assert.equal(stack.isActiveModal('nested'), true)
  removeNested()
  assert.equal(stack.isActiveModal('dialog'), true)
  removeChild()
  stack.handleKey(escape())
  assert.deepEqual(calls, ['select', 'dialog'])
  removeParent()
  assert.equal(stack.hasModal(), false)
})

test('a preview owns window close only while it is the active modal', () => {
  const stack = createInteractionLayers()
  const changes: boolean[] = []
  const removePreview = stack.register({ id: 'preview', modal: true, root: () => null })
  const stop = stack.observeActiveModal('preview', active => changes.push(active))
  const removeMenu = stack.register({ id: 'menu', parentId: 'preview', root: () => null })
  removeMenu()
  assert.deepEqual(changes, [true])
  const removePlayer = stack.register({ id: 'player', modal: true, root: () => null })
  removePlayer()
  assert.deepEqual(changes, [true, false, true])
  stop()
  removePreview()
  assert.deepEqual(changes, [true, false, true, false])
})

test('composition and handled keys are ignored; a non-dismissible top layer still consumes Escape', () => {
  const stack = createInteractionLayers()
  let dismissed = 0
  stack.register({ id: 'dialog', root: () => null, dismiss: () => dismissed++ })
  const handled = escape(); handled.preventDefault()
  for (const event of [handled, escape({ isComposing: true }), escape({ keyCode: 229 })]) stack.handleKey(event)
  assert.equal(dismissed, 0)
  stack.register({ id: 'task', root: () => null })
  const blocked = escape(); stack.handleKey(blocked)
  assert.equal(blocked.defaultPrevented, true)
  assert.equal(dismissed, 0)
})

test('task shortcut policy remains active through an owned detail layer but not unrelated layers', () => {
  const stack = createInteractionLayers()
  const calls: string[] = []
  stack.register({ id: 'task', root: () => null, modal: true, blockShortcut: event => event.ctrlKey && event.key === 'r' })
  const removeDetail = stack.register({ id: 'detail', parentId: 'task', root: () => null, modal: true, dismiss: () => calls.push('detail') })
  const refresh = escape({ key: 'r', ctrlKey: true })
  assert.equal(stack.blocksShortcut(refresh), true)
  stack.handleKey(refresh)
  assert.equal(refresh.defaultPrevented, true)
  stack.handleKey(escape())
  assert.deepEqual(calls, ['detail'], 'Escape still belongs to the detail')
  removeDetail()
  assert.equal(stack.blocksShortcut(escape({ key: 'r', ctrlKey: true })), true)
  stack.register({ id: 'unrelated', root: () => null })
  assert.equal(stack.blocksShortcut(escape({ key: 'r', ctrlKey: true })), false)
})

test('a restored viewing branch cannot take keys from an existing overlay, while a new action still can', () => {
  const stack = createInteractionLayers()
  const calls: string[] = []
  const removeImage = stack.register({ id: 'image', modal: true, root: () => null, dismiss: () => calls.push('image') })
  stack.register({ id: 'player-menu', parentId: 'player', root: () => null, dismiss: () => calls.push('menu') })
  stack.register({ id: 'player', modal: true, restoring: true, root: () => null, dismiss: () => calls.push('player') })
  assert.equal(stack.isActiveModal('image'), true)
  stack.handleKey(escape())
  assert.deepEqual(calls, ['image'])
  removeImage()
  assert.equal(stack.isTop('player-menu'), true, 'restored descendants still belong to their parent')
  stack.register({ id: 'new-action', modal: true, root: () => null })
  assert.equal(stack.isTop('new-action'), true)
})
for (const imageAbove of [false, true]) test(`remounting a player preserves its former order with an image ${imageAbove ? 'above' : 'below'}`, () => {
  const stack = createInteractionLayers()
  const key = {}
  const calls: string[] = []
  const image = () => stack.register({ id: 'image', modal: true, root: () => null, dismiss: () => calls.push('image') })
  if (!imageAbove) image()
  const remove = stack.register({ id: 'old-player', restorationKey: key, root: () => null })
  if (imageAbove) image()
  remove()
  stack.register({ id: 'new-player', restorationKey: key, restoring: true, root: () => null, dismiss: () => calls.push('player') })
  stack.handleKey(escape())
  assert.deepEqual(calls, [imageAbove ? 'image' : 'player'])
})
for (const imageAbove of [false, true]) test(`restored child-before-parent registration retains the entire branch ${imageAbove ? 'below' : 'above'} an image`, () => {
  const stack = createInteractionLayers()
  const key = {}
  const image = () => stack.register({ id: 'image', root: () => null })
  if (!imageAbove) image()
  const remove = stack.register({ id: 'old-player', restorationKey: key, root: () => null })
  if (imageAbove) image()
  remove()
  stack.register({ id: 'menu', parentId: 'new-player', root: () => null })
  stack.register({ id: 'new-player', restorationKey: key, restoring: true, root: () => null })
  assert.equal(stack.isTop(imageAbove ? 'image' : 'menu'), true)
})
