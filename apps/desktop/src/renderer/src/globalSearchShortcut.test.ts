import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  GLOBAL_SEARCH_ID,
  isGlobalSearchShortcut,
  focusGlobalSearch
} from './globalSearchShortcut'

describe('global search shortcut', () => {
  it('accepts Cmd/Ctrl+K and rejects unrelated key combinations', () => {
    assert.equal(isGlobalSearchShortcut({ metaKey: true, ctrlKey: false, key: 'k' }), true)
    assert.equal(isGlobalSearchShortcut({ metaKey: false, ctrlKey: true, key: 'K' }), true)
    assert.equal(isGlobalSearchShortcut({ metaKey: false, ctrlKey: false, key: 'k' }), false)
    assert.equal(isGlobalSearchShortcut({ metaKey: true, ctrlKey: false, key: 'p' }), false)
  })

  it('focuses and selects the global search input', () => {
    const actions: string[] = []
    focusGlobalSearch({
      getElementById(id) {
        assert.equal(id, GLOBAL_SEARCH_ID)
        return {
          focus: () => actions.push('focus'),
          select: () => actions.push('select')
        }
      }
    })
    assert.deepEqual(actions, ['focus', 'select'])
  })
})
