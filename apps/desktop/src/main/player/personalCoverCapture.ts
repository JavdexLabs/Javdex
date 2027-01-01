import { spawn } from 'node:child_process'
import path from 'node:path'
import { app, utilityProcess } from 'electron'
import sharp from 'sharp'
import { isPersonalCoverSource } from './personalCoverSource'
import { streamAccess } from './streamAccess'
import { isDecoderStream } from './strmPlayback'
import { runtimePath } from './playbackHostFactory'

const maxBytes = 1280 * 1280 * 4 + 4

export async function encodePersonalCover(data: Buffer, thumbnail = false, note = false): Promise<Buffer | null> {
  if (!data.length) return null
  const side = note ? 1920 : 1280
  if (data.length < 4 || data.length > side * side * 4 + 4) throw new Error('取帧大小无效')
  const width = data.readUInt16BE(0)
  const height = data.readUInt16BE(2)
  if (!width || !height || width > side || height > side || data.length !== width * height * 4 + 4)
    throw new Error('取帧尺寸无效')
  const image = sharp(data.subarray(4), { raw: { width, height, channels: 4 } })
  if (thumbnail) image.resize(256, 256, { fit: 'inside', withoutEnlargement: true })
  return image.jpeg({ quality: note ? 94 : 85 }).toBuffer()
}

export async function capturePersonalCover(file: string, signal: AbortSignal, mode: 'file' | 'stream' = 'file'): Promise<Buffer | null> {
  signal.throwIfAborted()
  const stream = mode === 'stream'
  if (stream ? !isDecoderStream(file) : !isPersonalCoverSource(file)) throw new Error('无效的取帧来源')
  return streamAccess.onIdle(signal, active => stream
    ? streamAccess.run(file, 'background', active, () => capture(file, active, true))
    : capture(file, active, false))
}

async function capture(file: string, signal: AbortSignal, stream: boolean): Promise<Buffer | null> {
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    let settled = false
    let kill: (() => void) | undefined
    const finish = (data?: Buffer) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      kill?.()
      if (data) resolve(data)
      else reject(new Error('封面取帧失败'))
    }
    const abort = () => finish()
    const timeout = setTimeout(abort, 15000)
    signal.addEventListener('abort', abort, { once: true })
    try {
      if (process.platform === 'linux') {
        const child = spawn(runtimePath(), [stream ? '--personal-stream-cover' : '--personal-cover'], { stdio: ['pipe', 'pipe', 'ignore'] })
        kill = () => {
          if (child.exitCode === null) child.kill('SIGKILL')
        }
        const chunks: Buffer[] = []
        let length = 0
        child.stdout.on('data', (chunk: Buffer) => {
          length += chunk.length
          if (length > maxBytes) abort()
          else chunks.push(chunk)
        })
        child.once('error', abort)
        child.stdout.once('error', abort)
        child.stdin.once('error', abort)
        child.once('close', (code) => finish(code === 0 ? Buffer.concat(chunks) : undefined))
        child.stdin.end(file)
      } else {
        const child = utilityProcess.fork(
          path.join(app.getAppPath(), 'out/main/personalCoverHost.js'),
          [runtimePath(), stream ? 'streamCapture' : 'capture'],
          { serviceName: 'Javdex Cover', stdio: 'ignore' }
        )
        kill = () => {
          child.kill()
        }
        child.once('exit', abort)
        child.once('error', abort)
        child.once('message', (data: unknown) => {
          if (data === null) finish(Buffer.alloc(0))
          else if (data instanceof Uint8Array && data.byteLength <= maxBytes) finish(Buffer.from(data))
          else abort()
        })
        child.postMessage(file)
      }
    } catch {
      abort()
    }
  })
  signal.throwIfAborted()
  return encodePersonalCover(bytes)
}
