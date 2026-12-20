import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { probeManageStorage } from './manageStorageProbe'

test('offline shares block activation and restore but not disabling or access to an unrelated local root', async t => {
  const db = new Database(':memory:')
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    db.close()
  })
  db.exec(`
    CREATE TABLE media_library_roots (id INTEGER, library_id INTEGER, path TEXT, state TEXT);
    INSERT INTO media_library_roots VALUES (1, 1, '/media/nas', 'archived'), (2, 1, '/media/local', 'active');
    CREATE TABLE video_resources (id INTEGER, library_id INTEGER, root_id INTEGER);
    INSERT INTO video_resources VALUES (11, 1, 1), (12, 1, 2);
    CREATE TABLE catalog_network_roots (root_id INTEGER);
    INSERT INTO catalog_network_roots VALUES (1);
  `)
  Object.defineProperty(process, 'platform', { value: 'linux' })
  const read = fs.readFileSync
  // An unsupported dialect is unverifiable without starting a real NAS client.
  t.mock.method(fs, 'readFileSync', (file: string, ...args: unknown[]) => {
    if (file === '/proc/self/mountinfo') {
      return '1 0 8:1 / / rw - ext4 /dev/disk rw\n2 1 0:2 / /media/nas rw - cifs //nas/movies rw,vers=1.0'
    }
    return Reflect.apply(read, fs, [file, ...args])
  })
  const probe = (input: object) => probeManageStorage('libraries.updateRoot', { libraryId: 1, ...input }, db)
  await assert.rejects(async () => probe({ rootId: 1, state: 'active' }), { code: 'ROOT_OFFLINE' })
  await assert.rejects(async () => probeManageStorage('libraries.restore', { libraryId: 1 }, db), { code: 'ROOT_OFFLINE' })
  assert.equal(probe({ rootId: 1, state: 'disabled' }), undefined)
  await probe({ rootId: 2, state: 'active' })
  assert.equal(await probeManageStorage('libraries.fillCover', { libraryId: 1, resourceId: 11 }, db), false)
  assert.equal(probeManageStorage('libraries.fillCover', { libraryId: 1, resourceId: 12 }, db), undefined)
})
