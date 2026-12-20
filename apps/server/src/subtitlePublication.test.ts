import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { discoverSubtitleFiles, inspectSubtitleOutputs, subtitlePendingPath } from '@library/sidecarSubtitles'
import { readJellyfinSubtitles } from '@http/jellyfin/subtitles'
import { createNetworkSubtitle, readPublishedSubtitle, replaceNetworkSubtitle } from './subtitlePublication'

const complete = Buffer.from('[Script Info]\nTitle: fixture\n')
const validate = async () => {}
const uncertain = { code: 'RECOVERY_REQUIRED' }

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-sidecar-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const video = path.join(dir, 'clip.mp4'), file = path.join(dir, 'clip.ja.ai.ass')
  await fs.writeFile(video, 'media')
  const guard = subtitlePendingPath(file)
  const create = (data = complete, check = validate) => createNetworkSubtitle(file, data, 'original-binding', check)
  const hidden = async () => {
    assert.deepEqual(await discoverSubtitleFiles(video), [])
    assert.deepEqual(await inspectSubtitleOutputs(video), {})
    assert.deepEqual(await readJellyfinSubtitles(video, new AbortController().signal), [])
    await assert.rejects(readPublishedSubtitle(file, true), uncertain)
  }
  return { dir, video, file, guard, create, hidden }
}

test('network publication needs no links or attribute copying and a lost acknowledgement can be reconciled', async t => {
  const { dir, file, guard, create, hidden } = await fixture(t)
  t.mock.method(fs, 'link', () => assert.fail('link'))
  t.mock.method(fs, 'copyFile', () => assert.fail('copyFile'))
  const unlink = fs.unlink
  const fault = t.mock.method(fs, 'unlink', async (name: string) => {
    if (name !== guard) return unlink(name)
    await hidden()
    throw Object.assign(new Error('connection lost'), { code: 'EIO' })
  })
  await assert.rejects(create(), uncertain)
  fault.mock.restore()
  await hidden()
  const first = await fs.stat(file, { bigint: true })
  await assert.rejects(create(Buffer.from('different')), uncertain)
  await assert.rejects(createNetworkSubtitle(file, complete, 'other-binding', validate), uncertain)
  await hidden()
  await create()
  assert.equal((await fs.stat(file, { bigint: true })).mtimeNs, first.mtimeNs)
  assert.deepEqual((await readPublishedSubtitle(file, true))?.data, complete)
  assert.deepEqual((await fs.readdir(dir)).sort(), ['clip.ja.ai.ass', 'clip.mp4'])
})

test('a partial final file stays invisible and is never truncated or deleted by retry', async t => {
  const { file, create, hidden } = await fixture(t)
  const open = fs.open
  const fault = t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args)
    if (args[0] === file && args[1] === 'wx') {
      t.mock.method(handle, 'writeFile', async () => {
        await handle.write(complete.subarray(0, 5))
        await hidden()
        throw Object.assign(new Error('out of space'), { code: 'ENOSPC' })
      })
    }
    return handle
  })
  await assert.rejects(create(), uncertain)
  fault.mock.restore()
  await assert.rejects(create(), uncertain)
  await hidden()
  assert.deepEqual(await fs.readFile(file), complete.subarray(0, 5))
  await fs.rename(file, file + '.partial')
  await create()
  assert.deepEqual(await fs.readFile(file), complete)
})

test('late competing entries and symlinks survive exclusive creation and the guard is retired', async t => {
  const { file, guard, create } = await fixture(t)
  const other = file + '.other'
  await fs.writeFile(other, 'other')
  for (const symlink of process.platform === 'win32' ? [false] : [false, true]) {
    let checks = 0
    await assert.rejects(create(complete, async () => {
      if (++checks !== 2) return
      if (symlink) await fs.symlink(other, file)
      else await fs.writeFile(file, 'competitor')
    }), { code: 'EEXIST' })
    assert.equal((await fs.lstat(file)).isSymbolicLink(), symlink)
    assert.equal(await fs.readFile(file, 'utf8'), symlink ? 'other' : 'competitor')
    await assert.rejects(fs.stat(guard), { code: 'ENOENT' })
    await fs.unlink(file)
  }
})

test('a changed guard, target, or mount stops publication without unlinking a foreign file', async t => {
  const { file, guard, create } = await fixture(t)
  let checks = 0
  await assert.rejects(create(complete, async () => {
    if (++checks === 2) throw new Error('mount changed')
  }), uncertain)
  await assert.rejects(fs.stat(file), { code: 'ENOENT' })
  checks = 0
  const foreign = Buffer.alloc((await fs.stat(guard)).size, 65)
  await assert.rejects(create(complete, async () => {
    if (++checks === 3) {
      await fs.writeFile(guard, foreign)
      await fs.writeFile(file, Buffer.alloc(complete.length, 66))
    }
  }), uncertain)
  assert.deepEqual(await fs.readFile(guard), foreign)
  assert.deepEqual(await fs.readFile(file), Buffer.alloc(complete.length, 66))
})

test('replacement checks the original bytes after staging and rejects a missing target', async t => {
  const { dir, file, create } = await fixture(t)
  await create()
  const revision = (await readPublishedSubtitle(file, true))!.revision
  const other = Buffer.alloc(complete.length, 67)
  let calls = 0
  await assert.rejects(replaceNetworkSubtitle(file, file, Buffer.from('new'), revision, async () => {
    if (++calls === 2) await fs.writeFile(file, other)
  }), { code: 'VERSION_CONFLICT' })
  assert.deepEqual(await fs.readFile(file), other)
  await fs.unlink(file)
  await assert.rejects(replaceNetworkSubtitle(file, file, complete, revision, validate), { code: 'VERSION_CONFLICT' })
  assert.deepEqual(await fs.readdir(dir), ['clip.mp4'])
})
