import path from 'node:path'
import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { SubtitleAssociationResult, SubtitleFilesSnapshot, SubtitleOutput, SubtitleOutputs } from '@shared/desktop/subtitleTasks'
import type { PlaybackSource } from '../playbackSource'
import type { CatalogBackend } from '../../application/catalogBackend'
import { inspectManagedMediaAnchor } from '@library/scan/managedMediaAnchor'
import { assertUniqueSubtitleStem, discoverSubtitleFiles, inspectSubtitleOutputs, subtitleOutputPath } from '@library/sidecarSubtitles'
import { MANAGE_SUBTITLE_MAX_BYTES } from '@shared/protocol/subtitles'
import { isStructuredError, structuredError } from '@shared/protocol/errors'

function saveError(error: unknown) {
  if (!isStructuredError(error) || error.code === 'CONNECTION_UNAVAILABLE') {
    return structuredError('RECOVERY_REQUIRED', '保存结果待核对，请恢复原共享后用相同内容重试')
  }
  return error
}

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
    const resolved = inspectManagedMediaAnchor(resource)
    await assertUniqueSubtitleStem(resolved.file)
    return { file: resolved.file, revision: resolved.revision }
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
      try {
        return await backend.assets.publishSubtitle({ ...input(source), output, content, anchorRevision, replaceRevision },
          { ...mutation(), signal })
      } catch (error) { throw saveError(error) }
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
              const content = await readManaged(source, file.name, file.revision, signal)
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
  async function readManaged(source: PlaybackSource, name: string, revision: string, signal?: AbortSignal) {
    const { body } = await backend.assets.readSubtitleFile({ ...input(source), name, revision }, { signal })
    const content = Buffer.from(body, 'base64')
    if (content.length > MANAGE_SUBTITLE_MAX_BYTES) throw new Error('字幕文件超出大小限制')
    return content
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
  async function attachRemote(source: PlaybackSource, anchorRevision: string, name: string, bytes: Buffer) {
    try {
      return await backend.assets.attachSubtitleFile({ ...input(source), anchorRevision, name, body: bytes.toString('base64') }, mutation())
    } catch (error) { throw saveError(error) }
  }
  return {
    ...playback,
    localAnchor,
    listManaged,
    readManaged,
    attachRemote,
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
    async associateRemoteFiles(source: PlaybackSource, filenames: string[], validate: () => Promise<void>): Promise<SubtitleAssociationResult[]> {
      const files = [...new Set(filenames)]
      if (files.length > 128) throw new Error('每次最多关联 128 个字幕文件')
      let managed
      try { managed = await listManaged(source) }
      catch (error) {
        const message = isStructuredError(error) ? error.message : '无法检查影片目录，请恢复连接后重试'
        return files.map(file => ({ name: path.basename(file), status: 'failed', message }))
      }
      if (!managed) throw legacyPackage()
      const results: SubtitleAssociationResult[] = []
      for (const filename of files) {
        const name = path.basename(filename)
        try {
          await validate()
          const content = await readSelectedSubtitle(filename)
          await validate()
          const saved = await attachRemote(source, managed.anchorRevision, name, content)
          results.push({ name, status: 'saved', message: name === saved.name ? '已关联' : '已保存为 ' + saved.name })
        } catch (error) {
          const code = isStructuredError(error) ? error.code : null
          const status = code === 'RECOVERY_REQUIRED' ? 'uncertain' : code === 'VERSION_CONFLICT' ? 'conflict' : 'failed'
          const message = isStructuredError(error) ? error.message : '所选文件不可读取或已变化，请重新选择'
          results.push({ name, status, message })
        }
      }
      return results
    },
    async removeRemoteFile(source: PlaybackSource, name: string, revision: string): Promise<void> {
      await backend.assets.deleteSubtitleFile({ ...input(source), name, revision }, mutation())
    }
  }
}

export async function readSelectedSubtitle(filename: string): Promise<Buffer> {
  const invalid = () => structuredError('INVALID_INPUT', '请选择 4 MiB 以内的非空 SRT / ASS 文件')
  if (!/\.(srt|ass)$/i.test(filename) || !(await fs.lstat(filename)).isFile()) throw invalid()
  const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || !stat.size || stat.size > MANAGE_SUBTITLE_MAX_BYTES) throw invalid()
    const content = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < content.length) {
      const { bytesRead } = await handle.read(content, offset, content.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const current = await handle.stat()
    if (offset !== content.length || stat.size !== current.size || stat.mtimeMs !== current.mtimeMs || stat.ctimeMs !== current.ctimeMs) {
      throw structuredError('FILE_CHANGED', '字幕文件已变化，请重新选择')
    }
    return content
  } finally { await handle.close() }
}
