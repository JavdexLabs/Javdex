import assert from 'node:assert/strict'
import { chmodSync, closeSync, existsSync, openSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { createLinuxPlaybackBridge, encodePlaybackMessage, linuxSharedTextureFailureCode, type LinuxPlaybackFrameChannel } from './linuxPlaybackBridge'

const LIMIT = 1024 * 1024
const bounds = { x: 11, y: 22, width: 333, height: 222, scale: 1.5 }
const linuxOnly = { skip: process.platform !== 'linux' ? 'real executable helper fixtures require Linux' : false }
function decode(frame: Buffer): string[] {
  assert.equal(frame.readUInt32LE(0), frame.length - 4)
  const count = frame.readUInt32LE(4), fields: string[] = []
  let offset = 8
  for (let index = 0; index < count; index++) {
    const length = frame.readUInt32LE(offset); offset += 4
    fields.push(frame.subarray(offset, offset + length).toString('utf8')); offset += length
  }
  assert.equal(offset, frame.length)
  return fields
}
async function until<T>(read: () => T, done: (value: T) => boolean, reason: string, timeout = 5000): Promise<T> {
  const deadline = Date.now() + timeout
  while (true) {
    const value = read()
    if (done(value)) return value
    assert.ok(Date.now() < deadline, reason)
    await delay(10)
  }
}
interface Entry { pid: number; fields: string[] }
function fixture(t: TestContext, mode = 'normal', createFrameChannel?: ((onError: (error: Error) => void) => LinuxPlaybackFrameChannel) | null) {
  const root = mkdtempSync(path.join(tmpdir(), 'javdex-helper-bridge-'))
  const directory = path.join(root, 'helper spaces 字幕'); mkdirSync(directory)
  const executable = path.join(directory, 'fixture helper.cjs'), log = path.join(root, 'messages.jsonl')
  writeFileSync(executable, `#!/usr/bin/env node
const fs = require('node:fs');
const log = ${JSON.stringify(log)}, mode = ${JSON.stringify(mode)};
const record = fields => fs.appendFileSync(log, JSON.stringify({ pid: process.pid, fields }) + '\\n');
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
record(['startup', ...process.argv.slice(2)]);
if (mode === 'library-path') record(['library-path', process.env.LD_LIBRARY_PATH]);
if (process.argv[2] !== '--stdio-v1') process.exit(2);
let input = Buffer.alloc(0), hanging = false;
function dispatch(fields) {
  record(fields);
  if (fields[0] === 'create') {
    const bytes = Buffer.from(JSON.stringify({ alive: true, loadedFiles: process.pid, duration: 120, 'track-list': '字幕🎬' }) + '\\n');
    const split = bytes.indexOf(Buffer.from('字幕')) + 1;
    process.stdout.write(bytes.subarray(0, split));
    setTimeout(() => process.stdout.write(bytes.subarray(split)), 5);
  } else if (fields[0] === 'destroy') {
    if (hanging) return;
    const stop = () => { emit({ alive: false, loadedFiles: 999999 }); process.exit(0); };
    if (mode === 'slow-destroy') setTimeout(stop, 80); else stop();
  } else if (fields[0] === 'generated-subtitles') {
    emit({ alive: true, generatedSubtitleOverlayVersion: 1, generatedSubtitleRevision: Number(fields[4]), generatedSubtitleCommandsPending: 0 });
  } else if (fields[0] === 'command') {
    switch (fields[1]) {
      case 'actions':
        process.stdout.write(JSON.stringify({ alive: true, loadedFiles: process.pid, 'time-pos': 10, actions: [{ kind: 'toggle-pause' }] }) + '\\n'
          + JSON.stringify({ alive: true, loadedFiles: process.pid, 'time-pos': 11, actions: [{ kind: 'seek-relative', value: 5 }, { kind: 'escape' }] }) + '\\n'); break;
      case 'invalid-json': process.stdout.write('not json\\n'); break;
      case 'invalid-state': emit({ alive: 'yes' }); break;
      case 'invalid-actions': emit({ alive: true, actions: 'toggle-pause' }); break;
      case 'invalid-action-item': emit({ alive: true, actions: [null] }); break;
      case 'invalid-action-kind': emit({ alive: true, actions: [{ kind: 'shell' }] }); break;
      case 'invalid-action-value': emit({ alive: true, actions: [{ kind: 'seek-relative', value: 'five' }] }); break;
      case 'too-many-actions': emit({ alive: true, actions: Array.from({ length: 33 }, () => ({ kind: 'toggle-pause' })) }); break;
      case 'action-overflow': process.stdout.write(Array.from({ length: 5 }, () => JSON.stringify({ alive: true, actions: Array.from({ length: 32 }, () => ({ kind: 'toggle-pause' })) }) + '\\n').join('')); break;
      case 'oversize': process.stdout.write('x'.repeat(1024 * 1024 + 1)); break;
      case 'exit': process.exit(23); break;
      case 'close-input': process.stdin.once('close', () => { try { fs.closeSync(0); } catch {} emit({ alive: true, volume: 71 }); }); process.stdin.destroy(); setInterval(() => {}, 1000); break;
      case 'hang': hanging = true; process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); break;
      default: emit({ alive: true, loadedFiles: process.pid, volume: 43 });
    }
  }
}
process.stdin.on('data', data => {
  input = Buffer.concat([input, data]);
  while (input.length >= 4 && input.length >= input.readUInt32LE(0) + 4) {
    const length = input.readUInt32LE(0), frame = input.subarray(0, length + 4), fields = [];
    let offset = 8;
    for (let index = 0; index < frame.readUInt32LE(4); index++) {
      const size = frame.readUInt32LE(offset); offset += 4;
      fields.push(frame.subarray(offset, offset + size).toString('utf8')); offset += size;
    }
    if (offset !== frame.length) process.exit(3);
    input = input.subarray(length + 4); dispatch(fields);
  }
});
process.stdin.on('end', () => { if (!hanging && mode !== 'slow-destroy') process.exit(0); });
process.stdin.on('error', () => {});
`)
  chmodSync(executable, 0o755)
  const channel = createFrameChannel === null ? undefined : createFrameChannel ?? (() => {
    const fd = openSync('/dev/null', 'r')
    let closed = false
    return { surfaceToken: 'pipe-fixture', childFd: fd,
      spawned() { closeSync(fd); closed = true }, setVisible() {}, isReady() { return true },
      destroy() { if (!closed) { closeSync(fd); closed = true } } }
  })
  const bridge = createLinuxPlaybackBridge(executable, channel)
  const entries = (): Entry[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Entry) : []
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
  t.after(async () => {
    bridge.destroy()
    const pids = [...new Set(entries().map(entry => entry.pid))]
    try { await until(() => pids.some(alive), running => !running, 'fixture helper did not terminate') }
    finally {
      for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL')
      rmSync(root, { recursive: true, force: true })
    }
  })
  const start = async (): Promise<number> => {
    bridge.create(bounds)
    const state = await until(() => bridge.state(), state => state['track-list'] === '字幕🎬', 'fixture did not acknowledge create')
    assert.ok(state.loadedFiles)
    return state.loadedFiles
  }
  return { bridge, entries, start, alive, executable }
}
async function failure(bridge: ReturnType<typeof createLinuxPlaybackBridge>): Promise<Error> {
  const error = await until(() => {
    try { bridge.state(); return null } catch (error) { return error instanceof Error ? error : new Error(String(error)) }
  }, value => value !== null, 'bridge did not report helper failure')
  assert.ok(error)
  return error
}

test('portable playback prioritizes private libraries without changing development or host paths', linuxOnly, async t => {
  const previous = process.env.LD_LIBRARY_PATH
  t.after(() => {
    if (previous === undefined) delete process.env.LD_LIBRARY_PATH
    else process.env.LD_LIBRARY_PATH = previous
  })
  const inherited = '/opt/other-mpv/lib:/opt/driver/lib'
  process.env.LD_LIBRARY_PATH = inherited
  for (const portable of [false, true]) {
    const helper = fixture(t, 'library-path')
    if (portable) writeFileSync(path.join(path.dirname(helper.executable), 'libmpv.so.2'), '')
    await helper.start()
    const entry = helper.entries().find(({ fields }) => fields[0] === 'library-path')
    assert.equal(entry?.fields[1], portable ? '$ORIGIN:$ORIGIN/lib:' + inherited : inherited)
    assert.equal(process.env.LD_LIBRARY_PATH, inherited)
  }
})

test('Linux protocol uses byte lengths and preserves special UTF-8 locators without shell interpretation', () => {
  const fields = ['command', 'loadfile', '/媒体 folder/字幕🎬;$(touch ignored)\n"quote"\\file.mkv', 'replace', '']
  assert.deepEqual(decode(encodePlaybackMessage(fields)), fields)
  assert.deepEqual(decode(encodePlaybackMessage(Array(16).fill(''))), Array(16).fill(''))
  assert.throws(() => encodePlaybackMessage([]), /无效/)
  assert.throws(() => encodePlaybackMessage(Array(17).fill('')), /无效/)
  assert.throws(() => encodePlaybackMessage(['occlusions', ...Array(257).fill('0')]), /无效/)
  assert.throws(() => encodePlaybackMessage(['command', 'nul\0byte']), /无效/)
  assert.equal(encodePlaybackMessage(['x'.repeat(LIMIT - 8)]).length, LIMIT + 4)
  assert.throws(() => encodePlaybackMessage(['x'.repeat(LIMIT - 7)]), /过长/)
  assert.throws(() => encodePlaybackMessage(['字'.repeat(Math.ceil((LIMIT - 8) / 3))]), /过长/)
  const timeline = ['generated-subtitles', 'update', '字幕\n'.repeat(180000), '1', '29']
  assert.deepEqual(decode(encodePlaybackMessage(timeline)), timeline)
  assert.throws(() => encodePlaybackMessage(['generated-subtitles', 'update', 'x'.repeat(8 * LIMIT + 4096), '1', '30']), /过长/)
})

test('Linux bridge exchanges real pipe messages, caches state and coalesces viewport updates', linuxOnly, async t => {
  const f = fixture(t), pid = await f.start()
  assert.deepEqual(f.entries().slice(0, 2), [
    { pid, fields: ['startup', '--stdio-v1'] },
    { pid, fields: ['create', '11', '22', '333', '222', '1.5', 'dmabuf'] }
  ])
  const locator = '/媒体 folder/a;$(touch ignored)\n"subtitle".mkv'
  f.bridge.command(['loadfile', locator, 'replace'])
  f.bridge.command(['sub-reload', '7'], true)
  f.bridge.generatedSubtitles('update', '字幕\nDialogue: example', true, 29)
  await until(() => f.bridge.inspect(), state => state.generatedSubtitleRevision === 29, 'timeline was not acknowledged')
  assert.deepEqual(f.entries().find(entry => entry.fields[0] === 'generated-subtitles')?.fields,
    ['generated-subtitles', 'update', '字幕\nDialogue: example', '1', '29'])
  f.bridge.setBounds(bounds); f.bridge.setBounds(bounds)
  f.bridge.setVisible(true); f.bridge.setVisible(true)

  await until(f.entries, entries => entries.some(entry => entry.fields[0] === 'visible'), 'viewport messages did not arrive')
  assert.deepEqual(f.entries().find(entry => entry.fields[0] === 'command')?.fields, ['command', 'loadfile', locator, 'replace'])
  assert.deepEqual(f.entries().find(entry => entry.fields[0] === 'generated-subtitle-command')?.fields, ['generated-subtitle-command', 'sub-reload', '7'])
  for (const kind of ['bounds', 'visible']) assert.equal(f.entries().filter(entry => entry.fields[0] === kind).length, 1)
  f.bridge.command(['actions'])
  await until(() => f.bridge.state(), value => value['time-pos'] === 11, 'actions did not arrive')
  assert.equal(f.bridge.state()['time-pos'], 11)
  f.bridge.render()
  f.bridge.destroy(); f.bridge.destroy()
  assert.equal(f.bridge.state().alive, false)
  await until(() => f.alive(pid), running => !running, 'destroy did not stop fixture')
  assert.equal(f.entries().filter(entry => entry.fields[0] === 'destroy').length, 1)
})

test('Linux bridge ignores late output and exit from an old helper during reopen', linuxOnly, async t => {
  const f = fixture(t, 'slow-destroy'), first = await f.start(), second = await f.start()
  assert.notEqual(first, second)
  await until(() => f.alive(first), running => !running, 'old helper did not finish delayed destroy')
  assert.equal(f.bridge.state().alive, true)
  assert.equal(f.bridge.state().loadedFiles, second)
  f.bridge.setBounds(bounds); f.bridge.setVisible(true)
  await until(f.entries, entries => entries.some(entry => entry.pid === second && entry.fields[0] === 'visible'), 'new helper did not receive viewport')
})

test('Linux helper failure is controlled and a subsequent create clears it', linuxOnly, async t => {
  const f = fixture(t)
  await f.start(); f.bridge.command(['exit'])
  assert.match((await failure(f.bridge)).message, /已退出.*23/)
  assert.throws(() => f.bridge.render(), /已退出/)
  await f.start()
  assert.equal(f.bridge.state().alive, true)
})

for (const command of ['invalid-json', 'invalid-state', 'oversize']) {
  test('Linux bridge rejects malformed helper output: ' + command, linuxOnly, async t => {
    const f = fixture(t), pid = await f.start()
    f.bridge.command([command])
    assert.match((await failure(f.bridge)).message, /状态无效|状态过长/)
    await until(() => f.alive(pid), running => !running, 'failed helper was not stopped')
  })
}

test('Linux bridge reports spawn errors without an uncaught error event', linuxOnly, async t => {
  const f = fixture(t)
  rmSync(f.executable)
  f.bridge.create(bounds)
  assert.match((await failure(f.bridge)).message, /无法启动/)
  f.bridge.destroy()
  assert.equal(f.bridge.state().alive, false)
})

test('Linux bridge handles a broken input pipe without crashing the host process', linuxOnly, async t => {
  const f = fixture(t)
  await f.start(); f.bridge.command(['close-input'])
  await until(() => f.bridge.state(), value => value.volume === 71, 'fixture did not close its input')
  f.bridge.command(['set', 'volume', '25'])
  assert.match((await failure(f.bridge)).message, /控制通道断开/)
})

test('Linux bridge bounds shutdown of a helper that ignores destroy and EOF', linuxOnly, async t => {
  const f = fixture(t), pid = await f.start()
  f.bridge.command(['hang'])
  await until(f.entries, entries => entries.some(entry => entry.fields[1] === 'hang'), 'fixture did not enter unresponsive mode')
  f.bridge.destroy()
  assert.equal(f.bridge.state().alive, false)
  await until(() => f.alive(pid), running => !running, 'unresponsive fixture survived bounded shutdown')
})


test('DMA-BUF bridge inherits a private FD, never passes a native window handle, and binds channel lifetime', linuxOnly, async t => {
  const events: string[] = []
  let failTexture: ((error: Error) => void) | undefined
  let ready = false
  const f = fixture(t, 'normal', onError => {
    const fd = openSync('/dev/null', 'r')
    let closed = false
    failTexture = onError
    return { surfaceToken: 'test-generation', childFd: fd,
      spawned() { events.push('spawned'); closeSync(fd); closed = true },
      setVisible(value) { events.push(`visible:${value}`) },
      isReady() { return ready },
      destroy() { events.push('destroy'); if (!closed) { closeSync(fd); closed = true } } }
  })
  f.bridge.create(bounds)
  const state = await until(() => f.bridge.state(), state => Boolean(state.loadedFiles), 'shared helper create missing')
  const pid = state.loadedFiles!
  assert.equal(state.sharedTextureSurface, 'test-generation')
  assert.deepEqual(f.entries()[1].fields, ['create', '11', '22', '333', '222', '1.5', 'dmabuf'])
  f.bridge.setVisible(true)
  assert.deepEqual(events, ['spawned', 'visible:true'])
  await until(f.entries, entries => entries.some(entry => entry.fields[0] === 'visible'), 'initial visibility missing')
  assert.deepEqual(f.entries().filter(entry => entry.fields[0] === 'visible').map(entry => entry.fields), [['visible', '0']])
  ready = true; f.bridge.render()
  await until(f.entries, entries => entries.filter(entry => entry.fields[0] === 'visible').length === 2, 'ready helper not resumed')
  assert.deepEqual(f.entries().filter(entry => entry.fields[0] === 'visible').at(-1)?.fields, ['visible', '1'])
  ready = false; f.bridge.render()
  await until(f.entries, entries => entries.filter(entry => entry.fields[0] === 'visible').length === 3, 'unbound helper not suspended')
  assert.deepEqual(f.entries().filter(entry => entry.fields[0] === 'visible').at(-1)?.fields, ['visible', '0'])
  failTexture!(new Error('synthetic texture transport failure'))
  assert.throws(() => f.bridge.render(), /synthetic texture transport failure/)
  await until(() => f.alive(pid), running => !running, 'texture failure must terminate helper')
  assert.equal(events.filter(event => event === 'destroy').length, 1)
})

test('DMA-BUF selection fails closed without the private texture channel factory', linuxOnly, t => {
  const f = fixture(t, 'normal', null)
  assert.throws(() => f.bridge.create(bounds), /传输通道/)
  assert.deepEqual(f.entries(), [])
})

test('CPU bridge invalidates scheduled work on hide/restore, pause and continuous seeks', linuxOnly, async t => {
  let timeline = 0
  const f = fixture(t, 'normal', () => {
    const fd = openSync('/dev/null', 'r')
    let closed = false
    return { surfaceToken: 'cpu:timing-fixture', childFd: fd,
      spawned() { closeSync(fd); closed = true }, setVisible() {}, isReady() { return true },
      resetTiming() { return ++timeline },
      destroy() { if (!closed) { closeSync(fd); closed = true } } }
  })
  f.bridge.create(bounds)
  await until(() => f.bridge.state(), state => Boolean(state.loadedFiles), 'CPU helper create missing')
  f.bridge.setVisible(true); f.bridge.setVisible(false); f.bridge.setVisible(true)
  f.bridge.command(['set', 'pause', 'yes'])
  f.bridge.command(['seek', '10', 'absolute']); f.bridge.command(['seek', '20', 'absolute'])
  await until(f.entries, entries => entries.filter(entry => entry.fields[0] === 'command').length === 3, 'timing commands missing')
  const fields = f.entries().map(entry => entry.fields).filter(entry => ['visible', 'timing-reset', 'command'].includes(entry[0]))
  assert.deepEqual(fields, [
    ['visible', '1'], ['timing-reset', '1'], ['visible', '0'], ['timing-reset', '2'], ['visible', '1'],
    ['command', 'set', 'pause', 'yes'], ['timing-reset', '3'],
    ['command', 'seek', '10', 'absolute'], ['timing-reset', '4'],
    ['command', 'seek', '20', 'absolute'], ['timing-reset', '5']
  ])
})


test('Shared-texture diagnostics expose only fixed capability codes', () => {
  assert.equal(linuxSharedTextureFailureCode('No accessible DRM render node; a real GPU render node is required'), 'DRM_RENDER_NODE_UNAVAILABLE')
  assert.equal(linuxSharedTextureFailureCode('Cannot open DRM render node (missing device or permission)'), 'DRM_RENDER_NODE_UNAVAILABLE')
  assert.equal(linuxSharedTextureFailureCode('Cannot allocate linear renderable GBM buffer'), 'GBM_LINEAR_BUFFER_UNAVAILABLE')
  assert.equal(linuxSharedTextureFailureCode('Cannot initialize EGL on DRM render node'), 'EGL_DMABUF_UNAVAILABLE')
  assert.equal(linuxSharedTextureFailureCode('等待视频画面接收器超时，请停止后重试'), 'RECEIVER_NOT_READY')
  assert.equal(linuxSharedTextureFailureCode('http://user:password@example.test/private/media'), 'EXPERIMENTAL_PLAYBACK_FAILED')
})

test('DMA-BUF helper heartbeat terminates a hung producer with no outstanding frames', linuxOnly, async t => {
  const f = fixture(t, 'normal', () => {
    const fd = openSync('/dev/null', 'r')
    return { surfaceToken: 'heartbeat-test', childFd: fd, spawned() { closeSync(fd) },
      setVisible() {}, isReady() { return false }, destroy() {} }
  })
  f.bridge.create(bounds)
  const state = await until(() => f.bridge.state(), state => Boolean(state.loadedFiles), 'shared helper create missing')
  const pid = state.loadedFiles!
  f.bridge.command(['hang'])
  await until(() => { try { f.bridge.render(); return '' } catch (error) { return (error as Error).message } },
    value => value.includes('heartbeat timed out'), 'hung helper had no bounded failure', 13000)
  await until(() => f.alive(pid), running => !running, 'heartbeat failure did not terminate helper')
})
