import assert from 'node:assert/strict'
import type { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setImmediate as turn } from 'node:timers/promises'
import { test } from 'node:test'
import { createHaasWorker } from './haasWorker'

function fixture() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null,
    kill() { queueMicrotask(() => child.emit('close', null, 'SIGTERM')); return true }
  })
  const messages: Array<{ type: string; id: string; seq?: number; pcm?: string }> = []
  child.stdin.on('data', data => { messages.push(JSON.parse(String(data))) })
  const launch = (() => child) as unknown as typeof spawn
  const worker = createHaasWorker('/speech', '/haas', 'Vulkan0', '6', {}, launch)
  function reply(message: object): void { child.stdout.write(JSON.stringify(message) + '\n') }
  function ready(): void {
    reply({ type: 'ready', protocol: 4, version: '0.12.0', model: { name: 'Haas-ja-v1.0', device: 'Vulkan0', task: 'recognition' } })
  }
  return { worker, messages, reply, ready }
}

test('Haas worker drains a cancelled request and reuses the child for the next audio', async t => {
  const f = fixture()
  t.after(() => f.worker.close())
  f.ready()
  const seek = new AbortController()
  const old = f.worker.transcribe(Buffer.alloc(80000), seek.signal)
  const aborted = assert.rejects(old, { name: 'AbortError' })
  await turn()
  seek.abort()
  assert.deepEqual(f.messages.map(({ type, id }) => [type, id]), [['chunk', '1'], ['chunk', '1'], ['transcribe', '1'], ['cancel', '1']])
  assert.deepEqual(f.messages.slice(0, 2).map(({ seq, pcm }) => [seq, Buffer.from(pcm!, 'base64').length]), [[0, 65536], [1, 14464]])
  await assert.rejects(f.worker.transcribe(Buffer.alloc(4), new AbortController().signal), /正在处理/)
  // The worker may complete at the same time the seek arrives.
  f.reply({ type: 'end', id: '1', stop: 'complete', segments: [{ start: 0, end: 1, text: '旧' }] })
  await aborted
  const next = f.worker.transcribe(Buffer.alloc(4), new AbortController().signal)
  await turn()
  assert.equal(f.messages.at(-1)?.id, '2')
  const segments = [{ start: 0.08, end: 0.4, text: '次' }]
  f.reply({ type: 'end', id: '2', stop: 'complete', segments })
  assert.deepEqual(await next, segments)
})

test('a completed Haas response keeps text despite a bad clock and leaves the worker ready', async t => {
  const f = fixture()
  t.after(() => f.worker.close())
  f.ready()
  const result = f.worker.transcribe(Buffer.alloc(32000), new AbortController().signal)
  await turn()
  f.reply({ type: 'end', id: '1', stop: 'complete', segments: [
    { text: '一', start: -1, end: '0.2' }, { text: '二', start: 0.4 }, { text: '三', start: 0.6, end: 0.9 }
  ] })
  assert.deepEqual(await result, [
    { text: '一', start: undefined, end: undefined }, { text: '二', start: 0.4, end: undefined },
    { text: '三', start: 0.6, end: 0.9 }
  ])
  assert.ok(f.worker.usable)
})

test('a truncated or malformed response cannot certify silent audio', async t => {
  for (const message of [{ stop: 'cancelled', segments: [] }, { stop: 'complete', segments: [{ start: 0 }] }]) {
    const f = fixture()
    t.after(() => f.worker.close())
    f.ready()
    const result = assert.rejects(f.worker.transcribe(Buffer.alloc(32000), new AbortController().signal), /识别结果无效/)
    await turn()
    f.reply({ type: 'end', id: '1', ...message })
    await result
  }
})

test('Haas worker can outlive cancellation while the model is loading', async t => {
  const f = fixture()
  t.after(() => f.worker.close())
  const seek = new AbortController()
  const waiting = assert.rejects(f.worker.transcribe(Buffer.alloc(4), seek.signal), { name: 'AbortError' })
  seek.abort()
  await waiting
  assert.equal(f.messages.length, 0)
  f.ready()
  const request = f.worker.transcribe(Buffer.alloc(4), new AbortController().signal)
  await turn()
  f.reply({ type: 'end', id: '1', stop: 'complete', segments: [] })
  assert.deepEqual(await request, [])
})
