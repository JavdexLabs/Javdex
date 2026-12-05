import path from 'node:path'
import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { SubtitleFilesSnapshot, SubtitleOutput, SubtitleOutputs } from '@shared/desktop/subtitleTasks'
import type { PlaybackSource } from '../playbackSource'
import type { CatalogBackend } from '../../application/catalogBackend'
import { inspectManagedSubtitleAnchor } from '@library/scan/subtitleAnchor'
import { assertUniqueSubtitleStem, discoverSubtitleFiles, inspectSubtitleOutputs, subtitleOutputPath } from '@library/sidecarSubtitles'
import { MANAGE_SUBTITLE_MAX_BYTES } from '@shared/protocol/subtitles'
import { isStructuredError, structuredError } from '@shared/protocol/errors'

export interface SubtitleInspection {
  anchor?: string
  anchorRevision?: string
  files: SubtitleOutputs
}

export interface SubtitleStorage {
  inspect(source: PlaybackSource, signal?: AbortSignal): Promise<SubtitleInspection>
  publishRemote(source: PlaybackSource, output: SubtitleOutput, anchorRevision: string, content: string, replaceRevision?: string, signal?: AbortSignal): Promise<{ name: string }>
  readSaved(source: PlaybackSource, signal: AbortSignal, loaded?: ReadonlyMap<string, { revision: string }>): Promise<Array<{
    name: string; revision: string; content?: string | Uint8Array; file?: string; output?: SubtitleOutput; error?: string
  }>>
}

export function createSubtitleStorage(backend: CatalogBackend) {
  const input = (source: PlaybackSource) => ({ ...source.target, locatorRevision: source.revision })
  const mutation = () => ({ expectedVersions: {}, operationId: randomUUID() })
  const supportsVideoFiles = (): boolean => backend.supportsVideoSubtitleFiles?.() === true
  const hasRemoteFiles = (source: PlaybackSource): boolean => source.mode === 'strm' || supportsVideoFiles()
  const legacyPackage = (): ReturnType<typeof structuredError> => structuredError('UNSUPPORTED_CAPABILITY', '请更新服务端业务包以使用完整的字幕管理')
  async function localAnchor(source: PlaybackSource) {
    if (source.mode === 'local') return { file: source.locator, revision: undefined }
    const resource = await backend.queries.getResource(source.target)
    if (!resource) throw new Error('STRM 资源已不可用')
    const resolved = inspectManagedSubtitleAnchor(resource)
    await assertUniqueSubtitleStem(resolved.file)
    return resolved
  }
  async function inspect(source: PlaybackSource, signal?: AbortSignal): Promise<SubtitleInspection> {
    if (backend.mode === 'remote') {
      return backend.assets.inspectSubtitles(input(source), { signal })
    }
    const { file, revision } = await localAnchor(source)
    return { anchor: file, anchorRevision: revision, files: await inspectSubtitleOutputs(file) }
  }
  const playback: SubtitleStorage = {
    inspect,
    async publishRemote(source, output, anchorRevision, content, replaceRevision, signal) {
      if (!backend.assets.publishSubtitle) throw new Error('服务端尚未支持保存字幕')
      if (Buffer.byteLength(content) > MANAGE_SUBTITLE_MAX_BYTES) throw new Error('字幕超过服务端保存大小限制，请另存')
      return backend.assets.publishSubtitle({ ...input(source), output, content, anchorRevision, replaceRevision },
        { ...mutation(), signal })
    },
    async readSaved(source, signal, loaded) {
      if (backend.mode === 'local') {
        const { file } = await localAnchor(source)
        return (await discoverSubtitleFiles(file)).slice(0, 128).map(file => ({ name: path.basename(file), file, revision: file }))
      }
      const managed = await listManaged(source, signal)
      if (managed) {
        const { files } = managed
        const tracks: Awaited<ReturnType<SubtitleStorage['readSaved']>> = []
        let total = 0
        for (const file of files) {
          const output = (['bilingual', 'japanese'] as const).find(output => {
            const name = path.basename(subtitleOutputPath(source.mediaName || '', output)).toLowerCase()
            return file.name.toLowerCase() === name || file.name.toLowerCase() === name.replace(/\.ass$/, '.srt')
          })
          if (loaded?.get(file.name)?.revision === file.revision) {
            tracks.push({ ...file, output })
          } else if (!file.available || total >= 16 * 1024 * 1024) {
            tracks.push({ ...file, output, error: '字幕文件超出加载大小限制' })
          } else {
            try {
              const { body } = await backend.assets.readSubtitleFile({ ...input(source), name: file.name, revision: file.revision }, { signal })
              const content = Buffer.from(body, 'base64')
              if (content.length > MANAGE_SUBTITLE_MAX_BYTES) throw new Error('字幕文件超出大小限制')
              total += content.length
              tracks.push({ ...file, output, content })
            } catch {
              signal.throwIfAborted()
              tracks.push({ ...file, output, error: '字幕文件暂不可用' })
            }
          }
        }
        return tracks
      }
      const { files } = await inspectLegacy(source, signal)
      const tracks = []
      for (const output of ['bilingual', 'japanese'] as const) {
        const file = files[output]
        if (!file?.revision) continue
        if (loaded?.get(file.name)?.revision === file.revision) { tracks.push({ ...file, revision: file.revision, output }); continue }
        const { content } = await backend.assets.readSubtitle({ ...input(source), output, revision: file.revision }, { signal })
        if (Buffer.byteLength(content) > MANAGE_SUBTITLE_MAX_BYTES) throw new Error('字幕文件超出大小限制')
        tracks.push({ ...file, revision: file.revision, content, output })
      }
      return tracks
    }
  }
  async function listManaged(source: PlaybackSource, signal?: AbortSignal) {
    if (!hasRemoteFiles(source)) return null
    try { return await backend.assets.listSubtitleFiles(input(source), { signal }) }
    catch (error) {
      // Older STRM packages may only expose the AI sidecar operations.
      if (!supportsVideoFiles() && isStructuredError(error) && error.code === 'UNSUPPORTED_CAPABILITY') return null
      throw error
    }
  }
  async function inspectLegacy(source: PlaybackSource, signal?: AbortSignal): Promise<Pick<SubtitleInspection, 'files'>> {
    try { return await inspect(source, signal) }
    catch (error) {
      if (isStructuredError(error) && error.code === 'UNSUPPORTED_CAPABILITY') return { files: {} }
      throw error
    }
  }
  return {
    ...playback,
    async localSubtitleAnchor(source: PlaybackSource): Promise<string> {
      return (await localAnchor(source)).file
    },
    async listRemoteFiles(source: PlaybackSource): Promise<SubtitleFilesSnapshot> {
      const managed = await listManaged(source)
      if (!managed) {
        const { files } = await inspectLegacy(source)
        return { serverSide: true, readOnly: true, error: null, files: Object.values(files).map(file => ({
          path: file.name, name: file.name, source: 'directory', available: Boolean(file.revision), error: null
        })) }
      }
      return { serverSide: true, error: null, files: managed.files.map(file => ({
        path: file.name, name: file.name, source: 'directory', deleteRevision: file.revision, available: file.available,
        error: file.available ? null : '文件不可读取或超过 4 MiB'
      })) }
    },
    async associateRemoteFiles(source: PlaybackSource, filenames: string[], validate: () => Promise<void>): Promise<void> {
      const files = [...new Set(filenames)]
      if (files.length > 128) throw new Error('每次最多关联 128 个字幕文件')
      for (const filename of files) {
        const stat = await fs.stat(filename)
        if (!stat.isFile() || !stat.size || stat.size > MANAGE_SUBTITLE_MAX_BYTES || !/\.(srt|ass)$/i.test(filename)) {
          throw new Error(`${path.basename(filename)}：仅支持 4 MiB 以内的 SRT / ASS 字幕`)
        }
      }
      const managed = await listManaged(source)
      if (!managed) throw legacyPackage()
      const { anchorRevision } = managed
      let attached = 0
      try {
        for (const filename of files) {
          await validate()
          const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
          let content: Buffer
          try {
            const stat = await handle.stat()
            if (!stat.isFile() || !stat.size || stat.size > MANAGE_SUBTITLE_MAX_BYTES) throw new Error('所选字幕已变化，请重新选择')
            content = Buffer.alloc(stat.size)
            let offset = 0
            while (offset < content.length) {
              const { bytesRead } = await handle.read(content, offset, content.length - offset, offset)
              if (!bytesRead) break
              offset += bytesRead
            }
            const current = await handle.stat()
            if (offset !== content.length || stat.size !== current.size || stat.mtimeMs !== current.mtimeMs || stat.ctimeMs !== current.ctimeMs) {
              throw new Error('字幕文件已变化，请重新选择')
            }
          } finally { await handle.close() }
          await validate()
          await backend.assets.attachSubtitleFile({ ...input(source), anchorRevision, name: path.basename(filename),
            body: content.toString('base64') }, mutation())
          attached++
        }
      } catch (error) {
        if (attached) throw new Error(`已关联 ${attached} 个字幕文件。其余文件未全部关联：${error instanceof Error ? error.message : '请刷新列表后重试'}`)
        throw error
      }
    },
    async removeRemoteFile(source: PlaybackSource, name: string, revision: string): Promise<void> {
      await backend.assets.deleteSubtitleFile({ ...input(source), name, revision }, mutation())
    }
  }
}
