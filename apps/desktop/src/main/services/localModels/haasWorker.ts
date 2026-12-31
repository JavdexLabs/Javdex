import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { appendLocalModelDiagnostic, gpuDiagnosticFailure, gpuLoaderFailure, LocalModelProcessFailure,
  localModelProcessEnvironment, stopLocalModelProcess } from './processRunner'

interface HaasSegment { start?: number; end?: number; text: string }

function parseSegments(value: { stop?: unknown; segments?: unknown }): HaasSegment[] {
  const segments = value.segments
  if (value.stop !== 'complete' || !Array.isArray(segments) || segments.length > 1000
    || segments.some(segment => typeof segment?.text !== 'string')) {
    throw new Error('Haas 语音识别结果无效')
  }
  // A completed transcript can outlive a bad clock. Leave absent offsets
  // unset so the owner can bound the text by the actual speech region.
  const time = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
  return segments.map(({ text, start, end }) => ({ text, start: time(start), end: time(end) }))
}

const maxLineLength = 4 * 1024 * 1024
const pcmChunkBytes = 64 * 1024

export function createHaasWorker(executable: string, model: string, device: string, threads: string,
  runtimeEnv: NodeJS.ProcessEnv, launch: typeof spawn = spawn) {
  const child: ChildProcessWithoutNullStreams = launch(executable, ['worker', model, '--device', device, '--threads', threads, '--no-warmup'],
    { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...localModelProcessEnvironment(), ...runtimeEnv } })
  let diagnostic = '', buffer = '', sequence = 0
  let failure: Error | undefined, stopping = false, deviceFailure = false
  let started = false
  let pending: { id: string; finish: (error?: unknown, segments?: HaasSegment[]) => void } | undefined
  let resolveReady!: () => void, rejectReady!: (error: unknown) => void
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  // Eager startup can fail after the caller cancels waiting for ready.
  void ready.catch(() => {})
  const exited = new Promise<void>(resolve => child.once('close', (code: number | null) => {
    stopping = true; clearTimeout(startup)
    const error = failure ?? new LocalModelProcessFailure('speech', code, deviceFailure || gpuDiagnosticFailure(diagnostic) || gpuLoaderFailure(code))
    rejectReady(error); pending?.finish(error); resolve()
  }))
  function close(): Promise<void> {
    if (!stopping) { stopping = true; void stopLocalModelProcess(child) }
    return exited
  }
  function fail(error: Error): void { failure ??= error; void close() }
  const protocolError = () => new Error('Haas 常驻识别进程返回了无效消息')
  const startup = setTimeout(() => fail(new Error('Haas 常驻识别进程启动超时')), 120000)
  startup.unref()
  child.on('error', error => fail(new LocalModelProcessFailure('speech', null, (error as NodeJS.ErrnoException).code === 'ENOENT')))
  child.stdin.on('error', () => { void close() })
  child.stderr.setEncoding('utf8').on('data', (text: string) => { diagnostic = appendLocalModelDiagnostic(diagnostic, text) })
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    if (stopping) return
    const lines = (buffer + text).split('\n')
    buffer = lines.pop()!
    try {
      if (buffer.length > maxLineLength) throw protocolError()
      for (const line of lines) {
        if (line.length > maxLineLength) throw protocolError()
        const message = JSON.parse(line)
        if (message?.type === 'fatal') {
          // Let the child finish so its native error and exit status can be classified.
          deviceFailure = message.error?.option === 'device'
          diagnostic = appendLocalModelDiagnostic(diagnostic, String(message.error?.message ?? ''))
          continue
        }
        if (!started) {
          if (message?.type !== 'ready' || message.protocol !== 4 || message.version !== '0.12.0'
            || message.model?.name !== 'Haas-ja-v1.0' || message.model?.task !== 'recognition') throw protocolError()
          if (message.model.device !== device) throw new LocalModelProcessFailure('speech', null, device !== 'CPU')
          started = true; clearTimeout(startup); resolveReady()
          continue
        }
        const request = pending
        if (!request || request.id !== message?.id) throw protocolError()
        if (message.type === 'progress') continue
        if (message.type === 'end') request.finish(undefined, parseSegments(message))
        else if (message.type === 'cancelled') request.finish(new Error('Haas 识别已取消'))
        else if (message.type === 'error') {
          request.finish(new LocalModelProcessFailure('speech', null, message.error?.option === 'device' || gpuDiagnosticFailure(String(message.error?.message ?? ''))))
        } else throw protocolError()
      }
    } catch (error) { fail(error instanceof Error ? error : protocolError()) }
  })

  const send = (message: object): void => { child.stdin.write(JSON.stringify(message) + '\n') }
  async function transcribe(audio: Buffer, signal: AbortSignal): Promise<HaasSegment[]> {
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const abort = () => { reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      void ready.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
    signal.throwIfAborted()
    if (stopping) throw new LocalModelProcessFailure('speech', null)
    if (pending) throw new Error('Haas 常驻识别进程正在处理请求')
    return new Promise<HaasSegment[]>((resolve, reject) => {
      const id = String(++sequence)
      const timeout = setTimeout(() => fail(new Error('Haas 语音识别超时')), 240000)
      timeout.unref()
      let cancelTimeout: ReturnType<typeof setTimeout> | undefined
      const abort = (): void => {
        if (stopping) return
        send({ type: 'cancel', id })
        // Do not give the worker another request until the cancelled request
        // has returned a terminal reply or the old child has been reaped.
        cancelTimeout = setTimeout(() => { void close() }, 2000)
        cancelTimeout.unref()
      }
      pending = { id, finish(error, segments) {
        pending = undefined; clearTimeout(timeout); clearTimeout(cancelTimeout)
        signal.removeEventListener('abort', abort)
        if (signal.aborted) reject(signal.reason)
        else if (error !== undefined) reject(error)
        else resolve(segments!)
      } }
      signal.addEventListener('abort', abort, { once: true })
      for (let offset = 0, seq = 0; offset < audio.length; offset += pcmChunkBytes, seq++) {
        send({ type: 'chunk', id, seq, pcm: audio.subarray(offset, offset + pcmChunkBytes).toString('base64') })
      }
      send({ type: 'transcribe', id, sample_rate: 16000, timestamps: true })
    })
  }
  return { device, transcribe, close, exited, get usable() { return !stopping } }
}
