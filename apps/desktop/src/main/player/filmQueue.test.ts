import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FilmQueue } from './filmQueue'

function entry(videoId: number) {
  return { videoId, libraryId: 1 }
}

test('next requests move existing films in request order without touching the playing film or source list', () => {
  const source = [1, 2, 3, 4].map(entry)
  const queue = new FilmQueue()
  queue.replace(source, 1)
  queue.playNext([entry(4)])
  queue.playNext([entry(3)])

  assert.deepEqual(queue.entries.map(item => item.videoId), [1, 4, 3, 2])
  assert.equal(queue.current?.videoId, 1)
  assert.deepEqual(source.map(item => item.videoId), [1, 2, 3, 4])
})

test('a film belongs to one library and version until a different version is explicitly requested', () => {
  const queue = new FilmQueue()
  const pinned = { ...entry(4), resourceId: 42 }
  queue.replace([entry(1), entry(2), pinned, { videoId: 4, libraryId: 3 }], 1)
  assert.equal(queue.entries.length, 3)
  queue.playNext([{ videoId: 4, libraryId: 2 }, entry(4), entry(1)])
  assert.deepEqual(queue.entries, [entry(1), pinned, entry(2)])
  const other = { videoId: 4, libraryId: 2, resourceId: 54 }
  queue.playNext([other])
  queue.playNext([{ ...entry(1), resourceId: 15 }])
  assert.deepEqual(queue.entries, [entry(1), other, entry(2)])
})

test('a sequential run keeps earlier films reachable and wraps only in queue repeat', () => {
  const queue = new FilmQueue()
  queue.replace(Array.from({ length: 100 }, (_, index) => entry(index + 1)), 20)
  assert.equal(queue.entries.length, 100)
  assert.equal(queue.previous()?.videoId, 19)
  assert.equal(queue.next()?.videoId, 21)
  queue.select(100)
  assert.equal(queue.next(), undefined)
  queue.setRepeat('all')
  assert.equal(queue.next()?.videoId, 1)
  queue.select(1)
  assert.equal(queue.previous()?.videoId, 100)
})

test('arranging before starting, after stopping, and after completion never starts playback', () => {
  const queue = new FilmQueue()
  queue.playNext([entry(1)])
  queue.playNext([entry(2), entry(3)])
  assert.equal(queue.current?.videoId, 1)
  assert.equal(queue.next()?.videoId, 2)
  queue.select(2)
  queue.playNext([entry(5)])
  assert.deepEqual(queue.entries.map(item => item.videoId), [1, 2, 5, 3])
  assert.equal(queue.current?.videoId, 2)
  queue.select(3)
  queue.finish()
  assert.equal(queue.ended, true)
  queue.playNext([entry(6), entry(7)])
  assert.equal(queue.ended, false)
  assert.equal(queue.current?.videoId, 6)
  assert.equal(queue.next()?.videoId, 7)
})

test('single repeat applies to a natural end and manual stepping keeps it, scheduling another film exits it', () => {
  const queue = new FilmQueue()
  queue.replace([1, 2, 3].map(entry), 1)
  queue.setRepeat('one')
  queue.playNext([entry(1)])
  assert.equal(queue.next('ended')?.videoId, 1)
  queue.select(queue.next()!.videoId)
  assert.equal(queue.next('ended')?.videoId, 2)
  assert.equal(queue.previous()?.videoId, 1)
  queue.playNext([entry(3)])
  assert.equal(queue.repeat, 'off')
  assert.equal(queue.next('ended')?.videoId, 3)
})

function shuffled() {
  const draws = [0.6, 0.5, 0.75]
  const queue = new FilmQueue(() => draws.shift() ?? 0)
  queue.replace([1, 2, 3, 4, 5].map(entry), 3)
  queue.setShuffle(true)
  return queue
}

test('shuffle begins at the chosen film, saves the arranged order, and unshuffles without changing films', () => {
  const queue = shuffled()
  assert.deepEqual(queue.entries.map(item => item.videoId), [3, 1, 5, 2, 4])
  queue.select(1)
  assert.equal(queue.previous()?.videoId, 3)
  assert.deepEqual(queue.saveIds(), [1, 2, 3, 4, 5])
  assert.deepEqual(queue.saveIds([5, 2, 1]), [1, 2, 5])
  queue.setShuffle(false)
  assert.deepEqual(queue.entries.map(item => item.videoId), [1, 2, 3, 4, 5])
  assert.equal(queue.current?.videoId, 1)
})

test('scheduling during shuffle preserves other positions and lets the user bring back an earlier film', () => {
  const queue = shuffled()
  queue.select(1)
  queue.playNext([entry(4)])
  assert.deepEqual(queue.entries.map(item => item.videoId), [3, 1, 4, 5, 2])
  assert.equal(queue.shuffle, true)
  queue.playNext([entry(3), entry(6)])
  assert.deepEqual(queue.entries.map(item => item.videoId), [1, 4, 3, 6, 5, 2])
  assert.deepEqual(queue.saveIds(), [1, 4, 3, 6, 2, 5])
  queue.setShuffle(false)
  assert.equal(queue.next()?.videoId, 4)
})

test('only an effective move commits the displayed shuffle as the new manual order, even for a group containing the current film', () => {
  const queue = shuffled()
  queue.select(1)
  queue.move([1, 5], 2)
  assert.equal(queue.shuffle, true)
  queue.move([2, 1], 3)
  assert.equal(queue.shuffle, false)
  assert.deepEqual(queue.saveIds(), [1, 2, 3, 5, 4])
  assert.equal(queue.current?.videoId, 1)
  assert.equal(queue.next()?.videoId, 2)
  queue.move([1], null)
  assert.deepEqual(queue.saveIds(), [2, 3, 5, 4, 1])
  assert.equal(queue.next(), undefined)
})

test('a random cycle has a stable upcoming announcement and commits a fresh permutation only when started', () => {
  const queue = shuffled()
  queue.select(4)
  assert.equal(queue.next('ended'), undefined)
  queue.setRepeat('all')
  const upcoming = queue.next('ended')!
  assert.notEqual(upcoming.videoId, 4)
  assert.equal(queue.next('ended')?.videoId, upcoming.videoId)
  assert.deepEqual(queue.entries.map(item => item.videoId), [3, 1, 5, 2, 4])
  queue.select(upcoming.videoId)
  assert.deepEqual(queue.entries.map(item => item.videoId), [2, 3, 4, 5, 1])
  assert.equal(queue.index, 0)
  queue.replace([4, 5, 6].map(entry), 6)
  assert.equal(queue.entries[0].videoId, 6)
  assert.deepEqual(queue.saveIds(), [4, 5, 6])
})

test('removing the current film chooses the next surviving film and never starts over at the end', () => {
  const queue = shuffled()
  queue.select(1)
  const following = queue.remove([1, 5, 4])
  assert.equal(following?.videoId, 2)
  assert.deepEqual(queue.entries.map(item => item.videoId), [3, 2])
  assert.deepEqual(queue.saveIds(), [2, 3])
  assert.equal(queue.current?.videoId, 2)
  queue.setRepeat('all')
  assert.equal(queue.remove([2]), undefined)
  assert.equal(queue.current?.videoId, 3)
  assert.deepEqual(queue.saveIds(), [3])
  queue.clear()
  assert.equal(queue.entries.length, 0)
  assert.equal(queue.shuffle, true)
  assert.equal(queue.repeat, 'all')
})

test('replacing a version affects both orders without moving the film or replacing the queue', () => {
  const queue = shuffled()
  queue.setVersion({ ...entry(3), resourceId: 31 })
  queue.setVersion({ ...entry(5), resourceId: 50 })
  assert.deepEqual(queue.current, { ...entry(3), resourceId: 31 })
  assert.deepEqual(queue.entries.map(item => item.videoId), [3, 1, 5, 2, 4])
  queue.setShuffle(false)
  assert.equal(queue.entries[4].resourceId, 50)
  queue.setVersion(entry(5))
  assert.deepEqual(queue.entries[4], entry(5))
})

const playlist = { kind: 'playlist', playlistId: 12 } as const

test('refresh applies before and after the cursor, retaining a removed playing film only until the switch', () => {
  const queue = new FilmQueue()
  queue.replace([1, 2, 3, 4].map(entry), 2, playlist)
  queue.refresh([5, 2, 4].map(entry), 2)
  assert.deepEqual(queue.entries.map(item => item.videoId), [5, 2, 4])
  queue.refresh([5, 4].map(entry), 2)
  assert.equal(queue.current?.videoId, 2)
  assert.equal(queue.next()?.videoId, 4)
  queue.select(4)
  assert.deepEqual(queue.entries.map(item => item.videoId), [5, 4])
  assert.equal(queue.current?.videoId, 4)
  queue.finish()
  queue.refresh([6, 5, 4, 8].map(entry))
  assert.equal(queue.ended, true)
  assert.deepEqual(queue.saveIds(), [6, 5, 4, 8])
})

test('no-op clicks keep following the source and real edits and confirmed deletion freeze it', () => {
  for (const action of ['version', 'next', 'move', 'remove', 'gone'] as const) {
    const queue = new FilmQueue()
    queue.replace([1, 2, 3, 4].map(entry), 1, playlist)
    queue.playNext([entry(1), entry(2)])
    queue.move([3], 4)
    queue.setVersion(entry(4))
    queue.remove([99])
    assert.deepEqual(queue.source, playlist)
    if (action === 'version') queue.setVersion({ ...entry(4), resourceId: 43 })
    if (action === 'next') queue.playNext([entry(4)])
    if (action === 'move') queue.move([3], 2)
    if (action === 'remove') queue.remove([2])
    if (action === 'gone') queue.refresh(null)
    assert.equal(queue.source, undefined)
    const fixed = queue.saveIds()
    queue.refresh([5, 4].map(entry))
    assert.deepEqual(queue.saveIds(), fixed)
  }
})

test('refreshing a shuffled source keeps the established round and inserts discoveries only after the current film', () => {
  const draws = [0.6, 0.5, 0.75]
  const queue = new FilmQueue(() => draws.shift() ?? 0)
  queue.replace([1, 2, 3, 4, 5].map(entry), 3, playlist)
  queue.setShuffle(true)
  queue.select(1)
  queue.refresh([6, 1, 2, 3, 5].map(entry), 1)
  assert.deepEqual(queue.saveIds(), [6, 1, 2, 3, 5])
  assert.deepEqual(queue.entries.map(item => item.videoId), [3, 1, 6, 5, 2])
  queue.refresh([6, 2, 3, 5].map(entry), 1)
  queue.select(6)
  assert.deepEqual(queue.entries.map(item => item.videoId), [3, 6, 5, 2])
  assert.deepEqual(queue.saveIds(), [6, 2, 3, 5])
})

test('skipping an unavailable first film in a new shuffled round still commits that round', () => {
  const queue = new FilmQueue(() => 0)
  queue.replace([1, 2, 3, 4].map(entry), 1)
  queue.setShuffle(true)
  queue.setRepeat('all')
  queue.select(queue.entries.at(-1)!.videoId)
  const failed = queue.next('ended')!
  const playable = queue.next('ended', 1)!
  queue.select(playable.videoId)
  assert.equal(queue.index, 1)
  assert.equal(queue.previous()?.videoId, failed.videoId)
  assert.equal(new Set(queue.entries.map(item => item.videoId)).size, 4)
  assert.deepEqual(queue.saveIds(), [1, 2, 3, 4])
})

test('a removed source tail is kept only until current playback ends, even without a successor', () => {
  const queue = new FilmQueue()
  const source = { kind: 'playlist', playlistId: 7 } as const
  queue.replace([1, 2, 3].map(entry), 3, source)
  queue.refresh([1, 2].map(entry), 3)
  assert.equal(queue.current?.videoId, 3)
  queue.finish()
  assert.deepEqual(queue.saveIds(), [1, 2])
  assert.equal(queue.current?.videoId, 2)
  assert.equal(queue.ended, true)
  assert.equal(queue.source, source)
})

test('a disappearing waiting film selects the nearest surviving successor then predecessor in the prior round', () => {
  const queue = new FilmQueue()
  queue.replace([1, 2, 3, 4, 5].map(entry), 2, { kind: 'playlist', playlistId: 7 })
  queue.refresh([6, 1, 4, 5].map(entry))
  assert.equal(queue.current?.videoId, 4)
  queue.refresh([9, 1, 6].map(entry))
  assert.equal(queue.current?.videoId, 1)
  queue.refresh([])
  assert.equal(queue.index, -1)
  queue.refresh([7, 8].map(entry))
  assert.equal(queue.current?.videoId, 7)
})

test('a restored nonempty round without a surviving current id waits on its first visible film', () => {
  const queue = new FilmQueue()
  queue.restore({ entries: [1, 2].map(entry), round: [2, 1], currentId: null, ended: false, nextTail: 1 })
  assert.equal(queue.current?.videoId, 2)
  queue.playNext([entry(3)])
  assert.deepEqual(queue.entries.map(row => row.videoId), [2, 1, 3])
})

test('hovering next at the end of a shuffled loop cannot turn a direct pick into a new round', () => {
  const queue = new FilmQueue(() => 0)
  queue.restore({ entries: [1, 2, 3].map(entry), round: [1, 2, 3], currentId: 3, ended: false, nextTail: null })
  queue.setRepeat('all')
  const target = queue.previewNext()!
  queue.select(target.videoId)
  assert.deepEqual(queue.entries.map(row => row.videoId), [1, 2, 3])
  queue.select(3)
  assert.deepEqual(queue.previewNext(), queue.next())
  queue.select(target.videoId)
  assert.equal(queue.index, 0)
})
