import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { dialog } from 'electron'
import { DIRECT_ID_BATCH_MAX, JSON_REQUEST_MAX_BYTES, PLAN_TTL_MS } from '@shared/protocol/limits'
import { noteTimes } from '@shared/videoNoteTime'
import { videoNoteFileSchema, type NoteImportPreview, type VideoNoteFile } from '@shared/videoNoteTransfer'
import type { VideoNoteVersion } from '@shared/videoNotes'
import type { CatalogBackend } from '../application/catalogBackend'
import { ipcMutation } from '../application/mutationContext'

export interface NoteFileDialogs {
  open(): Promise<string | null>
  save(format: 'md' | 'json'): Promise<string | null>
}

export const noteFileDialogs: NoteFileDialogs = {
  async open() {
    const result = await dialog.showOpenDialog({
      title: '导入视频笔记', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  },
  async save(format) {
    const result = await dialog.showSaveDialog({
      title: '导出视频笔记', defaultPath: 'Javdex 笔记.' + format,
      filters: [{ name: format === 'md' ? 'Markdown' : 'JSON', extensions: [format] }]
    })
    return result.canceled ? null : result.filePath
  }
}

export async function exportBeforeDeletion(backend: CatalogBackend, dialogs: NoteFileDialogs,
  targets: { videoId: number; resourceId?: number }[]) {
  const selected: VideoNoteVersion[] = []
  for (const target of targets) {
    let offset = 0
    for (;;) {
      const page = await backend.notes.list({ ...target, offset, limit: DIRECT_ID_BATCH_MAX })
      for (const { id, generation, revision } of page.items) selected.push({ id, generation, revision })
      offset += page.items.length
      if (offset >= page.total || !page.items.length) break
    }
  }
  if (!selected.length) throw new Error('没有可导出的笔记，请重新预览')
  return exportNoteSelection(backend, dialogs, selected, 'json')
}

function toMarkdown(file: VideoNoteFile) {
  return file.notes.map(note => {
    const context = [note.code, note.videoTitle, note.versionLabel, note.partNumber && 'CD' + note.partNumber].filter(Boolean).join(' · ')
    const title = note.title || noteTimes(note)
    return ['## ' + title, context, noteTimes(note), note.tags.map(tag => '#' + tag).join(' '), note.body]
      .filter(Boolean).join('\n\n')
  }).join('\n\n---\n\n') + '\n'
}

export async function exportNoteSelection(backend: CatalogBackend, dialogs: NoteFileDialogs,
  selected: VideoNoteVersion[], format: 'md' | 'json') {
  const destination = await dialogs.save(format)
  if (!destination) throw new Error('已取消导出，未删除任何内容')
  if (!destination.toLowerCase().endsWith('.' + format)) throw new Error('请选择 .' + format + ' 文件导出笔记')
  const temp = destination + '.' + randomUUID() + '.tmp'
  try {
    let file: VideoNoteFile | undefined
    for (let i = 0; i < selected.length; i += DIRECT_ID_BATCH_MAX) {
      const page = await backend.notes.exportNotes({ notes: selected.slice(i, i + DIRECT_ID_BATCH_MAX) })
      if (!file) file = page
      else if (file.catalogId === page.catalogId) file.notes.push(...page.notes)
      else throw new Error('资料库发生变化')
    }
    if (!file) throw new Error('未选择笔记')
    if (file.notes.length !== selected.length || (format === 'json' && !videoNoteFileSchema.safeParse(file).success)) {
      throw new Error('笔记不完整或重复，请刷新后重新导出')
    }
    await fs.writeFile(temp, format === 'md' ? toMarkdown(file) : JSON.stringify(file, null, 2), { flag: 'wx', mode: 0o600, flush: true })
    await fs.rename(temp, destination)
    return file.notes.length
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {})
    throw new Error('笔记导出失败，未删除任何内容。' + (error as Error).message)
  }
}

// Leave room for the manage envelope, active writer and operation identity.
function importPages(file: VideoNoteFile, mode: CatalogBackend['mode']) {
  const pages: VideoNoteFile[] = []
  const maximum = JSON_REQUEST_MAX_BYTES - 4096
  let page: VideoNoteFile = { ...file, notes: [] }
  let bytes = 0
  for (const row of file.notes) {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1
    if (size > maximum && mode === 'remote') throw new Error('单条笔记超过远程资料库请求大小限制')
    if (page.notes.length && (bytes + size > maximum || page.notes.length === DIRECT_ID_BATCH_MAX)) {
      pages.push(page)
      page = { ...file, notes: [] }
      bytes = 0
    }
    page.notes.push(row)
    bytes += size
  }
  pages.push(page)
  return pages
}

export function noteImportSession(backend: CatalogBackend, dialogs: NoteFileDialogs) {
  type Part = { file: VideoNoteFile; token: string }
  let pending: { parts: Part[]; catalogId: string; token: string; expires: number } | null = null
  return {
    async preview(catalogId: string): Promise<NoteImportPreview | null> {
      pending = null
      const path = await dialogs.open()
      if (!path) return null
      let file: VideoNoteFile
      try {
        file = videoNoteFileSchema.parse(JSON.parse(await fs.readFile(path, 'utf8')))
      } catch {
        throw new Error('无法读取笔记，请检查 JSON 文件格式和版本')
      }
      const parts: Part[] = []
      const counts = { added: 0, duplicate: 0, conflict: 0, unmatched: 0 }
      for (const part of importPages(file, backend.mode)) {
        const preview = await backend.notes.previewImport({ file: part })
        parts.push({ file: part, token: preview.token })
        counts.added += preview.counts.added
        counts.duplicate += preview.counts.duplicate
        counts.conflict += preview.counts.conflict
        counts.unmatched += preview.counts.unmatched
      }
      const token = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '')
      pending = { parts, catalogId, token, expires: Date.now() + PLAN_TTL_MS }
      return { counts, token }
    },
    async commit(catalogId: string, token: string, conflict: 'skip' | 'copy') {
      if (!pending || pending.catalogId !== catalogId || pending.token !== token || pending.expires <= Date.now()) {
        throw new Error('导入内容已失效，请重新预览')
      }
      const { parts } = pending
      pending = null
      if (parts.length > 1) {
        for (const part of parts) {
          if ((await backend.notes.previewImport({ file: part.file })).token !== part.token) {
            throw new Error('部分笔记已变化，请重新预览')
          }
        }
      }
      const result = { changed: 0, skipped: 0 }
      for (const part of parts) {
        try {
          const page = await backend.notes.importNotes({ ...part, conflict }, ipcMutation())
          result.changed += page.changed
          result.skipped += page.skipped
        } catch (error) {
          if (!result.changed) throw error
          throw new Error(`已导入 ${result.changed} 条，后续批次未完成。请重新预览后继续。`)
        }
      }
      return result
    }
  }
}
