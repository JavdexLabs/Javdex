import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { haasPcmSeconds, haasSpeechRegions, haasVadOptions, readMonoPcm } from './haasAudio'
import { createHaasWorker } from './haasWorker'
import { LocalModelProcessFailure, runLocalModelProcess } from './processRunner'
import type { AiRuntimePaths } from './runtimeInstaller'
import { reserveLocalGpu, type LocalRuntimeAcceleration } from './runtimeAcceleration'

interface SpeechDevice { name: string; description: string; kind: string; memory_free: number }
type Report = LocalRuntimeAcceleration['status']
interface HaasSegment { start: number; end: number; text: string; speechEnd?: number }
export type RecognizeHaas = (wav: string, signal: AbortSignal) => Promise<HaasSegment[]>

export function createHaasRecognizer(paths: AiRuntimePaths, run = runLocalModelProcess, startWorker = createHaasWorker) {
  if (!paths.haas) throw new Error('Haas 语音运行环境不可用')
  const { executable, model, vad, backend, loaderDirectory } = paths.haas
  const threads = String(Math.max(1, Math.min(6, Math.floor(os.availableParallelism() / 2))))
  const searchPath = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1]
  const runtimeEnv = loaderDirectory ? { PATH: [loaderDirectory, searchPath].filter(Boolean).join(path.delimiter) } : {}
  const backendName = backend === 'metal' ? 'Metal' : 'Vulkan'
  const acceleration = paths.acceleration, policy = acceleration?.policy
  let devices: SpeechDevice[] | undefined
  let cpuReason: string | undefined
  let worker: ReturnType<typeof createHaasWorker> | undefined, gpuName: string | undefined
  let tail: Promise<unknown> = Promise.resolve()
  const shutdown = new AbortController()

  async function getWorker(signal: AbortSignal): Promise<ReturnType<typeof createHaasWorker>> {
    if (worker?.usable) return worker
    await worker?.close()
    signal.throwIfAborted()
    if (!cpuReason && backend !== 'cpu' && acceleration && policy && policy.mode !== 'cpu') {
      if (!devices) {
        try {
          const output = JSON.parse(await run(executable, ['devices', '--json'], { signal, timeoutMs: 15000, maxBytes: 65536, runtimeEnv }))
          if (!Array.isArray(output.devices)) throw new Error('无效的 Haas 计算设备列表')
          devices = output.devices.filter((device: SpeechDevice) => typeof device?.name === 'string' && (backend === 'metal' || /^Vulkan\d+$/.test(device.name))
            && ['gpu', 'igpu'].includes(device.kind) && typeof device.description === 'string' && Number.isFinite(device.memory_free)
            && !/llvmpipe|lavapipe|swiftshader|software|virtual/i.test(device.description))
        } catch {
          signal.throwIfAborted()
          cpuReason = `Haas 无法检测 ${backendName} 设备，已使用 CPU`
        }
      }
      const requested = policy.mode === 'gpu' ? acceleration.devices.find(device => device.id === policy.device) : undefined
      const matches = requested && devices?.filter(device => device.description === requested.name)
      const device = policy.mode === 'gpu' ? (matches?.length === 1 ? matches[0] : undefined)
        : devices?.find(device => device.kind === 'gpu') ?? devices?.[0]
      if (!device) cpuReason ??= `Haas 无可用的 ${backendName} 设备，已使用 CPU`
      else if (backend === 'metal') {
        gpuName = device.description
        return worker = startWorker(executable, model, device.name, threads, runtimeEnv)
      }
      else {
        const index = Number(device.name.slice('Vulkan'.length))
        const reservation = await reserveLocalGpu(model, 'recognition', { id: device.name, index, name: device.description, backend: 'vulkan',
          memoryMiB: Math.floor(device.memory_free / 1024 ** 2), integrated: device.kind === 'igpu' })
        if (!reservation) cpuReason = 'Haas 显存预算不足，已使用 CPU'
        else {
          try {
            signal.throwIfAborted()
            // The pinned Windows NVIDIA backend otherwise uploads the model
            // through CPU-mapped VRAM and can stall D3D11 texture presentation.
            const staged = device.kind === 'gpu' && /\bNVIDIA\b/i.test(device.description)
            worker = startWorker(executable, model, device.name, threads,
              staged ? { ...runtimeEnv, GGML_VK_DISABLE_HOST_VISIBLE_VIDMEM: '1' } : runtimeEnv)
            gpuName = device.description
            void worker.exited.then(reservation.release)
            return worker
          } catch (cause) {
            reservation.release()
            throw cause
          }
        }
      }
    }
    signal.throwIfAborted()
    gpuName = undefined
    return worker = startWorker(executable, model, 'CPU', threads, runtimeEnv)
  }

  async function recognize(wav: string, signal: AbortSignal, useVad: boolean, report: Report): Promise<HaasSegment[]> {
    signal.throwIfAborted()
    const pcm = readMonoPcm(await fs.readFile(wav, { signal }))
    if (!pcm.length) return []
    const regions = useVad
      ? haasSpeechRegions(await run(executable, ['vad', vad, '--format', 'json', '--device', 'CPU', '--threads', '1',
        ...haasVadOptions, wav], { signal, timeoutMs: 45000, maxBytes: 65536, runtimeEnv }), pcm)
      : [{ offset: 0, audio: pcm }]
    if (!regions.length) return []
    const transcribe = async (owner: ReturnType<typeof createHaasWorker>): Promise<HaasSegment[]> => {
      const segments: HaasSegment[] = []
      for (const { offset, audio } of regions) {
        const duration = haasPcmSeconds(audio)
        for (const { start, end, text } of await owner.transcribe(audio, signal)) {
          if (start != null && end != null && end > start && start < duration) {
            segments.push({ start: offset + start, end: offset + Math.min(end, duration), text })
          } else {
            // Retain usable anchors. Distinguish a VAD bound from a true
            // end timestamp so adjacent untimed lines can share the region.
            const from = start != null && start <= duration ? start : 0
            const until = end != null && end > from ? Math.min(end, duration) : duration
            segments.push({ start: offset + from, end: offset + from, speechEnd: offset + until, text })
          }
        }
      }
      signal.throwIfAborted()
      report?.('recognition', owner.device === 'CPU' ? { backend: 'cpu', reason: cpuReason } : { backend, device: gpuName })
      return segments
    }
    const owner = await getWorker(signal)
    try { return await transcribe(owner) }
    catch (cause) {
      if (signal.aborted || owner.device === 'CPU' || !(cause instanceof LocalModelProcessFailure) || !cause.gpuFailure) throw cause
      cpuReason = `Haas ${backendName} 运行失败，已使用 CPU`
      await owner.close()
      return transcribe(await getWorker(signal))
    }
  }
  return {
    recognize(wav: string, signal: AbortSignal, useVad = true, report: Report = acceleration?.status): Promise<HaasSegment[]> {
      const current = tail.then(() => recognize(wav, AbortSignal.any([signal, shutdown.signal]), useVad, report))
      tail = current.catch(() => {})
      return current
    },
    async close(): Promise<void> {
      shutdown.abort()
      await worker?.close()
      await tail
    }
  }
}
