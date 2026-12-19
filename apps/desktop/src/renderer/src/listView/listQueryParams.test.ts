import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  LIST_PARAM,
  canonicalizeLibrarySearchParams,
  libraryQueryHash,
  libraryVideoQueryFromSearchParams,
  isDefaultLibraryParams,
  parseVideoResourceFilters,
  videoResourceFiltersParam
} from './listQueryParams'

describe('library resource filter URL contract', () => {
  it('restores the old combined playback filter under the corresponding field', () => {
    for (const [old, key] of [
      ['leaked', 'edition'], ['decensored', 'edition'], ['original', 'edition'],
      ['censored', 'censorship'], ['uncensored', 'censorship'], ['vr', 'playback']
    ] as const) {
      const before = new URLSearchParams({ playback: old })
      const params = canonicalizeLibrarySearchParams(before)
      assert.deepEqual([...params], [[key, old]])
      assert.equal(libraryVideoQueryFromSearchParams(params)[key], old)
      assert.equal(libraryQueryHash(before), libraryQueryHash(params))
      assert.equal(isDefaultLibraryParams(params), false)
    }
    const explicit = canonicalizeLibrarySearchParams(new URLSearchParams('edition=original&playback=leaked'))
    assert.equal(explicit.toString(), 'edition=original')
  })

  it('keeps type, edition and playback feature independent in the list and scroll cache', () => {
    const params = new URLSearchParams('censorship=censored&edition=leaked&playback=flat')
    const query = libraryVideoQueryFromSearchParams(params)
    assert.equal(query.censorship, 'censored')
    assert.equal(query.edition, 'leaked')
    assert.equal(query.playback, 'flat')
    for (const key of ['censorship', 'edition', 'playback']) {
      const rest = new URLSearchParams(params)
      rest.delete(key)
      assert.notEqual(libraryQueryHash(rest), libraryQueryHash(params))
    }
    const unmarked = new URLSearchParams('censorship=unmarked&edition=unmarked&playback=unknown')
    assert.equal(canonicalizeLibrarySearchParams(unmarked).toString(), 'censorship=unmarked')
    assert.equal(isDefaultLibraryParams(unmarked), false)
    assert.equal(canonicalizeLibrarySearchParams(params, true).toString(), 'playback=flat')
    assert.equal(canonicalizeLibrarySearchParams(new URLSearchParams('playback=original&q=ab'), true).toString(), 'q=ab')
  })

  it('preserves external rating sorting in shared URLs', () => {
    const params = canonicalizeLibrarySearchParams(new URLSearchParams('sort=external_rating&dir=asc'))
    const query = libraryVideoQueryFromSearchParams(params)
    assert.equal(query.sortBy, 'external_rating')
    assert.equal(query.sortDir, 'asc')
  })
  it('parses valid unique values in canonical order and ignores invalid values', () => {
    assert.deepEqual(parseVideoResourceFilters('none,direct,bad,direct,local'), [
      'local',
      'direct',
      'none'
    ])
  })

  it('omits the default all-resources state and canonicalizes copied URLs', () => {
    assert.equal(videoResourceFiltersParam([]), null)
    const original = new URLSearchParams('q=test&resources=none,bad,direct,direct')
    const normalized = canonicalizeLibrarySearchParams(original)

    assert.equal(normalized.get(LIST_PARAM.q), 'test')
    assert.equal(normalized.get(LIST_PARAM.resources), 'direct,none')
    assert.deepEqual(libraryVideoQueryFromSearchParams(normalized).resourceKinds, [
      'direct',
      'none'
    ])
  })

  it('removes a resource parameter containing only invalid values', () => {
    const normalized = canonicalizeLibrarySearchParams(
      new URLSearchParams('resources=ftp,unknown')
    )
    assert.equal(normalized.has(LIST_PARAM.resources), false)
  })

  it('includes applied resource filters in the query and scroll-memory hash', () => {
    const unfiltered = new URLSearchParams()
    const filtered = new URLSearchParams('resources=magnet,web')

    assert.notEqual(libraryQueryHash(unfiltered), libraryQueryHash(filtered))
    assert.deepEqual(libraryVideoQueryFromSearchParams(filtered).resourceKinds, ['web', 'magnet'])
  })

  it('keeps pending scrape as an independent canonical filter dimension', () => {
    const pending = canonicalizeLibrarySearchParams(new URLSearchParams('pending=pending'))
    const invalid = canonicalizeLibrarySearchParams(new URLSearchParams('pending=maybe'))

    assert.equal(pending.get(LIST_PARAM.pending), 'pending')
    assert.equal(libraryVideoQueryFromSearchParams(pending).pendingScrape, 'pending')
    assert.equal(invalid.has(LIST_PARAM.pending), false)
    assert.notEqual(libraryQueryHash(pending), libraryQueryHash(new URLSearchParams()))
  })

  it('resolves omitted sort state from each media library configuration', () => {
    const params = new URLSearchParams()
    const configured = {
      status: 'all' as const,
      year: 'all' as const,
      sortBy: 'code' as const,
      sortDir: 'asc' as const
    }

    const query = libraryVideoQueryFromSearchParams(params, configured)
    assert.equal(query.sortBy, 'code')
    assert.equal(query.sortDir, 'asc')
    assert.equal(isDefaultLibraryParams(params, configured), true)
    assert.notEqual(libraryQueryHash(params, configured), libraryQueryHash(params))
  })
})
