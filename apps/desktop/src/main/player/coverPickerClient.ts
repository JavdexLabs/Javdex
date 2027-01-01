import { spawn } from 'node:child_process'
import path from 'node:path'
import { app, utilityProcess } from 'electron'
import { runtimePath } from './playbackHostFactory'
import { isPersonalCoverSource } from './personalCoverSource'
import { streamAccess } from './streamAccess'
import { isDecoderStream } from './strmPlayback'
import { encodePersonalCover } from './personalCoverCapture'

const linuxModes = { picker: '--pick-cover', streamPicker: '--pick-stream-cover', streamProbe: '--probe-stream' }

/** One decoder per editor. The renderer can never supply a path or an mpv command. */
export function createCoverPickerClient(file: string, mode: keyof typeof linuxModes = 'picker', note = false) {
  if (mode === 'picker') return openClient(file, mode, note)
  if (!isDecoderStream(file)) throw new Error('无法读取视频来源')
  // Open the native process only after the gateway slot is available.
  let client: ReturnType<typeof openClient> | undefined
  const lifetime = new AbortController()
  const run = <T>(read: (client: ReturnType<typeof openClient>) => Promise<T>) =>
    streamAccess.run(file, 'interactive', lifetime.signal, () => read(client ??= openClient(file, mode, note)))
  return {
    close() { lifetime.abort(); client?.close() },
    resolution: () => run(reader => reader.resolution()),
    read: (command: string, thumbnail?: boolean) => run(reader => reader.read(command, thumbnail))
  }
}

function openClient(file: string, mode: keyof typeof linuxModes, note: boolean) {
  const limit = 4 + (note ? 1920 : 1280) ** 2 * 4 + 16
  const streamProbe = mode === 'streamProbe'
  if (mode === 'picker' ? !isPersonalCoverSource(file) : !isDecoderStream(file)) throw new Error('无法读取视频来源')
  let pending: ((data?: Uint8Array) => void) | undefined
  let closed = false
  let send: (command: string) => void
  let kill: () => void
  function close(): void {
    if (closed) return
    closed = true
    pending?.()
    kill()
  }

  if (process.platform === 'linux') {
    const child = spawn(runtimePath(), [linuxModes[mode]], { stdio: ['pipe', 'pipe', 'ignore'] })
    kill = () => { if (child.exitCode === null) child.kill('SIGKILL') }
    send = command => child.stdin.write(command + '\n')
    child.once('error', close)
    child.once('close', close)
    child.stdin.once('error', close)
    child.stdout.once('error', close)
    const header = Buffer.alloc(4)
    header.writeUInt32LE(Buffer.byteLength(file))
    child.stdin.write(header)
    child.stdin.write(file)
    let length = 0
    let chunks: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (!pending || length > limit + 4) return close()
      chunks.push(chunk)
      if (length < 4) return
      if (chunks[0].length < 4) chunks = [Buffer.concat(chunks)]
      const size = chunks[0].readUInt32LE()
      if (!size || size > limit || length > size + 4) return close()
      if (length === size + 4) {
        pending(Buffer.concat(chunks).subarray(4))
        length = 0
        chunks = []
      }
    })
  } else {
    const child = utilityProcess.fork(path.join(app.getAppPath(), 'out/main/personalCoverHost.js'),
      [runtimePath(), mode], { serviceName: 'Javdex Cover Picker', stdio: 'ignore' })
    kill = () => { child.kill() }
    send = command => child.postMessage(command)
    child.once('exit', close)
    child.once('error', close)
    child.on('message', data => {
      if (pending && data instanceof Uint8Array && data.byteLength <= limit) pending(data)
      else close()
    })
    child.postMessage(file)
  }
  function request(command: string): Promise<Buffer> {
    if (closed || pending || (streamProbe && command !== 'resolution')) throw new Error('视频读取会话不可用')
    return new Promise(resolve => {
      const preview = command.startsWith('preview ') || command.startsWith('precise ')
      const timer = setTimeout(close, preview ? 2500 : 15000)
      pending = bytes => {
        pending = undefined
        clearTimeout(timer)
        resolve(bytes ? Buffer.from(bytes) : Buffer.alloc(0))
      }
      try { send(command) } catch { close() }
    })
  }
  return {
    close,
    async resolution() {
      const data = await request('resolution')
      if (data.length !== 8) throw new Error('无法识别视频分辨率')
      const width = data.readUInt32LE(0)
      const height = data.readUInt32LE(4)
      if (!width || !height || width > 65535 || height > 65535) throw new Error('视频分辨率无效')
      return { width, height }
    },
    async read(command: string, thumbnail = false) {
      const data = await request(command)
      if (data.length <= 20) throw new Error('无法读取画面，请检查视频是否可用且为 SDR 格式')
      const seconds = data.readDoubleLE(data.length - 16)
      const duration = data.readDoubleLE(data.length - 8)
      if (!Number.isFinite(seconds) || !Number.isFinite(duration) || duration <= 0) throw new Error('无法定位画面')
      const bytes = await encodePersonalCover(data.subarray(0, -16), thumbnail, note)
      if (!bytes) throw new Error('画面为空')
      return { bytes, seconds: Math.max(0, Math.min(seconds, duration)), duration }
    }
  }
}
