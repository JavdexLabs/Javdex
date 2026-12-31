import assert from 'node:assert/strict'
import type { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { openSubtitleAudioStream } from './subtitleAudioStream'
import { subtitleWav } from './subtitleAudioWindow'

function fixture() {
  const stdout = new PassThrough(), stderr = new PassThrough(), stats = new PassThrough()
  let stops = 0
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null, signalCode: null, stdout, stderr, stdio: [null, stdout, stderr, stats],
    kill() { stops++; child.exitCode = 1; child.emit('close', 1) }
  })
  const launch = ((_executable: string, args: string[]) => {
    assert.ok(args.includes('pipe:3'))
    assert.ok(!args.includes('-ss'))
    return child
  }) as unknown as typeof spawn
  const stream = openSubtitleAudioStream('/ffmpeg', '/movie.avi', 1, 0, launch)
  const header = subtitleWav(Buffer.alloc(0))
  header.writeUInt32LE(0xffffffff, 4)
  header.writeUInt32LE(0xffffffff, 40)
  stdout.write(header.subarray(0, 13))
  stdout.write(header.subarray(13))
  return { stream, stdout, stderr, stats, stops: () => stops }
}

test('stream splits arbitrary pipe writes into frames and retains both sides of the next context', async () => {
  const { stream, stdout, stats, stops } = fixture()
  const signal = new AbortController().signal
  try {
    const audio = Buffer.alloc(33 * 32000)
    audio.writeInt16LE(777, 27 * 32000)
    stats.write('0 1/16')
    stats.write('000 320000 0\r\n320001 1/16000 208000 320000\n')
    stdout.write(audio.subarray(0, 121))
    stdout.write(audio.subarray(121))
    const first = await stream.read(0, 33, signal)
    assert.deepEqual(first.timeline.slice(0, 33).pcm, audio)
    assert.equal(first.timeline.missingSeconds(0, 30), 0)
    // No data for the next chunk is needed while inference is in progress.
    await tick()
    stats.write('528000 1/16000 480000 528000\n')
    stdout.write(Buffer.alloc(30 * 32000))
    const next = await stream.read(27, 63, signal)
    const slice = next.timeline.slice(27, 63).pcm
    assert.equal(slice.length, 36 * 32000)
    assert.equal(slice.readInt16LE(0), 777)
  } finally { await stream.close() }
  assert.equal(stops(), 1)
})

test('stream cancellation interrupts either pipe and the process is reaped only once', async () => {
  for (const waitingFor of ['stats', 'audio']) {
    const { stream, stops, stats } = fixture()
    const controller = new AbortController()
    if (waitingFor === 'audio') stats.write('0 1/16000 3200 0\n')
    const pending = stream.read(0, 33, controller.signal)
    await tick()
    controller.abort()
    await assert.rejects(pending)
    await stream.close()
    assert.equal(stops(), 1)
  }
})

test('invalid frame offsets, clock leaps, oversized data and interrupted inputs cannot certify silence', async () => {
  for (const row of ['0 1/16000 1 1', '99999999 1/16000 1 0', '0 1/16000 1000000 0', '0 1/16000 1 0']) {
    const { stream, stdout, stderr, stats } = fixture()
    try {
      if (row.startsWith('0 1/16000 1 0')) stderr.write('File ended prematurely')
      stats.write(row + '\n')
      stdout.write(Buffer.alloc(2))
      await assert.rejects(stream.read(0, 1 / 16000, new AbortController().signal), /音频提取/)
    } finally { await stream.close() }
  }
})
