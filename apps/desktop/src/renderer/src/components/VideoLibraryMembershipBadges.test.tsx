import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import React from 'react'
import TestRenderer from 'react-test-renderer'
import type { MediaLibraryBadge } from '@shared/catalogTypes'
import SelectControl from './SelectControl'
import VideoLibraryMembershipBadges from './VideoLibraryMembershipBadges'

Object.defineProperty(globalThis, 'React', {
  configurable: true,
  value: React
})

function library(libraryId: number, name: string): MediaLibraryBadge {
  return { libraryId, name, icon: 'library', color: 'slate' }
}

describe('VideoLibraryMembershipBadges', () => {
  it('shows a single membership without a redundant tab stop', () => {
    const renderer = TestRenderer.create(
      <VideoLibraryMembershipBadges activeLibraryId={1} libraries={[library(1, '主库')]} onSelectLibrary={() => {}} />
    )
    assert.deepEqual(renderer.root.findByProps({ title: '当前媒体库：主库' }).children, ['主库'])
    assert.equal(renderer.root.findAllByType('button').length, 0)
    renderer.unmount()
  })

  it('puts the active resource scope first and names the other memberships accessibly', () => {
    const renderer = TestRenderer.create(
      <VideoLibraryMembershipBadges
        onSelectLibrary={() => {}}
        activeLibraryId={2}
        libraries={[library(1, '主库'), library(2, '收藏库'), library(3, '离线库')]}
      />
    )

    const root = renderer.root.findByProps({
      'aria-label': '当前媒体库：收藏库；其它媒体库：主库、离线库'
    })
    const picker = root.findByType(SelectControl)
    assert.equal(picker.props.value, 2)
    assert.equal(picker.props.displayLabel, '收藏库')
    assert.deepEqual(React.Children.map(picker.props.children, option => option.props.children), ['收藏库', '主库', '离线库'])
    renderer.unmount()
  })

  it('keeps every library selectable, including memberships after the third', () => {
    const selected: number[] = []
    const renderer = TestRenderer.create(
      <VideoLibraryMembershipBadges
        onSelectLibrary={(id) => selected.push(id)}
        activeLibraryId={4}
        libraries={[
          library(1, '一'),
          library(2, '二'),
          library(3, '三'),
          library(4, '四'),
          library(5, '五')
        ]}
      />
    )

    const picker = renderer.root.findByType(SelectControl)
    assert.deepEqual(React.Children.map(picker.props.children, option => option.props.value), [4, 1, 2, 3, 5])
    picker.props.onChange({ target: { value: '4' } })
    picker.props.onChange({ target: { value: '5' } })
    assert.deepEqual(selected, [5])
    renderer.unmount()
  })
})
