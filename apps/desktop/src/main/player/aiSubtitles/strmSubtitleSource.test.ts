import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { test, type TestContext } from 'node:test'
import { StrmSubtitleSource, streamError, SubtitleRangeError, SubtitleStreamError } from './strmSubtitleSource'
import { withStrmSubtitleInput } from './strmSubtitleInput'
import { readAudio } from './subtitleProbe'
import { LocalModelProcessFailure } from '../../services/localModels/processRunner'

async function fixture(t: TestContext, handler: RequestListener) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const source = new StrmSubtitleSource(`http://127.0.0.1:${address.port}/entry?secret=private`)
  t.after(() => { source.close(); server.close(); server.closeAllConnections() })
  return source
}

const signal = new AbortController().signal

test('the same UA reaches the gateway and CDN, reusing the redirect and refreshing a denied target once', async t => {
  const seen: string[] = []
  const agents = new Set<string | undefined>()
  let generation = 0
  const source = await fixture(t, (req, res) => {
    agents.add(req.headers['user-agent'])
    if (req.url?.startsWith('/entry')) {
      res.writeHead(302, { location: '/target' + ++generation }).end()
      return
    }
    seen.push(req.url + ' ' + req.headers.range)
    if (req.url === '/target1' && req.headers.range !== 'bytes=1-1') {
      res.writeHead(403).end()
      return
    }
    const [a,b] = req.headers.range!.slice(6).split('-').map(Number)
    res.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes ' + a + '-' + b + '/20' }).end(Buffer.alloc(b - a + 1, a))
  })
  await source.check(signal)
  assert.equal((await source.read(4, 7, signal))[0], 4)
  await source.read(8, 10, signal)
  assert.equal(agents.size, 1)
  assert.ok([...agents][0])
  assert.deepEqual(seen, ['/target1 bytes=1-1', '/target1 bytes=4-7', '/target2 bytes=4-7', '/target2 bytes=8-10'])
  assert.equal(generation, 2)
})

test('overlapping requests reuse filled bytes, serialize misses and bound the upstream transfer size', async t => {
  let active = 0, max = 0
  const ranges: string[] = []
  const source = await fixture(t, (req, res) => {
    ranges.push(req.headers.range!)
    max = Math.max(max, ++active)
    const [a,b] = req.headers.range!.slice(6).split('-').map(Number)
    setTimeout(() => {
      active--
      res.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes ' + a + '-' + b + '/5000000' }).end(Buffer.alloc(b - a + 1))
    }, 5)
  })
  await Promise.all([source.check(signal), source.check(signal)])
  await Promise.all([source.read(20, 60, signal), source.read(25, 40, signal), source.read(10, 45, signal)])
  assert.equal(max, 1)
  assert.deepEqual(ranges, ['bytes=1-1', 'bytes=20-60', 'bytes=10-19'])
  assert.equal((await source.read(61, 4999999, signal)).length, 2 * 1024 * 1024)
  await withStrmSubtitleInput(source, signal, async input => {
    const response = await fetch(input, { headers: { Range: 'bytes=12-70' } })
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-range'), 'bytes 12-70/5000000')
    assert.equal((await response.arrayBuffer()).byteLength, 59)
    assert.equal((await fetch(input, { method: 'HEAD' })).headers.get('content-length'), '5000000')
    assert.equal((await fetch(input, { headers: { Range: 'bytes=5000000-' } })).status, 416)
  })
  assert.equal(ranges.length, 4)
})

test('a redirected stream cannot refresh forever or expose target credentials', async t => {
  let requests = 0
  const source = await fixture(t, (req, res) => {
    requests++
    if (req.url?.startsWith('/entry')) res.writeHead(302, { location: '/denied?secret=signed' }).end()
    else res.writeHead(401).end()
  })
  await assert.rejects(source.check(signal), (e: Error) => /401/.test(e.message) && !/secret|signed|private/.test(e.message))
  assert.equal(requests, 4)
})

for (const status of [200, 403, 416]) test('reports the cause of failed range checks for HTTP ' + status, async t => {
  const source = await fixture(t, (_, res) => res.writeHead(status).end())
  await assert.rejects(source.check(signal), status === 403 ? /访问被拒绝/ : /不可定位/)
})

test('rejects a source change and truncated or mismatched ranges without caching them', async t => {
  let count = 0
  const source = await fixture(t, (_, res) => {
    const range = ['1-1/10', '1-2/10', '2-3/10', '2-3/10', '4-5/11'][count++]
    res.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes ' + range }).end(count === 4 ? 'ok' : 'x')
  })
  await source.check(signal)
  await assert.rejects(source.read(2, 3, signal), /不可定位/)
  await assert.rejects(source.read(2, 3, signal), /不完整/)
  assert.equal((await source.read(2, 3, signal)).toString(), 'ok')
  await assert.rejects(source.read(4, 5, signal), /变化/)
  await assert.rejects(source.read(2, 3, signal), /变化/)
})

test('cancellation closes the upstream transfer and timeouts remain distinct from access errors', async t => {
  const controller = new AbortController()
  const source = await fixture(t, (_, res) => {
    res.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes 1-1/10' }).flushHeaders()
    controller.abort()
  })
  await assert.rejects(source.check(controller.signal), { name: 'AbortError' })
  assert.match(streamError(new Error('本地模型任务超时'), signal).message, /超时/)
  assert.match(streamError({ code: 'CERT_HAS_EXPIRED' }, signal).message, /证书/)
})

test('cancelling a queued seek returns without waiting for the current transfer', async t => {
  let opened!: () => void
  const began = new Promise<void>(resolve => { opened = resolve })
  const source = await fixture(t, () => opened())
  const controller = new AbortController()
  const first = source.check(controller.signal)
  await began
  const waiting = new AbortController()
  const pending = source.check(waiting.signal)
  waiting.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  controller.abort()
  await assert.rejects(first, { name: 'AbortError' })
})

test('a failed upstream range rejects even when the decoder accepts a partial file', async t => {
  const source = await fixture(t, (req, res) => {
    if (req.headers.range === 'bytes=1-1') res.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes 1-1/10' }).end('a')
    else res.writeHead(403).end()
  })
  await assert.rejects(withStrmSubtitleInput(source, signal, async input => {
    const response = await fetch(input, { headers: { range: 'bytes=3-5' } })
    assert.equal(response.status, 502)
    return 'partial'
  }), /403/)
})

test('catalog grant errors keep HTTP status and retry scope without disclosing the URL', async () => {
  const locator = 'https://server.invalid/grant?key=secret'
  for (const status of [401, 403, 408, 416, 429, 503]) {
    await assert.rejects(readAudio(async (_executable, _args, options) => {
      options?.diagnostic?.(`[http @ xxx] HTTP error ${status} for ${locator}`)
      if (status !== 429) throw new LocalModelProcessFailure('ffmpeg', 1)
      return 'truncated'
    }, 'ffmpeg', locator, input => [input], new AbortController().signal, 1000), error => {
      assert.ok(error instanceof SubtitleStreamError)
      assert.equal(error instanceof SubtitleRangeError, status === 408 || status === 416 || status === 503)
      assert.match(error.message, new RegExp(String(status)))
      assert.doesNotMatch(error.message, /server\.invalid|secret/)
      return true
    })
  }
})

test('separate transient ranges from decoder exits and permanent authorization failures', async t => {
  let status = 503
  const source = await fixture(t, (req, res) => {
    if (req.headers.range === 'bytes=1-1') res.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes 1-1/10' }).end('a')
    else res.writeHead(status).end()
  })
  const decoderFailure = new LocalModelProcessFailure('ffmpeg', 1)
  const read = (request: boolean) => readAudio(async (_exe, args) => {
    if (request) {
      const response = await fetch(args.at(-1)!, { headers: { range: 'bytes=3-5' } })
      assert.equal(response.status, 502)
    }
    throw decoderFailure
  }, '/ffmpeg', 'unused', input => [input], signal, 45000, source)
  await assert.rejects(read(true), SubtitleRangeError)
  status = 408
  await assert.rejects(read(true), (error: Error) => /408/.test(error.message) && error instanceof SubtitleRangeError)
  await assert.rejects(read(false), error => error === decoderFailure)
  assert.ok(streamError({ code: 'ECONNRESET' }, signal) instanceof SubtitleRangeError)
  status = 403
  await assert.rejects(read(true), (error: Error) => /403/.test(error.message) && !(error instanceof SubtitleRangeError))
})

test('the byte budget evicts old data while retaining the stream header and tail', async t => {
  const size = 20 * 1024 * 1024
  const block = 2 * 1024 * 1024
  let requests = 0
  const source = await fixture(t, (req, res) => {
    requests++
    const [a, b] = req.headers.range!.slice(6).split('-').map(Number)
    res.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes ' + a + '-' + b + '/' + size }).end(Buffer.alloc(b - a + 1))
  })
  await source.check(signal)
  await source.read(0, block - 1, signal)
  await source.read(size - block, size - 1, signal)
  for (let i = 1; i < 9; i++) await source.read(block * i, block * (i + 1) - 1, signal)
  assert.equal(requests, 11)
  await source.read(0, 1, signal)
  await source.read(size - 2, size - 1, signal)
  assert.equal(requests, 11)
  await source.read(block, block + 1, signal)
  assert.equal(requests, 12)
})

for (const mode of ['changed', 'unchanged', 'lost-tag', 'weak', 'new-tag'] as const) {
  test('signed target refresh checks media before serving another block: ' + mode, async t => {
    let version = 1
    const source = await fixture(t, (req, res) => {
      if (req.url?.startsWith('/entry')) { res.writeHead(302, { location: '/signed' + version }).end(); return }
      if (req.url !== '/signed' + version) { res.writeHead(403).end(); return }
      const [a, b] = req.headers.range!.slice(6).split('-').map(Number)
      if (mode === 'new-tag') res.setHeader('etag', '"v' + version + '"')
      if (mode === 'lost-tag' && version === 1) res.setHeader('etag', '"old"')
      if (mode === 'weak') res.setHeader('etag', 'W/"not-unique"')
      const data = Buffer.alloc(b - a + 1, 'a')
      if (version === 2 && mode !== 'unchanged' && a <= 10000 && b >= 10000) data[10000 - a] = 98
      res.writeHead(206, { 'content-range': 'bytes ' + a + '-' + b + '/20000' }).end(data)
    })
    await source.check(signal)
    const rev = source.revision
    assert.match(rev, /^[0-9a-f]{64}$/)
    await source.read(0, 3, signal)
    version = 2
    if (mode === 'unchanged') {
      assert.equal((await source.read(4, 7, signal)).toString(), 'aaaa')
      assert.equal(source.revision, rev)
    } else {
      await assert.rejects(source.read(4, 7, signal), /变化/)
      await assert.rejects(source.read(0, 3, signal), /变化/)
    }
  })
}

test('the same URL without strong validators is sampled before publishing decoded data', async t => {
  let value = 'a'
  const source = await fixture(t, (req, res) => {
    const [a,b] = req.headers.range!.slice(6).split('-').map(Number)
    res.writeHead(206, { 'content-range': 'bytes ' + a + '-' + b + '/20' }).end(Buffer.alloc(b - a + 1, value))
  })
  await source.check(signal)
  await source.verify(signal)
  value = 'b'
  await assert.rejects(source.verify(signal), /变化/)
})

test('stop a tiny-range request storm and honor cooldown before making another upstream request', async t => {
  let calls = 0
  const source = await fixture(t, (req, res) => {
    calls++
    const [a,b] = req.headers.range!.slice(6).split('-').map(Number)
    const end = Math.min(a + 1023, b)
    res.writeHead(206, { etag: '"test"', 'content-range': 'bytes ' + a + '-' + end + '/262144' }).end(Buffer.alloc(end - a + 1))
  })
  await source.check(signal)
  for (const at of [0, 1024]) assert.equal((await source.read(at, 262143, signal)).length, 1024)
  await assert.rejects(source.read(2048, 262143, signal), /过小/)
  await assert.rejects(source.read(2048, 262143, signal), /暂停/)
  assert.equal(calls, 4)
})

for (const code of [403, 429, 503]) test('denials pause other reads on the gateway: ' + code, async t => {
  let requests = 0
  const source = await fixture(t, (_, res) => {
    requests++
    if (code !== 403) res.setHeader('retry-after', '30')
    res.writeHead(code).end()
  })
  await assert.rejects(source.check(signal), new RegExp('HTTP ' + code))
  await assert.rejects(source.check(signal), /暂停/)
  assert.equal(requests, 1)
})
