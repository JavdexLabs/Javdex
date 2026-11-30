import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { BatchProgress } from '@shared/batchScrapeTypes'
import type { PersistedBatchScrapeJob } from './batchScrapeJobStore'
import type { BatchScrapeCheckpointPort } from './batchScrapeCheckpointPort'
import { CheckpointedSequentialBatchQueue } from './checkpointedSequentialBatchQueue'

type Target = { id: number; code: string }
type Request = { fields: string[]; labels: string[] }

function createMemoryCheckpoints(): BatchScrapeCheckpointPort & {
  jobs: PersistedBatchScrapeJob[]
} {
  let job: PersistedBatchScrapeJob | null = null
  const jobs: PersistedBatchScrapeJob[] = []
  const port: BatchScrapeCheckpointPort & { jobs: PersistedBatchScrapeJob[] } = {
    jobs,
    load: () => job,
    create: (kind, request, targets, getLabel, catalogKey = 'local') => {
      job = {
        jobId: 'job-1',
        kind,
        request: request as PersistedBatchScrapeJob['request'],
        targets: targets.map((target) => ({ id: target.id, label: getLabel(target) })),
        nextIndex: 0,
        success: 0,
        pending: 0,
        failed: 0,
        logs: [],
        total: targets.length,
        status: 'running',
        updatedAt: '2026-01-01T00:00:00.000Z',
        catalogKey
      }
      jobs.push(structuredClone(job))
      return job
    },
    persist: (current, progress, nextIndex, status = 'running') => {
      job = {
        ...current,
        nextIndex,
        success: progress.success,
        pending: progress.pending,
        failed: progress.failed,
        logs: progress.logs,
        status,
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
      jobs.push(structuredClone(job))
    },
    markPaused: (current, progress) => {
      job = {
        ...current,
        nextIndex: progress.current,
        success: progress.success,
        pending: progress.pending,
        failed: progress.failed,
        logs: progress.logs,
        status: 'paused',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
      jobs.push(structuredClone(job))
    },
    finish: () => {
      job = null
    },
    discard: () => {
      job = null
    },
    toProgress: (current) => ({
      total: current.total,
      current: current.nextIndex,
      success: current.success,
      pending: current.pending,
      failed: current.failed,
      currentCode: null,
      status: current.status === 'paused' ? 'paused' : 'running',
      logs: current.logs
    }),
    restoreTargets: (current, buildTarget) => current.targets.map((item) => buildTarget(item)),
    assertActressRecoverable: (current) => current
  }
  return port
}

describe('CheckpointedSequentialBatchQueue', () => {
  it('rejects resuming a checkpoint created for another catalog', async () => {
    const checkpoints = createMemoryCheckpoints()
    checkpoints.create(
      'video',
      { fields: ['title'] } as never,
      [{ id: 1, code: 'REMOTE-001' }],
      (target) => target.code,
      'remote:server-a:catalog-a'
    )
    const queue = new CheckpointedSequentialBatchQueue<Target, Request>(
      {
        kind: 'video',
        missingResumeError: 'missing',
        invalidRunPlanError: 'invalid',
        resolveTargets: () => [],
        labelOf: (target) => target.code,
        restoreTarget: (item) => ({ id: item.id, code: item.label }),
        planRun: () => null
      },
      undefined,
      'remote:server-b:catalog-b'
    )
    queue.setCheckpointPort(checkpoints)
    await assert.rejects(queue.resume(), /其他资料库/)
  })

  it('persists checkpoints, pauses, and resumes from the next index', async () => {
    const checkpoints = createMemoryCheckpoints()
    const processed: string[] = []
    let queueRef: CheckpointedSequentialBatchQueue<Target, Request> | null = null

    const queue = new CheckpointedSequentialBatchQueue<Target, Request>({
      kind: 'video',
      missingResumeError: '没有可继续的影片批量任务',
      invalidRunPlanError: '请选择更新字段',
      resolveTargets: (request) =>
        request.labels.map((code, index) => ({ id: index + 1, code })),
      labelOf: (target) => target.code,
      restoreTarget: (item) => ({ id: item.id, code: item.label }),
      planRun: (job, _targets, _helpers) => {
        const request = job.request as unknown as Request
        if (request.fields.length === 0) return null
        return {
          resumeMessage: 'resume',
          startMessage: (total) => `start ${total}`,
          pausedMessage: 'paused',
          cancelledMessage: 'cancelled',
          doneMessage: (progress: BatchProgress) => `done ${progress.success}`,
          getCode: (target) => target.code,
          runTarget: async (target) => {
            processed.push(target.code)
            if (target.code === 'A') queueRef?.pause()
            return { status: 'success', level: 'success', message: 'ok' }
          },
          exceptionMessage: () => 'error'
        }
      }
    })
    queueRef = queue
    queue.setCheckpointPort(checkpoints)

    await queue.start({ fields: ['title'], labels: ['A', 'B', 'C'] })
    assert.equal(queue.isPaused(), true)
    assert.deepEqual(processed, ['A'])
    assert.equal(checkpoints.load()?.nextIndex, 1)
    assert.equal(checkpoints.load()?.status, 'paused')

    await queue.resume()
    assert.deepEqual(processed, ['A', 'B', 'C'])
    assert.equal(queue.isRunning(), false)
    assert.equal(checkpoints.load(), null)
  })

  it('discards a paused job without running', async () => {
    const checkpoints = createMemoryCheckpoints()
    const queue = new CheckpointedSequentialBatchQueue<Target, Request>({
      kind: 'video',
      missingResumeError: '没有可继续的影片批量任务',
      invalidRunPlanError: '请选择更新字段',
      resolveTargets: (request) =>
        request.labels.map((code, index) => ({ id: index + 1, code })),
      labelOf: (target) => target.code,
      restoreTarget: (item) => ({ id: item.id, code: item.label }),
      planRun: () => ({
        resumeMessage: 'resume',
        startMessage: () => 'start',
        pausedMessage: 'paused',
        cancelledMessage: 'cancelled',
        doneMessage: () => 'done',
        getCode: (target) => target.code,
        runTarget: async () => {
          queue.pause()
          return { status: 'success', level: 'success', message: 'ok' }
        },
        exceptionMessage: () => 'error'
      })
    })
    queue.setCheckpointPort(checkpoints)

    await queue.start({ fields: ['title'], labels: ['A', 'B'] })
    assert.equal(queue.isPaused(), true)

    queue.discard()
    assert.equal(checkpoints.load(), null)
    assert.equal(queue.isPaused(), false)
  })

  it('stops processing on discard, surfaces checkpoint cleanup failure and allows retry', async (t) => {
    const checkpoints = createMemoryCheckpoints()
    const failedDiscard = t.mock.method(checkpoints, 'discard', () => {
      throw new Error('无法删除检查点')
    })
    const processed: string[] = []
    const events: BatchProgress[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const queue = new CheckpointedSequentialBatchQueue<Target, Request>({
      kind: 'video',
      missingResumeError: '没有可继续的影片批量任务',
      invalidRunPlanError: '请选择更新字段',
      resolveTargets: (request) =>
        request.labels.map((code, index) => ({ id: index + 1, code })),
      labelOf: (target) => target.code,
      restoreTarget: (item) => ({ id: item.id, code: item.label }),
      planRun: () => ({
        resumeMessage: 'resume',
        startMessage: () => 'start',
        pausedMessage: 'paused',
        cancelledMessage: 'cancelled',
        doneMessage: () => 'done',
        getCode: (target) => target.code,
        runTarget: async (target) => {
          processed.push(target.code)
          if (target.code === 'A') await gate
          return { status: 'success', level: 'success', message: 'ok' }
        },
        exceptionMessage: () => 'error'
      })
    })
    queue.setCheckpointPort(checkpoints)
    queue.setListener((progress) => events.push(progress))

    const started = queue.start({ fields: ['title'], labels: ['A', 'B'] })
    const rejected = assert.rejects(started, /无法删除检查点/)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(queue.isRunning(), true)
    queue.discard()
    assert.equal(queue.getProgress().requestedAction, 'discard')
    release()
    await rejected

    assert.deepEqual(processed, ['A'])
    assert.ok(events.every((progress) => progress.status !== 'cancelled'))
    assert.equal(events.at(-1)?.status, 'paused')
    assert.match(events.at(-1)?.discardError ?? '', /无法删除检查点/)
    assert.equal(checkpoints.load()?.nextIndex, 1)
    failedDiscard.mock.restore()
    queue.discard()
    assert.equal(checkpoints.load(), null)
  })

  it('recycles the scrape browser after each configured target interval', async () => {
    const checkpoints = createMemoryCheckpoints()
    const processed: number[] = []
    const browserClosedAt: number[] = []
    const labels = Array.from({ length: 101 }, (_, index) => `V-${index + 1}`)
    const queue = new CheckpointedSequentialBatchQueue<Target, Request>(
      {
        kind: 'video',
        missingResumeError: '没有可继续的影片批量任务',
        invalidRunPlanError: '请选择更新字段',
        resolveTargets: (request) =>
          request.labels.map((code, index) => ({ id: index + 1, code })),
        labelOf: (target) => target.code,
        restoreTarget: (item) => ({ id: item.id, code: item.label }),
        planRun: () => ({
          resumeMessage: 'resume',
          startMessage: () => 'start',
          pausedMessage: 'paused',
          cancelledMessage: 'cancelled',
          doneMessage: () => 'done',
          getCode: (target) => target.code,
          browserRecycleInterval: 50,
          runTarget: async (target) => {
            processed.push(target.id)
            return { status: 'success', level: 'success', message: 'ok' }
          },
          exceptionMessage: () => 'error'
        })
      },
      () => browserClosedAt.push(processed.length)
    )
    queue.setCheckpointPort(checkpoints)

    await queue.start({ fields: ['title'], labels })

    assert.deepEqual(browserClosedAt, [50, 100, 101])
  })

  it('awaits async target resolution before creating the checkpoint', async () => {
    const checkpoints = createMemoryCheckpoints()
    const processed: string[] = []
    const queue = new CheckpointedSequentialBatchQueue<Target, Request>({
      kind: 'video',
      missingResumeError: '没有可继续的影片批量任务',
      invalidRunPlanError: '请选择更新字段',
      resolveTargets: async (request) => {
        await Promise.resolve()
        return request.labels.map((code, index) => ({ id: index + 1, code }))
      },
      labelOf: (target) => target.code,
      restoreTarget: (item) => ({ id: item.id, code: item.label }),
      planRun: () => ({
        resumeMessage: 'resume',
        startMessage: () => 'start',
        pausedMessage: 'paused',
        cancelledMessage: 'cancelled',
        doneMessage: () => 'done',
        getCode: (target) => target.code,
        runTarget: async (target) => {
          processed.push(target.code)
          return { status: 'success', level: 'success', message: 'ok' }
        },
        exceptionMessage: () => 'error'
      })
    })
    queue.setCheckpointPort(checkpoints)
    await queue.start({ fields: ['title'], labels: ['A', 'B'] })
    assert.deepEqual(processed, ['A', 'B'])
  })

  it('rejects an invalid run plan without leaving a resumable checkpoint', async () => {
    const checkpoints = createMemoryCheckpoints()
    const queue = new CheckpointedSequentialBatchQueue<Target, Request>({
      kind: 'video',
      missingResumeError: '没有可继续的影片批量任务',
      invalidRunPlanError: '请选择更新字段',
      resolveTargets: (request) =>
        request.labels.map((code, index) => ({ id: index + 1, code })),
      labelOf: (target) => target.code,
      restoreTarget: (item) => ({ id: item.id, code: item.label }),
      planRun: () => null
    })
    queue.setCheckpointPort(checkpoints)

    await assert.rejects(
      queue.start({ fields: [], labels: ['A'] }),
      /请选择更新字段/
    )
    assert.equal(checkpoints.load(), null)
    assert.equal(queue.isRunning(), false)
    assert.equal(queue.isPaused(), false)
  })

  it('discards a corrupt checkpoint when run planning throws', async () => {
    const checkpoints = createMemoryCheckpoints()
    const queue = new CheckpointedSequentialBatchQueue<Target, Request>({
      kind: 'video',
      missingResumeError: '没有可继续的影片批量任务',
      invalidRunPlanError: '请选择更新字段',
      resolveTargets: (request) =>
        request.labels.map((code, index) => ({ id: index + 1, code })),
      labelOf: (target) => target.code,
      restoreTarget: (item) => ({ id: item.id, code: item.label }),
      planRun: () => {
        throw new Error('任务请求已损坏')
      }
    })
    queue.setCheckpointPort(checkpoints)

    await assert.rejects(
      queue.start({ fields: ['title'], labels: ['A'] }),
      /任务请求已损坏/
    )
    assert.equal(checkpoints.load(), null)
    assert.equal(queue.isPaused(), false)
  })
})
