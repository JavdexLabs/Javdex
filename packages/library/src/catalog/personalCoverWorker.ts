import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { PersonalCoverCommand, PersonalCoverProgress } from '@shared/mediaLibraryTypes'

export interface Task<Target> {
  target: Target
  automatic: boolean
  checkSidecars: boolean
}
export interface Batch<Target> {
  libraryId: number
  progress: PersonalCoverProgress
  jobs: Map<number, Task<Target>>
  controller: AbortController
}
function empty(total = 0): PersonalCoverProgress {
  return { running: false, total, saved: 0, skipped: 0, failed: 0, cancelled: false }
}

export interface CoverHost {
  capture(path: string, signal: AbortSignal): Promise<Buffer | null>
  busy(): boolean
  changed(libraryId: number): void
}

export function createCoverWorker<Target extends { videoId: number }>(host: {
  busy(): boolean
  changed(id: number): void
  fill(batch: Batch<Target>, task: Task<Target>): Promise<string | null>
}) {
  const batches = new Map<number, Batch<Target>>()
  // Keep at most one expiring preview per library, even if its panel is closed.
  const previews = new Map<number, { token: string; rows: Target[]; expiry: NodeJS.Timeout }>()
  function clearPreview(id: number) {
    clearTimeout(previews.get(id)?.expiry)
    previews.delete(id)
  }
  let stopped = false
  let worker: Promise<void> | undefined
  async function drain() {
    while (!stopped) {
      const batch = Array.from(batches.values()).find((b) => b.progress.running)
      if (!batch) break
      const { jobs, progress, controller } = batch
      if (controller.signal.aborted || !jobs.size) {
        jobs.clear()
        progress.running = false
        progress.cancelled = controller.signal.aborted
        if ((progress.saved || progress.skipped) && !stopped) host.changed(batch.libraryId)
        continue
      }
      if (host.busy()) {
        await delay(350)
        continue
      }
      const task = jobs.values().next().value!
      try {
        const reason = await host.fill(batch, task)
        if (reason === null) {
          progress.saved++
          if (progress.saved % 25 === 0) host.changed(batch.libraryId)
        } else if (!controller.signal.aborted) {
          progress.skipped++
          progress.message = reason
        }
      } catch {
        if (!controller.signal.aborted) {
          progress.failed++
          progress.message = '文件不可读、取帧组件不可用或写入失败'
        }
      }
      jobs.delete(task.target.videoId)
      await delay(0)
    }
  }

  function enqueue(libraryId: number, rows: Target[], automatic: boolean, checkSidecars: boolean) {
    let batch = batches.get(libraryId)
    if (!batch?.progress.running) {
      batch = {
        libraryId,
        progress: { ...empty(), running: true },
        jobs: new Map(),
        controller: new AbortController()
      }
      batches.set(libraryId, batch)
    }
    for (const target of rows) {
      if (batch.jobs.has(target.videoId)) continue
      batch.jobs.set(target.videoId, { target, automatic, checkSidecars })
      batch.progress.total++
    }
    if (!worker)
      worker = Promise.resolve()
        .then(drain)
        .finally(() => {
          worker = undefined
        })
    return { ...batch.progress }
  }

  return {
    busy: () => !!worker,
    enqueue,
    activeIds: (id: number) => Array.from(batches.get(id)?.jobs.keys() ?? []),
    command(
      { libraryId: id, action, token }: PersonalCoverCommand,
      rows?: () => Target[]
    ): PersonalCoverProgress {
      if (stopped) throw new Error('请选择启用的个人拍摄库')
      const active = batches.get(id)
      if (action === 'status') return { ...(active?.progress ?? empty()) }
      if (action === 'cancel') {
        if (active?.progress.running) active.controller.abort()
        clearPreview(id)
        return { ...(active?.progress ?? empty()) }
      }
      if (active?.progress.running) throw new Error('当前库正在补齐封面')
      if (action === 'preview') {
        if (!rows) throw new Error('无法预览补齐范围')
        clearPreview(id)
        const preview = {
          rows: rows(),
          token: randomUUID(),
          expiry: setTimeout(() => previews.delete(id), 120000).unref()
        }
        previews.set(id, preview)
        return { ...empty(preview.rows.length), token: preview.token }
      }
      const preview = previews.get(id)
      if (!preview || preview.token !== token) throw new Error('请重新预览补齐范围')
      clearPreview(id)
      return enqueue(id, preview.rows, false, true)
    },
    async stop() {
      stopped = true
      for (const batch of batches.values()) batch.controller.abort()
      await worker
      for (const id of previews.keys()) clearPreview(id)
      batches.clear()
    }
  }
}
