import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createHaasRecognizer } from './haasInference'
import { createAiRuntimeInstaller } from './runtimeInstaller'
import { LocalModelProcessFailure } from './processRunner'

for (const [backend, deviceName, description] of [
  ['vulkan', 'Vulkan0', 'NVIDIA Fixture'], ['metal', 'MTL0', 'Apple Fixture'], ['cpu', 'CPU', 'CPU Fixture']
] as const) test(`Haas ${backend} reuses the CPU worker after any GPU failure and keeps the original VAD offsets`, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-haas-worker-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const model = path.join(root, 'model.gguf')
  const wav = path.join(root, 'input.wav')
  const length = 32000 * 3
  const bytes = Buffer.alloc(44 + length)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(length, 40)
  await fs.writeFile(wav, bytes); await fs.writeFile(model, 'fixture')

  const events: string[] = []
  let silence = false, probes = 0, badClock = false
  const recognizer = createHaasRecognizer({ ...createAiRuntimeInstaller(root).paths(),
    haas: { executable: '/speech', backend, loaderDirectory: backend === 'vulkan' ? '/vulkan' : undefined, model, vad: '/vad', version: 'test' },
    acceleration: { policy: { mode: 'auto' }, devices: [], runtimes: {} }
  }, async (_executable, args) => {
    if (args[0] === 'devices') {
      probes++
      return JSON.stringify({ devices: [{ name: deviceName, description, kind: 'gpu', memory_free: 8 * 1024 ** 3 }] })
    }
    assert.deepEqual(args.slice(0, 2), ['vad', '/vad'])
    assert.equal(Number(args[args.indexOf('--max-speech-duration-s') + 1]), 15 - 0.3 - 0.3)
    return JSON.stringify({ regions: silence ? [] : [{ start: 1.3, end: 2.3 }] })
  }, (_executable, _model, device, _threads, env) => {
    events.push(`start ${device}`)
    assert.equal(env.GGML_VK_DISABLE_HOST_VISIBLE_VIDMEM, backend === 'vulkan' && device !== 'CPU' ? '1' : undefined)
    let usable = true, resolveExit!: () => void
    const exited = new Promise<void>(resolve => { resolveExit = resolve })
    return {
      device, exited, get usable() { return usable },
      async close() {
        if (usable) events.push(`close ${device}`)
        usable = false; resolveExit()
      },
      async transcribe(audio) {
        assert.equal(audio.length, 51200)
        if (device !== 'CPU') throw new LocalModelProcessFailure('speech', 1, true)
        if (badClock) return [{ text: '一' }, { start: 0.2, end: 0.1, text: '二' }, { start: 0.5, end: 0.8, text: '三' }]
        return [{ start: 0.25, end: 0.75, text: '日本語' }]
      }
    }
  })
  t.after(() => recognizer.close())
  const signal = new AbortController().signal
  silence = true
  assert.deepEqual(await recognizer.recognize(wav, signal), [])
  assert.deepEqual(events, [], 'silence does not load a recognition model')
  silence = false
  const expected = [{ start: 1.25, end: 1.75, text: '日本語' }]
  assert.deepEqual(await recognizer.recognize(wav, signal), expected)
  assert.deepEqual(await recognizer.recognize(wav, signal), expected)
  badClock = true
  assert.deepEqual(await recognizer.recognize(wav, signal), [
    { start: 1, end: 1, speechEnd: 2.6, text: '一' }, { start: 1.2, end: 1.2, speechEnd: 2.6, text: '二' },
    { start: 1.5, end: 1.8, text: '三' }
  ])
  assert.deepEqual(events, backend === 'cpu' ? ['start CPU'] : [`start ${deviceName}`, `close ${deviceName}`, 'start CPU'])
  assert.equal(probes, backend === 'cpu' ? 0 : 1)
})
