import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import type { ChildProcess, spawn, SpawnOptions } from 'node:child_process'
import { LOCAL_TRANSLATION_MODEL_IDS, type LocalTranslationModelId } from '@shared/desktop/localModels'
import { createOfflineSubtitleInference } from './offlineInference'
import { SubtitleTranslationUnavailable } from './subtitleGaps'
import { subtitleWav } from './subtitleAudioWindow'
import { createAiRuntimeInstaller } from '../../services/localModels/runtimeInstaller'
import { localTranslationSettings } from '../../services/localModels/localTranslation'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { appendLocalModelDiagnostic, LocalModelProcessFailure } from '../../services/localModels/processRunner'

async function extractFixture(args: string[]) {
  assert.ok(args.includes('-stats_enc_pre'))
  const samples = Math.round(Number(args[args.indexOf('-t') + 1]) * 16000)
  await fs.writeFile(args.at(-1)!, subtitleWav(Buffer.alloc(samples * 2)))
  return '0 1/16000 ' + samples + ' 0'
}

function fixture(model: LocalTranslationModelId, result: unknown = '中文译文', finishReason = 'stop') {
  const logs: Array<{ stage: string; value: unknown }> = []
  const launches: Array<{ executable: string; args: string[]; options: SpawnOptions }> = []
  const requests: Array<{ url: string; body: Record<string, unknown> }> = []
  let kills = 0
  const launch = ((executable: string, args: string[], options: SpawnOptions) => {
    launches.push({ executable, args, options })
    const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null,
      kill() { if (child.exitCode === null) { kills++; child.exitCode = 0; child.emit('exit', 0); child.emit('close', 0) }; return true } })
    return child as unknown as ChildProcess
  }) as typeof spawn
  const request: typeof fetch = async (input, init) => {
    const url = String(input), token = launches.at(-1)!.options.env!.LLAMA_API_KEY
    assert.match(token!, /^[a-f0-9]{64}$/)
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`)
    assert.equal(new URL(url).origin, 'http://127.0.0.1:32101')
    if (url.endsWith('/v1/models')) return Response.json({ data: [] })
    assert.ok(url.endsWith('/v1/chat/completions'))
    requests.push({ url, body: JSON.parse(String(init?.body)) })
    const content = Array.isArray(result) ? result[requests.length - 1] : result
    if (content instanceof Error) throw content
    return Response.json({ choices: [{ message: { content }, finish_reason: finishReason }] })
  }
  const paths = { ...createAiRuntimeInstaller('/fixture').paths(), translationModelId: model }
  const inference = createOfflineSubtitleInference(paths, '/work', { spawn: launch, request, port: async () => 32101,
    log: (stage, value) => logs.push({ stage, value }) })
  return { inference, launches, requests, logs, kills: () => kills }
}

test('recognition retries a failed GPU chunk once on CPU and retains CPU for later chunks', { skip: !['win32', 'linux', 'darwin'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch) || process.platform !== 'darwin' && process.arch !== 'x64' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-asr-gpu-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const model = path.join(root, 'model.bin'); await fs.writeFile(model, 'fixture')
  const launches: Array<{ executable: string; args: string[] }> = []
  const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(), kotoba: model, whisper: '/cpu-asr', ffmpeg: '/extract',
    acceleration: { policy: { mode: 'auto' }, devices: [{ id: 'GPU-fixture', name: 'Fixture', backend: 'cuda', index: 0, memoryMiB: 16000 }], runtimes: { cuda: { whisper: '/gpu-asr' } } }
  }, path.join(root, 'work'), { run: async (executable, args) => {
    if (executable === '/extract') return extractFixture(args)
    launches.push({ executable, args })
    if (!args.includes('--no-gpu')) throw new LocalModelProcessFailure('whisper', 1, true)
    assert.ok(args.includes('--no-gpu'))
    const output = args[args.indexOf('-of') + 1]
    await fs.writeFile(`${output}.json`, JSON.stringify({ transcription: [{ offsets: { from: 4000, to: 5000 }, text: 'こんにちは' }] }))
    return ''
  } })
  try {
    const signal = new AbortController().signal
    assert.equal((await inference.recognize('/sample', 0, 0, 20, signal)).length, 1)
    await inference.recognize('/sample', 0, 20, 40, signal)
    assert.deepEqual(launches.map(value => value.executable), [process.platform === 'darwin' ? '/cpu-asr' : '/gpu-asr', '/cpu-asr', '/cpu-asr'])
    assert.deepEqual(await fs.readdir(path.join(root, 'work')), [])
  } finally { await inference.close() }
})

test('recognition never retries corrupt models or user cancellation on CPU', { skip: process.platform !== 'win32' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-asr-no-retry-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const model = path.join(root, 'model.bin'); await fs.writeFile(model, 'fixture')
  for (const cancel of [false, true]) {
    const launches: string[] = [], controller = new AbortController()
    const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(), kotoba: model, whisper: '/cpu', ffmpeg: '/extract',
      acceleration: { policy: { mode: 'auto' }, devices: [{ id: 'GPU-fixture', name: 'Fixture', backend: 'cuda', index: 0, memoryMiB: 16000 }], runtimes: { cuda: { whisper: '/gpu' } } }
    }, path.join(root, 'work'), { run: async (executable, args) => {
      if (executable === '/extract') return extractFixture(args)
      launches.push(executable)
      if (cancel) controller.abort()
      throw new LocalModelProcessFailure('whisper', 1, cancel)
    } })
    try {
      await assert.rejects(inference.recognize('/sample', 0, 0, 20, controller.signal))
      assert.deepEqual(launches, ['/gpu'])
      assert.deepEqual(await fs.readdir(path.join(root, 'work')), [])
    } finally { await inference.close() }
  }
})

test('STRM subtitle tools use scoped byte ranges without passing the signed URL to FFmpeg', async t => {
  const received: Array<string | undefined> = []
  const server = createServer((request, response) => {
    if (request.url === '/redirect') { response.writeHead(307, { location: '/media?signature=fixture' }).end(); return }
    if (request.url !== '/media?signature=fixture') { response.writeHead(401).end(); return }
    received.push(request.headers.range)
    if (request.headers.range === 'bytes=1-1') {
      response.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes 1-1/6', 'content-length': '1' }).end('a'); return
    }
    response.writeHead(206, { etag: '"fixture"', 'content-range': 'bytes 2-5/6', 'accept-ranges': 'bytes', 'content-length': '4' }).end('wave')
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  t.after(() => { server.close(); server.closeAllConnections() })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-strm-audio-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const locator = `http://127.0.0.1:${address.port}/redirect`
  const handles: string[] = []
  let overflow = false
  const irregular = subtitleWav(Buffer.alloc(40 * 32000))
  const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(), ffprobe: '/probe', ffmpeg: '/extract',
    recognitionModel: 'haas-ja-v1.0',
    recognizeHaas: async wav => {
      if (overflow) {
        assert.deepEqual(await fs.readFile(wav), irregular)
        return [{ start: 8, end: 9, text: 'こんにちは' }]
      }
      assert.equal((await fs.stat(wav)).size, 36 * 32000 + 44)
      return [{ start: 4, end: 5, text: 'こんにちは' }]
    }
  }, path.join(root, 'work'), { strmInput: true, run: async (executable, args, options) => {
    const input = executable === '/probe' ? args.at(-1)! : args[args.indexOf('-i') + 1]
    handles.push(input)
    assert.deepEqual(args.slice(0, 2), ['-protocol_whitelist', 'http,tcp'])
    assert.ok(!args.some(arg => arg.includes('signature') || arg === locator))
    assert.equal((await fetch(input, { headers: { origin: 'https://fixture.invalid' } })).status, 403)
    const response = await fetch(input, { headers: { range: 'bytes=2-5' }, signal: options?.signal })
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-range'), 'bytes 2-5/6')
    const bytes = await response.text()
    if (executable === '/probe') return JSON.stringify({ format: { duration: '90' }, streams: [{ index: 1, codec_type: 'audio' }] })
    assert.equal(args[args.indexOf('-ss') + 1], '57')
    assert.equal(bytes, 'wave')
    if (!overflow) return extractFixture(args)
    await fs.writeFile(args.at(-1)!, irregular)
    return '0 1/16000 64000 0\n0 1/16000 576000 64000\n'
  } })
  try {
    const signal = new AbortController().signal
    const stream = await inference.probe(locator, 1, signal)
    assert.equal(stream.index, 1)
    assert.equal(stream.duration, 90)
    assert.deepEqual(await inference.recognize(locator, 1, 60, 90, signal), [{ start: 61, end: 62, japanese: 'こんにちは' }])
    overflow = true
    assert.deepEqual(await inference.recognize(locator, 1, 60, 90, signal), [{ start: 61, end: 62, japanese: 'こんにちは' }])
    assert.equal(handles.length, 3)
    assert.deepEqual(received, ['bytes=1-1', 'bytes=2-5'])
    for (const handle of handles) await assert.rejects(fetch(handle))
  } finally { await inference.close() }
})

test('Haas and Kotoba map oversized PCM to media time before chunk filtering without discarding speech', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-audio-pts-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const irregular = subtitleWav(Buffer.alloc(37 * 32000, 1))
  for (const haas of [true, false]) {
    const lengths: number[] = []
    const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(), ffmpeg: '/extract',
      recognitionModel: haas ? 'haas-ja-v1.0' : 'kotoba', whisper: '/whisper',
      recognizeHaas: async wav => {
        assert.deepEqual(await fs.readFile(wav), irregular)
        return [{ start: 32, end: 33, text: 'はい' }, { start: 35, end: 36, text: '次' }]
      }
    }, path.join(root, 'work'), { duration: 600, realtime: !haas, run: async (executable, args, options) => {
      if (executable === '/whisper') {
        assert.deepEqual(await fs.readFile(args[args.indexOf('-f') + 1]), irregular)
        await fs.writeFile(`${args[args.indexOf('-of') + 1]}.json`, JSON.stringify({ transcription: [
          { offsets: { from: 32000, to: 33000 }, text: 'はい' }, { offsets: { from: 35000, to: 36000 }, text: '次' }
        ] }))
        return ''
      }
      assert.equal(executable, '/extract')
      assert.equal(options?.timeoutMs, 45000)
      assert.equal(args[args.indexOf('-map') + 1], '0:1')
      assert.ok(!args.includes('-ss'), 'a seek to zero can drop the first packets')
      lengths.push(Number(args[args.indexOf('-t') + 1]))
      assert.ok(args.includes('-stats_enc_pre'))
      assert.ok(args.includes('-fs'))
      assert.equal(args[args.indexOf('-stats_enc_pre_fmt') + 1], '{pts} {tb} {samp} {sn}')
      await fs.writeFile(args.at(-1)!, irregular)
      return '0 1/16000 18 0\r\n-16 1/16000 314 18\r\n298 1/16000 63668 332\r\n0 1/16000 528000 64000\r\n'
    } })
    try {
      const result = await inference.recognize('/movie.avi', 1, 0, 30, new AbortController().signal)
      assert.deepEqual(result, [{ start: 28, end: 29, japanese: 'はい' }])
      assert.deepEqual(lengths, [haas ? 303 : 33])
      assert.deepEqual(await fs.readdir(path.join(root, 'work')), [])
    } finally { await inference.close() }
  }
})

test('small clock drift on either side of a seek preserves exactly one cue across the chunk boundary', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-pts-boundary-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  let extractions = 0
  const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(),
    recognitionModel: 'haas-ja-v1.0', recognizeHaas: async () => {
      const start = extractions === 1 ? 30.625 : 2.5
      return [{ start, end: start + 0.3, text: 'はい' }]
    }
  }, root, { realtime: true, run: async (_executable, args) => {
    const samples = ++extractions === 1 ? 490000 : 40000
    const pts = extractions === 1 ? 470400 : 38400
    await fs.writeFile(args.at(-1)!, subtitleWav(Buffer.alloc((samples + 16000) * 2)))
    return '0 1/16000 ' + samples + ' 0\n' + pts + ' 1/16000 16000 ' + samples
  } })
  try {
    const signal = new AbortController().signal
    const first = await inference.recognize('/movie', 1, 0, 30, signal)
    const next = await inference.recognize('/movie', 1, 30, 60, signal)
    assert.deepEqual([...first, ...next], [{ start: 29.4, end: 29.7, japanese: 'はい' }])
    assert.equal(extractions, 2)
  } finally { await inference.close() }
})

const badPacket = '[aac @ 00000001] Reserved bit set.\r\n'
  + '[aist#0:1/aac @ 00000002] [dec:aac @ 00000003] Error submitting packet to decoder: Invalid data found when processing input\r\n'

test('eight damaged AAC packets leave a short gap but later speech keeps its original presentation time', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-aac-gap-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const samples = 36 * 16000 - 2731
  const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(),
    recognitionModel: 'haas-ja-v1.0', recognizeHaas: async wav => {
      assert.equal((await fs.stat(wav)).size, samples * 2 + 44)
      return [{ start: 5, end: 6, text: '前' }, { start: 16, end: 17, text: '後' }]
    }
  }, root, { run: async (_executable, args, options) => {
    options?.diagnostic?.(badPacket.repeat(8))
    await fs.writeFile(args.at(-1)!, subtitleWav(Buffer.alloc(samples * 2)))
    return '0 1/16000 202616 0\n205347 1/16000 ' + (samples - 202616) + ' 202616'
  } })
  t.after(() => inference.close())
  const cues = await inference.recognize('/movie.mp4', 1, 4800, 4830, new AbortController().signal)
  assert.deepEqual(cues, [
    { start: 4802, end: 4803, japanese: '前' },
    { start: 4813.1706875, end: 4814.1706875, japanese: '後' }
  ])
})

test('decoder warnings never mask transport, demux, resource or truncated diagnostic errors', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-aac-fail-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  let recognized = 0
  for (const diagnostic of [
    badPacket + 'File ended prematurely', 'Connection reset by peer\n' + badPacket,
    badPacket + 'Error during demuxing', badPacket + 'corrupt input packet',
    'Error submitting packet to decoder: Out of memory', badPacket + '[http @ 00000004] Unexpected response',
    appendLocalModelDiagnostic('Connection reset by peer\n', '[aac @ 00000001] Reserved bit set.\n'.repeat(2000))
  ]) {
    const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(),
      recognitionModel: 'haas-ja-v1.0', recognizeHaas: async () => { recognized++; return [] }
    }, root, { run: async (_executable, args, options) => {
      options?.diagnostic?.(diagnostic)
      return extractFixture(args)
    } })
    try {
      await assert.rejects(inference.recognize('/movie', 1, 4800, 4830, new AbortController().signal), /音频提取不完整/)
    } finally { await inference.close() }
  }
  assert.equal(recognized, 0)
})

test('measure missing dialogue time, not decoder message counts or missing optional context', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-measure-audio-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const { diagnostic = badPacket, gap = 1600, first = 0, end = 36 * 16000, partial = false } of [
    { diagnostic: badPacket.repeat(17) }, { gap: 0 }, { gap: -1600 }, { gap: 1 },
    { first: 32000 }, { gap: 4001, partial: true }, { end: 30 * 16000, partial: true }
  ]) {
    const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(),
      recognitionModel: 'haas-ja-v1.0', recognizeHaas: async () => [{ start: 5, end: 6, text: 'はい' }]
    }, root, { run: async (_executable, args, options) => {
      options?.diagnostic?.(diagnostic)
      const next = first + 160000 + gap
      await fs.writeFile(args.at(-1)!, subtitleWav(Buffer.alloc((160000 + end - next) * 2)))
      return first + ' 1/16000 160000 0\n' + next + ' 1/16000 ' + (end - next) + ' 160000'
    } })
    try {
      const reported: string[] = []
      const cues = await inference.recognize('/movie', 1, 4800, 4830, new AbortController().signal, value => reported.push(value))
      assert.equal(cues.length, 1)
      assert.equal(cues[0].start, 4802 + first / 16000)
      assert.deepEqual(reported, partial ? ['partial'] : [])
    } finally { await inference.close() }
  }
})

test('a zero exit after an early EOF fails without publishing a silent chunk or exposing diagnostics', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-early-eof-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  let damaged = true, recognized = 0
  const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(),
    recognitionModel: 'haas-ja-v1.0', recognizeHaas: async () => { recognized++; return [] }
  }, root, { run: async (_executable, args, options) => {
    if (damaged) options?.diagnostic?.('https://private.test/signed File ended prematurely')
    await fs.writeFile(args.at(-1)!, subtitleWav(Buffer.alloc(18 * 32000)))
    return '0 1/16000 288000 0'
  } })
  try {
    const signal = new AbortController().signal
    await assert.rejects(inference.recognize('/movie', 1, 0, 30, signal),
      { message: '音频提取不完整，请检查源文件或网络连接' })
    assert.equal(recognized, 0)
    damaged = false
    assert.deepEqual(await inference.recognize('/movie', 1, 0, 30, signal), [])
    assert.equal(recognized, 1)
  } finally { await inference.close() }
})

test('Haas uses the shared runtime, preserves chunk-relative times and drops out-of-chunk cues', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-haas-chunk-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const inputs: number[] = []
  const inference = createOfflineSubtitleInference({ ...createAiRuntimeInstaller(root).paths(), ffmpeg: '/extract',
    recognitionModel: 'haas-ja-v1.0',
    recognizeHaas: async (wav, signal) => {
      signal.throwIfAborted()
      inputs.push((await fs.stat(wav)).size)
      return [{ start: 0.5, end: 1, text: '前の区間' }, { start: 4, end: 5, text: 'こんにちは' }]
    }
  }, path.join(root, 'work'), { run: async (executable, args) => {
    assert.equal(executable, '/extract')
    return extractFixture(args)
  } })
  try {
    const signal = new AbortController().signal
    assert.deepEqual(await inference.recognize('/media', 1, 60, 90, signal), [{ start: 61, end: 62, japanese: 'こんにちは' }])
    await inference.recognize('/media', 1, 90, 120, signal)
    assert.deepEqual(inputs, [36 * 32000 + 44, 36 * 32000 + 44])
    assert.deepEqual(await fs.readdir(path.join(root, 'work')), [])
  } finally { await inference.close() }
})

for (const model of LOCAL_TRANSLATION_MODEL_IDS) {
  test(`${model} serializes owned offline text and subtitle requests with its own model policy`, async () => {
    const f = fixture(model)
    try {
      assert.equal(await f.inference.translateText('ABC-123: $10', new AbortController().signal), '中文译文')
      const updates: unknown[] = []
      const cues = await f.inference.translate([
        { start: 0, end: 2, japanese: 'もう翻訳済み', chinese: '已翻译' },
        { start: 2, end: 4, japanese: 'はい' }
      ], new AbortController().signal, async value => { updates.push(value) })
      assert.deepEqual(cues.map(cue => cue.chinese), ['已翻译', '中文译文'])
      assert.equal(updates.length, 1)
      assert.equal(f.launches.length, 1, 'one owned translator is reused')
      const launch = f.launches[0]
      assert.ok(launch.args.includes('--offline'))
      assert.ok(launch.args.includes('--no-webui'))
      assert.ok(launch.args.includes('--no-agent'))
      assert.equal(launch.args.includes('--jinja'), model !== 'qwen3')
      assert.equal(launch.args.includes('--override-kv'), model === 'hy-mt2-7b')
      assert.equal(launch.options.shell, false)
      assert.equal(launch.options.windowsHide, true)
      assert.equal(Object.keys(launch.options.env!).some(key => /^(HF_|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)/i.test(key)), false)
      assert.deepEqual(f.requests.map(request => request.body.max_tokens), [1536, 768])
      for (const { body } of f.requests) {
        assert.equal(body.stream, false)
        assert.equal(body.top_p, model === 'qwen3' ? 0.8 : 0.6)
        assert.equal(body.temperature, 0.7)
        assert.equal(body.chat_template_kwargs === undefined, model !== 'qwen3')
        assert.deepEqual(body.stop, localTranslationSettings(model).request.stop)
        assert.equal((body.messages as Array<{ role: string }>)[0].role, 'user')
      }
      const message = (f.requests[1].body.messages as Array<{ content: string }>)[0].content
      assert.match(message, /不要翻译这些句子：\nもう翻訳済み/)
      assert.ok(message.endsWith('はい'))
    } finally { await f.inference.close() }
    assert.equal(f.kills(), 1)
  })
}

test('HY rejects empty, oversized and truncated responses without accepting partial translations', async () => {
  for (const [content, reason] of [['', 'stop'], ['中文', 'length'], ['文'.repeat(6001), 'stop']] as const) {
    const f = fixture('hy-mt2-7b', content, reason)
    try { await assert.rejects(f.inference.translateText('日本語', new AbortController().signal), /译文不完整/) }
    finally { await f.inference.close() }
  }
})

test('an already cancelled HY request never starts a translator', async () => {
  const f = fixture('hy-mt2-7b'), signal = AbortSignal.abort()
  try {
    await assert.rejects(f.inference.translateText('日本語', signal), { name: 'AbortError' })
    assert.equal(f.launches.length, 0)
  } finally { await f.inference.close() }
})

test('a rejected line keeps its Japanese and does not prevent later translations or selective repair', async () => {
  const f = fixture('hy-mt3-7b', ['第一句', '', '字'.repeat(3601), '末句', '第二句', '第三句'])
  const signal = new AbortController().signal
  const cues = ['一', '二', '三', '四'].map((japanese, start) => ({ japanese, start, end: start + 1 }))
  try {
    const updates: unknown[] = []
    const partial = await f.inference.translate(cues, signal, async value => { updates.push(value) })
    assert.equal(updates.length, 2)
    assert.deepEqual(partial.map(cue => cue.chinese), ['第一句', undefined, undefined, '末句'])
    assert.deepEqual(partial[1], cues[1])
    const result = await f.inference.translate(partial, signal, async () => {})
    assert.equal(f.requests.length, 6)
    assert.deepEqual(result.map(cue => cue.chinese), ['第一句', '第二句', '第三句', '末句'])
  } finally { await f.inference.close() }
})

test('a translation timeout leaves earlier checkpoints and stops waiting for every remaining line', async () => {
  const f = fixture('qwen3', ['译文', new DOMException('timeout', 'TimeoutError'), '末行'])
  try {
    const written: string[] = []
    const cues = [1, 2, 3].map(start => ({ start, end: start + 1, japanese: 'はい' }))
    await assert.rejects(f.inference.translate(cues, new AbortController().signal, async result => {
      written.push(result[0].chinese!)
    }), SubtitleTranslationUnavailable)
    assert.deepEqual(written, ['译文'])
    assert.equal(f.requests.length, 2)
  } finally { await f.inference.close() }
})

test('translation never absorbs checkpoint failures or cancellation as a missing line', async () => {
  const f = fixture('hy-mt3-7b')
  const controller = new AbortController()
  const cues = [{ start: 0, end: 1, japanese: '一' }, { start: 1, end: 2, japanese: '二' }]
  try {
    await assert.rejects(f.inference.translate(cues, controller.signal, async () => { throw new Error('write failed') }), /write failed/)
    assert.equal(f.requests.length, 1)
    await assert.rejects(f.inference.translate(cues, controller.signal, async () => { controller.abort() }), { name: 'AbortError' })
    assert.equal(f.requests.length, 2)
  } finally { await f.inference.close() }
})


test('diagnostics preserve raw rejected output and prompt without request credentials', async () => {
  const f = fixture('qwen3', '尚未完成的译文', 'length')
  try {
    await assert.rejects(f.inference.translateText('日本語', new AbortController().signal), /译文不完整/)
    const text = JSON.stringify(f.logs)
    assert.match(text, /日本語/)
    assert.match(text, /尚未完成的译文/)
    assert.match(text, /length/)
    assert.equal(text.includes(f.launches[0].options.env!.LLAMA_API_KEY!), false)
    assert.equal(text.includes('127.0.0.1'), false)
  } finally { await f.inference.close() }
})
