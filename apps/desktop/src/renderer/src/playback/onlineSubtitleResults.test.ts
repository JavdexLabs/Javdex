import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { OnlineCandidate, OnlineSubtitleContext, SubtitleVariant } from '@shared/desktop/onlineSubtitles'
import { emptyFilters, filteredResults } from './onlineSubtitleResults'

const context: OnlineSubtitleContext = { id: 'scope', providers: ['xunlei', 'subtitlecat'],
  code: 'ABC-123', disc: 2, name: 'ABC-123-CD2.strm', version: '版本 2', duration: 600 }
const zh: SubtitleVariant = { id: 'file', label: '中文', languages: ['zh-CN'], format: 'srt' }
const ja: SubtitleVariant = { id: 'ja', label: '日语', languages: ['ja'], format: 'ass' }
const match: OnlineCandidate = { id: 'exact', name: 'ABC-123', provider: 'xunlei', codeMatch: true, disc: 2, variants: [zh], duration: 600 }

test('code, disc, Chinese preference, duration and original order rank candidates independently', () => {
  const list = filteredResults([
    { ...match, id: 'other', disc: 1 }, { ...match, id: 'wrong', codeMatch: false },
    { ...match, id: 'unspecified', disc: null }, { ...match, id: 'ja', variants: [ja] },
    { ...match, id: 'tw', variants: [{ ...zh, languages: ['zh-TW'] }] },
    { ...match, id: 'long', duration: 698 }, match, { ...match, id: 'same' }
  ], context, emptyFilters)
  assert.deepEqual(list.map(({ row }) => row.id), ['exact', 'same', 'long', 'tw', 'ja', 'unspecified', 'other', 'wrong'])
  assert.deepEqual(list.filter(entry => entry.otherDisc).map(({ row }) => row.id), ['other'])
})

test('language and format filters keep unresolved groups and only match a single compatible file', () => {
  const group: OnlineCandidate = { ...match, provider: 'subtitlecat', variants: null }
  const filters = { provider: 'subtitlecat', language: 'zh-CN', format: 'ass' }
  assert.equal(filteredResults([match, group], context, filters).length, 1)
  group.variants = [zh, ja]
  assert.equal(filteredResults([group], context, filters).length, 0)
  assert.deepEqual(filteredResults([group], context, { ...filters, format: '' })[0].files, [zh])
})

test('a bilingual download appears once under either language and only if its format matches', () => {
  const bilingual: SubtitleVariant = { ...zh, languages: ['en', 'zh-CN'] }
  const rows = [{ ...match, variants: [bilingual] }]
  for (const language of ['', 'en', 'zh-CN']) {
    assert.deepEqual(filteredResults(rows, context, { ...emptyFilters, language })[0].files, [bilingual])
  }
  assert.equal(filteredResults(rows, context, { ...emptyFilters, language: 'ja' }).length, 0)
  assert.equal(filteredResults(rows, context, { ...emptyFilters, language: 'en', format: 'ass' }).length, 0)
})
