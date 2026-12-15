import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { remoteSubtitleContent, subtitleEncoding } from './subtitleEncoding'
import { createSubtitlePlaybackFiles, maxLocalSubtitleBytes } from './subtitlePlaybackFiles'

const prefix = '1\r\n00:00:01,000 --> 00:00:03,500\r\n'
const suffix = '\r\n\r\n'
const srt = (hex: string) => Buffer.concat([Buffer.from(prefix), Buffer.from(hex, 'hex'), Buffer.from(suffix)])

test('legacy CJK subtitles are recognized independently even with short or ambiguous lines', () => {
  for (const [encoding, hex, expected] of [
    ['gb18030', 'c4e3', '你'],
    ['gb18030', 'd6d0cec4b2e2cad4', '中文测试'],
    ['gb18030', 'b2e2cad495328236', '测试𠀀'],
    ['gb18030', 'c4e3bac3a3accac0bde7a3a1bdf1ccecced2c3c7d2bbc6f0c8a5bfb4baa3a1a3', '你好，世界！今天我们一起去看海。'],
    ['big5', 'c163c5e9b4fab8d5', '繁體測試'],
    ['big5', 'a741a66ea141a540acc9a149a4b5a4d1a7daadcca440b05fa568acddaefca143', '你好，世界！今天我們一起去看海。'],
    ['shift_jis', '93fa967b8cea82cc8e9a968b82c582b78142', '日本語の字幕です。']
  ]) {
    const content = srt(hex)
    assert.equal(subtitleEncoding(content, 'film.srt'), encoding)
    assert.equal(remoteSubtitleContent(content, 'film.srt'), prefix + expected + suffix)
  }
})

test('Unicode, plain ASCII and isolated Western accents pass through without a forced Chinese codepage', () => {
  for (const content of [
    Buffer.from('中文测试'), Buffer.from('\ufeff你好'), Buffer.from('\ufeff你好', 'utf16le'),
    Buffer.from('\ufeff你好', 'utf16le').swap16(), Buffer.from('hello'), Buffer.alloc(0),
    Buffer.from('für dich', 'latin1'), Buffer.from('élan', 'latin1'), Buffer.from([0, 1, 0xff]),
    Buffer.from('Ça va ?', 'latin1'), Buffer.from('¿Cómo estás?', 'latin1'), Buffer.from('¡Hola! ¿Cómo estás?', 'latin1')
  ]) {
    assert.equal(remoteSubtitleContent(content, 'movie.srt'), content)
  }
  assert.equal(remoteSubtitleContent('已解码', 'movie.zh.srt'), '已解码')
  assert.equal(subtitleEncoding(Buffer.from('中文测试').subarray(0, 11), 'movie.cht.ass', true), undefined)
})

test('local conversion preserves ASS markup and split multibyte characters, and cleans up private copies', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-encoding-test-'))
  const files = createSubtitlePlaybackFiles()
  t.after(async () => { await files.close(); await fs.rm(root, { recursive: true, force: true }) })
  const source = path.join(root, 'movie.ja.ass')
  const header = '[Script Info]\r\n[Events]\r\nDialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,{\\b1}'
  const text = Buffer.from('93fa967b8cea82cc8e9a968b82c582b78142', 'hex')
  const gap = ' '.repeat(65535 - header.length - text.length)
  const bytes = Buffer.concat([Buffer.from(header), text, Buffer.from(gap), text, Buffer.from('{\\b0}\r\n')])
  await fs.writeFile(source, bytes)
  const [copy, same] = await Promise.all([files.prepare(source), files.prepare(source)])
  assert.notEqual(copy, source)
  assert.equal(same, copy)
  assert.equal(path.basename(copy), path.basename(source))
  assert.equal(files.original(copy), source)
  assert.equal(await fs.readFile(copy, 'utf8'), header + '日本語の字幕です。' + gap + '日本語の字幕です。{\\b0}\r\n')
  assert.deepEqual(await fs.readFile(source), bytes)
  await files.forget(source)
  await assert.rejects(fs.stat(copy), { code: 'ENOENT' })
  const padding = ' '.repeat(65535)
  await fs.writeFile(source, Buffer.concat([Buffer.from(padding), text]))
  const delayed = await files.prepare(source)
  assert.equal(await fs.readFile(delayed, 'utf8'), padding + '日本語の字幕です。')
  await files.forget(source)
  await fs.writeFile(source, padding + '中文测试')
  assert.equal(await files.prepare(source), source)
  await fs.writeFile(source, Buffer.concat([bytes, Buffer.from([0x81])]))
  assert.equal(await files.prepare(source), source, 'a truncated final character must not produce a partial copy')
  await fs.writeFile(source, '\ufeff字幕', 'utf16le')
  assert.equal(await files.prepare(source), source)
  await fs.truncate(source, maxLocalSubtitleBytes + 1)
  await assert.rejects(files.prepare(source), /32 MiB/)
})
