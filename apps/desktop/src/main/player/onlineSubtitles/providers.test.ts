import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MANAGE_SUBTITLE_MAX_BYTES } from '@shared/protocol/subtitles'
import type { NetworkProxyRoute } from '@shared/networkProxy'
import { createSubtitleProviders, parseCat, parseCatLanguages, parseThunder } from './providers'
import { validateSubtitle } from './content'

const file = 'https://subtitle.v.geilijiasu.com/path/test.srt'
const thunder = JSON.stringify({ code: 0, data: [
  { name: 'ABC-123-CD2.srt', url: file, languages: ['英文', '简体中文'], duration: 99000 },
  { name: 'same', url: file }, { name: 'offsite', url: 'https://example.org/file.srt' },
  { name: 'archive', url: file + '.zip' }, { name: 'wrong scheme', url: file.replace('https:', 'http:') },
  { name: 'borrowed origin', url: 'blob:' + file }
] })
const cat = '<table class="sub-table"><tr><td><a href="subs/1/ABC.html">ABC</a></td></tr></table>'
const direct = { route: () => ({ mode: 'direct' } as const), systemProxies: async () => [] }

test('provider searches send only the typed keyword and restrict downloads to supported origins', async () => {
  const calls: URL[] = []
  const transport = createSubtitleProviders({ ...direct, async fetch(url, init) {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.body, undefined)
    calls.push(url)
    return new Response(url.pathname.endsWith('.php') ? cat : thunder)
  } }, async value => new URL(value))
  const signal = new AbortController().signal
  const keyword = '测试 + A&B?'
  const hits = await transport.search('xunlei', keyword, signal)
  assert.equal(hits.length, 1)
  assert.deepEqual(hits[0].file?.languages, ['en', 'zh-CN'])
  assert.equal(hits[0].file?.label, '英语 / 简体中文')
  assert.equal(hits[0].file?.suffix, 'zh-CN')
  assert.equal(hits[0].duration, 99)
  const groups = await transport.search('subtitlecat', keyword, signal)
  assert.deepEqual(calls.map(url => [...url.searchParams]), [[['name', keyword]], [['search', keyword]]])
  assert.equal(groups[0].detail, 'https://www.subtitlecat.com/subs/1/ABC.html')
  assert.equal(groups[0].file, undefined)
  await assert.rejects(transport.download('subtitlecat', hits[0].file!, signal))
  await assert.rejects(transport.languages('https://www.subtitlecat.com.evil.invalid/subs/1/a.html', signal))
  assert.equal(calls.length, 2)
})

test('Subtitle Cat only exposes existing language files and distinguishes no matches from broken responses', () => {
  const files = parseCatLanguages([
    '<a id="download_en" href="/subs/1/A-en.srt">Download</a>',
    '<a id="download_zh-TW" href="/subs/1/A-zh-TW.srt">Download</a>',
    '<a id="download_zh-CN" href="/subs/1/A-zh-CN.ass">Download</a>',
    '<a id="download_ko" href="//other.invalid/subs/1/foo.srt">Download</a>',
    '<button onclick="translate_from_server_folder()">Translate</button>'
  ].join(''))
  assert.deepEqual(files.map(f => [f.languages[0], f.format]), [['zh-CN', 'ass'], ['zh-TW', 'srt'], ['en', 'srt']])
  assert.deepEqual(parseCatLanguages('<button onclick="translate_from_server_folder()">Translate</button>'), [])
  assert.deepEqual(parseCat('<div class="nores"></div>'), [])
  assert.deepEqual(parseThunder('{"code":0,"data":[]}'), [])
  for (const parse of [parseCat, parseThunder, parseCatLanguages]) assert.throws(() => parse('<html>denied</html>'), /来源/)
})

test('rejects oversized streamed files even without a declared length, and respects cancellation', async () => {
  const offer = parseThunder(thunder)[0].file!
  const controller = new AbortController()
  let calls = 0
  const providers = createSubtitleProviders({ ...direct, async fetch() {
    calls++
    return new Response(new ReadableStream({ start(c) {
      c.enqueue(new Uint8Array(MANAGE_SUBTITLE_MAX_BYTES))
      c.enqueue(new Uint8Array(1))
      c.close()
    } }))
  } }, async value => new URL(value))
  await assert.rejects(providers.download('xunlei', offer, controller.signal), /4 MiB/)
  controller.abort()
  await assert.rejects(providers.download('xunlei', offer, controller.signal), { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('validates actual SRT and styled ASS cues without changing original bytes or legacy encodings', () => {
  const header = Buffer.from('1\r\n00:00:01,000 --> 00:00:03,500\r\n')
  for (const [language, content] of [['zh-CN', 'd6d0cec4b2e2cad4'], ['zh-TW', 'c163c5e9b4fab8d5'], ['ja', '93fa967b8cea82cc8e9a968b82c582b78142']]) {
    const bytes = Buffer.concat([header, Buffer.from(content, 'hex')])
    validateSubtitle(bytes, 'srt', 'movie.' + language + '.srt')
    assert.equal(bytes.subarray(header.length).toString('hex'), content)
  }
  const ass = Buffer.from('[Script Info]\r\n[Events]\r\nDialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,{\\i1}hello')
  validateSubtitle(ass, 'ass', 'movie.en.ass')
  const large = Buffer.alloc(MANAGE_SUBTITLE_MAX_BYTES, 32)
  header.copy(large)
  large.write('valid', header.length)
  validateSubtitle(large, 'srt', 'movie.srt')
  for (const bytes of [Buffer.concat([large, Buffer.alloc(1)]), header, ass, Buffer.alloc(0), Buffer.from('PK\x03\x04'),
    Buffer.from('<html>error</html>'), Buffer.concat([header, Buffer.from('hello\0')]), Buffer.from('00:00:05,000 --> 00:00:02,000\ntext')]) {
    assert.throws(() => validateSubtitle(bytes, 'srt', 'movie.srt'))
  }
})

test('proxy-only requests use proxy DNS, while direct fallback still verifies the public address', async () => {
  let route: NetworkProxyRoute = { mode: 'manual', url: 'http://proxy.invalid:8181' }
  const proxy = ['http://proxy.invalid:8181']
  const requests: NetworkProxyRoute[] = []
  const providers = createSubtitleProviders({
    route: () => route,
    systemProxies: async () => proxy,
    async fetch(url, _init, selected) {
      requests.push(selected)
      return new Response(url.pathname.endsWith('.srt') ? 'subtitle' : thunder)
    }
  }, async () => { throw new Error('local DNS unavailable') })
  const signal = new AbortController().signal
  const [hit] = await providers.search('xunlei', 'test', signal)
  await providers.download('xunlei', hit.file!, signal)
  assert.deepEqual(requests, [route, route])
  route = { mode: 'system' }
  await providers.search('xunlei', 'test', signal)
  proxy.push('')
  await assert.rejects(providers.search('xunlei', 'test', signal), /连接失败/)
  route = { mode: 'direct' }
  await assert.rejects(providers.search('xunlei', 'test', signal), /连接失败/)
  assert.equal(requests.length, 3)
})

test('closing a search aborts a stalled DNS lookup before any HTTP request', async () => {
  const controller = new AbortController()
  let requests = 0
  const providers = createSubtitleProviders({ ...direct, async fetch() {
    requests++
    return new Response(thunder)
  } }, async () => new Promise<URL>(() => {}))
  const search = providers.search('xunlei', 'test', controller.signal)
  controller.abort()
  await assert.rejects(search, { name: 'AbortError' })
  assert.equal(requests, 0)
})
