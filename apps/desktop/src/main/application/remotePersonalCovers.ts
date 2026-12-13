import type { ManageOperationInput, PersonalCoverTarget } from '@shared/manage/inputs'
import { canPickCover } from '@shared/desktop/playback'
import { PAGE_SIZE_MAX } from '@shared/protocol/limits'
import type { PersonalCoverCommand } from '@shared/mediaLibraryTypes'
import { createCoverWorker, type CoverHost } from '@library/catalog/personalCoverWorker'
import { isCoverPlaybackHandle } from '../player/personalCoverSource'
import type { CatalogBackend } from './catalogBackend'
import { ipcMutation } from './mutationContext'
import { uploadCatalogImage } from './remoteCatalogImage'

export function createRemotePersonalCoverQueue(backend: CatalogBackend, host: CoverHost) {
  let stopped = false
  let discovering: AbortController | undefined
  const cancelled = new Set<number>()
  const session = () => backend.session()
  const ready = () => !stopped && session().state === 'available' && !session().frozen
  const createWorker = () =>
    createCoverWorker<PersonalCoverTarget>({
      busy: host.busy,
      changed: host.changed,
      async fill({ controller: { signal } }, { target, automatic }) {
        const { generation, revision, ...resource } = target
        const connection = session().generation
        const check = () => {
          signal.throwIfAborted()
          if (!ready() || session().generation !== connection) throw new Error('资料库连接已变化')
        }
        const finish = (source: ManageOperationInput<'libraries.fillCover'>['source']) => {
          check()
          return backend.libraries.fillCover(
            { ...resource, automatic, source },
            { ...ipcMutation(undefined, { V: { generation, revision } }), signal }
          )
        }
        const result = await finish({ kind: 'prepare' })
        if (result === 'saved') return null
        if (result !== 'capture') return '影片、来源或执行设备已变化'
        check()
        const { libraryId, videoId, resourceId, locatorRevision } = resource
        const row = await backend.queries.getResource({ libraryId, videoId, resourceId }, { signal })
        check()
        if (!row || row.library_id !== libraryId || row.video_id !== videoId || row.id !== resourceId ||
            row.locatorRevision !== locatorRevision || !canPickCover(row)) return '影片或来源已变化'
        let image: Buffer | null
        if (row.kind === 'local') {
          let interrupted = false
          const { playbackHandle } = await backend.assets.grantPlayback(resource, {
            signal, sessionBound: true, onReadError: () => { interrupted = true }
          })
          try {
            check()
            if (!isCoverPlaybackHandle(playbackHandle)) throw new Error('取帧需要本机播放代理')
            image = await host.capture(playbackHandle, signal, 'file')
          } finally {
            backend.releasePlayback?.(playbackHandle)
          }
          if (interrupted) throw new Error('读取影片中断')
        } else {
          // As in playback, STRM and direct video links are opened by the desktop.
          image = await host.capture(row.locator, signal, 'stream')
        }
        check()
        if (!image) {
          await finish({ kind: 'skip' })
          return '未能读取视频帧，或当前视频格式不支持截帧'
        }
        const ref = await uploadCatalogImage(backend, 'videoCover', image)
        if (ref.kind !== 'upload') throw new Error('封面上传失败')
        return (await finish(ref)) === 'saved' ? null : '影片、来源或执行设备已变化'
      }
    })
  let worker = createWorker()

  async function targets(libraryId?: number, signal?: AbortSignal) {
    const rows: PersonalCoverTarget[] = []
    const current = worker
    for (;;) {
      const last = rows.at(-1)?.videoId ?? 0
      const page = await backend.libraries.coverTargets({ libraryId, afterVideoId: last }, { signal })
      if (!ready() || current !== worker) throw new Error('资料库连接已变化')
      if (
        page.some(
          (row, i) =>
            row.videoId <= (page[i - 1]?.videoId ?? last) || (libraryId && row.libraryId !== libraryId)
        )
      )
        throw new Error('补图范围已变化')
      rows.push(...page)
      if (page.length < PAGE_SIZE_MAX) return rows
    }
  }
  async function discover() {
    if (!ready() || discovering || worker.busy() || host.busy()) return
    const controller = new AbortController()
    discovering = controller
    try {
      const pending = await targets(undefined, controller.signal)
      if (controller.signal.aborted || worker.busy()) return
      for (const row of pending) {
        if (!cancelled.has(row.videoId)) worker.enqueue(row.libraryId, [row], true)
      }
    } catch {
      // A disconnected client cannot acknowledge work. Retry after reconnect or the next check.
    } finally {
      if (discovering === controller) discovering = undefined
    }
  }
  const unsubscribe = backend.onSessionChanged?.(() => {
    discovering?.abort()
    discovering = undefined
    const old = worker
    worker = createWorker()
    cancelled.clear()
    void old.stop().then(discover)
  })
  const timer = setInterval(() => void discover(), 30_000).unref()
  void discover()
  return {
    async command(input: PersonalCoverCommand) {
      const current = worker
      if (input.action === 'cancel') for (const id of current.activeIds(input.libraryId)) cancelled.add(id)
      if (input.action === 'preview') {
        if (!ready()) throw new Error('请先连接远程资料库')
        const rows = await targets(input.libraryId)
        return current.command(input, () => rows)
      }
      return current.command(input)
    },
    async stop() {
      stopped = true
      discovering?.abort()
      clearInterval(timer)
      unsubscribe?.()
      await worker.stop()
    }
  }
}
