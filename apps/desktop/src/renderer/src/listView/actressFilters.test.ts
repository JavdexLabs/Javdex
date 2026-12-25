import { it } from 'node:test'
import assert from 'node:assert/strict'
import { actressQueryHash, patchSearchParams } from './listQueryParams'
import { maleProfilePatch, profileChips, rangeParam, readActressFilters } from './actressFilters'

it('keeps valid profile conditions, removes chips individually and clears female-only filters on male', () => {
  const params = new URLSearchParams('q=A&blood=O,A,O,X&age=-20&works=0-0&missing=cupSize,birthDate&hip=85-&cup=C')
  const filters = readActressFilters(params, 'all')
  assert.deepEqual(filters.blood, ['A', 'O'])
  assert.deepEqual(filters.works, { min: 0, max: 0 })
  assert.equal(rangeParam(filters.works!), '0-0')
  assert.equal(rangeParam(filters.age!), '-20')
  let next = params
  const chips = profileChips(filters, patch => { next = patchSearchParams(params, patch) })
  chips.find(chip => chip.label === '血型 A')!.onRemove()
  assert.equal(next.get('blood'), 'O')
  assert.notEqual(actressQueryHash(params), actressQueryHash(next))
  next = patchSearchParams(next, maleProfilePatch(filters))
  assert.equal(next.get('q'), 'A')
  assert.equal(next.get('hip'), null)
  assert.equal(next.get('cup'), null)
  assert.equal(next.get('missing'), 'birthDate')
  assert.equal(readActressFilters(params, 'male').hip, undefined)
})
