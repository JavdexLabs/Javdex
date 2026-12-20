import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { type HeaderData } from 'tar'
import { extractPosixRuntime, safeRuntimePath } from './runtimeArchive'
import { runtimeTar } from './runtimeArchiveFixtures'
async function extract(entries: Array<HeaderData & { contents?: string }>, check: (directory: string, run: () => Promise<void>) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-runtime-tar-'))
  try {
    const archive = path.join(root, 'fixture.tar.gz'), directory = path.join(root, 'expanded')
    await fs.writeFile(archive, runtimeTar(entries)); await fs.mkdir(directory)
    await check(directory, () => extractPosixRuntime(archive, directory, 'release', new AbortController().signal))
  } finally { await fs.rm(root, { recursive: true, force: true }) }
}
test('POSIX extraction preserves the loader layout and materializes library aliases without filesystem links', async () => {
  await extract([
    { path: 'release/bin/ffmpeg', contents: 'executable' }, { path: 'release/bin/ffprobe', contents: 'probe' },
    { path: 'release/lib/libaudio.so.1.2', contents: 'library' },
    { path: 'release/lib/libaudio.so.1', type: 'SymbolicLink', linkpath: 'libaudio.so.1.2' },
    { path: 'release/lib/libaudio.so', type: 'SymbolicLink', linkpath: 'libaudio.so.1' },
    { path: 'release/lib/libhard.so', type: 'Link', linkpath: 'release/lib/libaudio.so.1.2' },
    { path: 'release/LICENSE', contents: 'license' }, { path: 'release/bin/unused', contents: 'ignored' }
  ], async (directory, run) => {
    await run()
    if (process.platform !== 'win32') assert.ok((await fs.stat(path.join(directory, 'bin/ffmpeg'))).mode & 0o111)
    for (const name of ['libaudio.so', 'libaudio.so.1', 'libhard.so']) {
      assert.equal((await fs.lstat(path.join(directory, 'lib', name))).isSymbolicLink(), false)
      assert.equal(await fs.readFile(path.join(directory, 'lib', name), 'utf8'), 'library')
    }
    assert.equal(await fs.readFile(path.join(directory, 'LICENSE'), 'utf8'), 'license')
    assert.equal(await fs.access(path.join(directory, 'bin/unused')).then(() => true, () => false), false)
  })
})
for (const [name, entries] of [
  ['parent traversal', [{ path: 'release/../llama-server', contents: 'bad' }]],
  ['absolute path', [{ path: '/release/llama-server', contents: 'bad' }]],
  ['foreign prefix', [{ path: 'other/llama-server', contents: 'bad' }]],
  ['duplicate path', [{ path: 'release/llama-server', contents: 'one' }, { path: 'release/llama-server', contents: 'two' }]],
  ['escaping link', [{ path: 'release/libx.so', type: 'SymbolicLink', linkpath: '../outside.so' }]],
  ['missing link target', [{ path: 'release/libx.so', type: 'SymbolicLink', linkpath: 'missing.so' }]],
  ['link cycle', [{ path: 'release/libx.so', type: 'SymbolicLink', linkpath: 'liby.so' }, { path: 'release/liby.so', type: 'SymbolicLink', linkpath: 'libx.so' }]],
  ['size bomb', [{ path: 'release/libx.so', size: 1024 ** 3 + 1 }]]
] as Array<[string, Array<HeaderData & { contents?: string }>]> ) {
  test(`POSIX extraction rejects ${name}`, async () => { await extract(entries, async (_directory, run) => { await assert.rejects(run()) }) })
}
test('POSIX extraction drains skipped bodies and finishes large writes before returning', async () => {
  const contents = randomBytes(256 * 1024).toString('base64')
  await extract([
    { path: 'release/ignored', contents },
    { path: 'release/bin/ffprobe', contents },
    { path: 'release/NOTICE', contents: 'done' }
  ], async (directory, run) => {
    await run()
    assert.equal(await fs.readFile(path.join(directory, 'bin/ffprobe'), 'utf8'), contents)
    assert.equal(await fs.readFile(path.join(directory, 'NOTICE'), 'utf8'), 'done')
  })
})
test('POSIX extraction never overwrites a pre-existing file', async () => {
  await extract([{ path: 'release/LICENSE', contents: 'replacement' }], async (directory, run) => {
    const file = path.join(directory, 'LICENSE')
    await fs.writeFile(file, 'original')
    await assert.rejects(run(), { code: 'EEXIST' })
    assert.equal(await fs.readFile(file, 'utf8'), 'original')
  })
})
test('POSIX extraction accepts xz downloads and propagates decompressor failure', async t => {
  const tar = gunzipSync(runtimeTar([{ path: 'release/ffmpeg', contents: 'ffmpeg' }]))
  const compressed = spawnSync('xz', ['-c'], { input: tar })
  if ((compressed.error as NodeJS.ErrnoException)?.code === 'ENOENT') return t.skip('xz unavailable')
  assert.equal(compressed.status, 0)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-runtime-xz-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'download.tar.xz.part')
  await fs.writeFile(file, compressed.stdout)
  const run = () => extractPosixRuntime(file, root, 'release', new AbortController().signal)
  await run()
  assert.equal(await fs.readFile(path.join(root, 'ffmpeg'), 'utf8'), 'ffmpeg')
  await fs.writeFile(file, 'invalid xz stream')
  await assert.rejects(run())
})
test('runtime inventory paths reject non-portable paths', () => {
  for (const name of ['', '.', '..', '../bin', '/bin', 'a//b', 'a/../b', 'a\\b', 'C:bin', 'a\0b']) assert.equal(safeRuntimePath(name), false)
  assert.equal(safeRuntimePath('lib/libaudio.so.1'), true)
})

test('POSIX extraction validates caller limits before opening an archive', async () => {
  for (const limit of [0, -1, 0.5, NaN, Infinity, 3 * 1024 ** 3 + 1]) {
    await assert.rejects(extractPosixRuntime('missing', 'missing', 'release', new AbortController().signal, limit), /上限无效/)
  }
})
test('POSIX extraction enforces an explicit smaller limit including ignored entries', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-runtime-limit-'))
  try {
    const archive = path.join(root, 'fixture.tar.gz')
    await fs.writeFile(archive, runtimeTar([{ path: 'release/ignored', contents: '12345' }]))
    await assert.rejects(extractPosixRuntime(archive, root, 'release', new AbortController().signal, 4), /安全限制/)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
