import { attachmentUses, editSpans } from '../../noteMarkdown'
import path from 'node:path'
import { openNoteArchive, originalImages, writeNoteArchive } from './videoNoteArchive'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { dialog } from 'electron'
import { DIRECT_ID_BATCH_MAX, JSON_REQUEST_MAX_BYTES, PLAN_TTL_MS } from '@shared/protocol/limits'
import { formatNoteTime, noteTimes } from '@shared/videoNoteTime'
import { noteFileHeader, noteImportIds, videoNoteFileSchema, type NoteImportPreview, type NoteImportResult, type VideoNoteFile, type NoteExportSelection, type NoteExportSummary, type TransferPlaylist } from '@shared/videoNoteTransfer'
import type { VideoNoteVersion } from '@shared/videoNotes'
import type { CatalogBackend } from '../application/catalogBackend'
import { ipcMutation } from '../application/mutationContext'

export interface NoteFileDialogs {
  open(): Promise<string | null>
  save(format: 'md' | 'zip', summary?: NoteExportSummary): Promise<string | null>
}

export const noteFileDialogs: NoteFileDialogs = {
  async open() {
    const result = await dialog.showOpenDialog({
      title: '导入视频笔记', properties: ['openFile'], filters: [{ name: 'ZIP 笔记包', extensions: ['zip'] }]
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  },
  async save(format, summary) {
    const size = summary && (summary.bytes > 1024 ** 2 ? (summary.bytes / 1024 ** 2).toFixed(1) + ' MB' :
      Math.ceil(summary.bytes / 1024) + ' KB')
    const message = summary ? `${summary.notes} 条笔记 · ${summary.images} 张截图原图 · 约 ${size} · 未加密` : '导出视频笔记'
    const result = await dialog.showSaveDialog({
      title: '导出视频笔记 · ' + message, message, defaultPath: 'Javdex 笔记.' + format,
      filters: [{ name: format === 'md' ? 'Markdown' : format.toUpperCase(), extensions: [format] }]
    })
    return result.canceled ? null : result.filePath
  }
}

export async function exportBeforeDeletion(backend: CatalogBackend, dialogs: NoteFileDialogs,
  targets: { videoId: number; resourceId?: number }[]) {
  const selected: VideoNoteVersion[] = []
  for (const target of targets) {
    selected.push(...(await selectNotes(backend, { query: target })).selected)
  }
  if (!selected.length) throw new Error('没有可导出的笔记，请重新预览')
  return exportNoteSelection(backend, dialogs, selected, 'zip')
}

async function writeMarkdown(temp: string, destination: string, file: VideoNoteFile,
  backend: CatalogBackend, selected: VideoNoteVersion[]) {
  const original = originalImages(backend, selected)
  let folder: string | undefined
  const sections: string[] = []
  try {
    for (const note of file.notes) {
      const context = [note.code, note.videoTitle, note.versionLabel, note.partNumber && 'CD' + note.partNumber].filter(Boolean).join(' · ')
      const title = note.title || noteTimes(note)
      const images: string[] = []
      const links = new Map<string, string>()
      const used = new Set<string>()
      for (const shot of note.screenshots ?? []) {
        folder ??= await fs.mkdtemp(path.join(path.dirname(destination), path.parse(destination).name + '-images-'))
        const name = note.id + '-' + shot.id + '.jpg'
        const data = await original(note.id, shot)
        await fs.writeFile(path.join(folder, name), data, { flag: 'wx', mode: 0o600, flush: true })
        const relative = encodeURIComponent(path.basename(folder)).replaceAll('(', '%28').replaceAll(')', '%29')
        links.set(shot.id, relative + '/' + name)
      }
      const body = editSpans(note.body, attachmentUses(note.body).flatMap(({ id, destination }) => {
        const url = links.get(id)
        if (!url) return []
        used.add(id)
        return [{ ...destination, value: url }]
      }))
      for (const [index, shot] of (note.screenshots ?? []).entries()) {
        const { videoTitle, versionLabel, partNumber, timeMs } = shot.origin
        const caption = [videoTitle, versionLabel, partNumber && 'CD' + partNumber, formatNoteTime(timeMs), shot.caption]
          .filter(Boolean).join(' · ')
        const label = '[截图 ' + (index + 1) + '](' + links.get(shot.id) + ')'
        images.push((used.has(shot.id) ? label : '!' + label) + ' · ' + caption)
      }
      sections.push(['## ' + title, context, noteTimes(note), note.tags.map(tag => '#' + tag).join(' '), body, ...images]
        .filter(Boolean).join('\n\n'))
    }
    await fs.writeFile(temp, sections.join('\n\n---\n\n') + '\n', { flag: 'wx', mode: 0o600, flush: true })
    await fs.rename(temp, destination)
  } catch (error) {
    if (folder) await fs.rm(folder, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

async function selectNotes(backend: CatalogBackend, selection: NoteExportSelection) {
  if (Array.isArray(selection)) return { selected: selection }
  if ('query' in selection) {
    const { query, range } = selection
    const selected: VideoNoteVersion[] = []
    for (let offset = 0; ;) {
      const page = await backend.notes.list({ ...query, offset, limit: DIRECT_ID_BATCH_MAX })
      for (const { id, revision, generation, startMs, endMs } of page.items) {
        if (!range || (startMs != null && startMs < range.endMs && (endMs ?? startMs + 1) > range.startMs)) {
          selected.push({ id, revision, generation })
        }
      }
      offset += page.items.length
      if (offset >= page.total || !page.items.length) return { selected }
    }
  }
  const saved = await backend.notes.playlists({})
  const selected = new Map<string, VideoNoteVersion>()
  const playlists: TransferPlaylist[] = []
  for (const ref of selection.playlists) {
    const item = saved.find(list => list.id === ref.id)
    if (!item || item.revision !== ref.revision) throw new Error('片段清单已修改，请刷新后重新导出')
    const queue = await backend.notes.queue({ playlistId: ref.id })
    for (const { id, revision, generation } of queue) selected.set(id, { id, revision, generation })
    playlists.push({ id: ref.id, name: item.name, description: item.description, ids: queue.map(note => note.id) })
  }
  return { selected: [...selected.values()], playlists }
}

async function prepareExport(backend: CatalogBackend, selection: NoteExportSelection) {
  const { selected, playlists } = await selectNotes(backend, selection)
  let file: VideoNoteFile | undefined
  for (let i = 0; i < selected.length; i += DIRECT_ID_BATCH_MAX) {
    const page = await backend.notes.exportNotes({ notes: selected.slice(i, i + DIRECT_ID_BATCH_MAX) })
    if (!file) file = page
    else if (file.catalogId === page.catalogId) file.notes.push(...page.notes)
    else throw new Error('资料库发生变化')
  }
  if (playlists) {
    file ??= { ...noteFileHeader, catalogId: backend.identity.catalogId, notes: [] }
    file.playlists = playlists
  }
  if (!file) throw new Error('未选择笔记')
  if (file.notes.length !== selected.length || !videoNoteFileSchema.safeParse(file).success) {
    throw new Error('笔记不完整或重复，请刷新后重新导出')
  }
  const metadata = JSON.stringify(file)
  const shots = file.notes.flatMap(note => note.screenshots ?? [])
  const summary: NoteExportSummary = {
    notes: file.notes.length, images: shots.length, encrypted: false, playlists: playlists?.length ?? 0,
    bytes: Buffer.byteLength(metadata) + shots.reduce((sum, shot) => sum + shot.bytes + 512, 256),
    token: createHash('sha256').update(metadata).digest('hex')
  }
  return { selected, file, summary }
}

export async function previewNoteExport(backend: CatalogBackend, selection: NoteExportSelection) {
  return (await prepareExport(backend, selection)).summary
}

export async function exportNoteSelection(backend: CatalogBackend, dialogs: NoteFileDialogs,
  selection: NoteExportSelection, format: 'md' | 'zip', token?: string) {
  const { selected, file, summary } = await prepareExport(backend, selection)
  if (token && summary.token !== token) throw new Error('导出内容已变化，请重新预览')
  const destination = await dialogs.save(format, summary)
  if (!destination) throw new Error('已取消导出，未删除任何内容')
  if (!destination.toLowerCase().endsWith('.' + format)) throw new Error('请选择 .' + format + ' 文件导出笔记')
  const temp = destination + '.' + randomUUID() + '.tmp'
  try {
    if (format === 'zip') {
      await writeNoteArchive(temp, file, backend, selected)
      await fs.rename(temp, destination)
    } else await writeMarkdown(temp, destination, file, backend, selected)
    return file.notes.length
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {})
    const reason = format === 'zip' ? 'ZIP 导出不完整' : '笔记导出失败'
    throw new Error(reason + '，未删除任何内容。' + (error as Error).message)
  }
}

// Leave room for the manage envelope, active writer and operation identity.
function importPages(file: VideoNoteFile, mode: CatalogBackend['mode']) {
  const pages: VideoNoteFile[] = []
  const maximum = JSON_REQUEST_MAX_BYTES - 4096
  const { playlists, ...base } = file
  const split = (size: number) => {
    if (size > maximum && mode === 'remote') throw new Error('单条笔记或清单超过远程资料库请求大小限制')
    if (bytes && (bytes + size > maximum || page.notes.length === DIRECT_ID_BATCH_MAX)) {
      pages.push(page)
      page = { ...base, notes: [] }
      bytes = 0
    }
    bytes += size
  }
  let page: VideoNoteFile = { ...base, notes: [] }
  let bytes = 0
  // Budget the original rows plus the upload and conflict references in a write request.
  for (const row of file.notes) {
    split(Buffer.byteLength(JSON.stringify(row)) + 96 + (row.screenshots?.length ?? 0) * 160)
    page.notes.push(row)
  }
  for (const list of playlists ?? []) {
    split(Buffer.byteLength(JSON.stringify(list)) + 1 + list.ids.length * 39)
    ;(page.playlists ??= []).push(list)
  }
  pages.push(page)
  return pages
}

export function noteImportSession(backend: CatalogBackend, dialogs: NoteFileDialogs) {
  type Part = { file: VideoNoteFile; preview: NoteImportPreview }
  let pending: { path: string; identity: string; parts: Part[]; copies: Map<string, string>; catalogId: string; token: string; expires: number } | null = null
  return {
    async preview(catalogId: string): Promise<NoteImportPreview | null> {
      pending = null
      const path = await dialogs.open()
      if (!path) return null
      const archive = await openNoteArchive(path).catch(() => {
        throw new Error('无法读取笔记，请检查 ZIP 笔记包的完整性和版本')
      })
      const { file, identity } = archive
      archive.close()
      // Validate the complete archive before splitting it into transport-sized pages.
      const members = new Set(file.notes.map(row => row.id))
      if (file.playlists?.some(list => list.ids.some(id => !members.has(id)))) {
        throw new Error('ZIP 笔记包缺少清单成员，请重新导出完整清单')
      }
      const playlists = { added: 0, duplicate: 0, conflict: 0 }
      const copies = new Map<string, string>()
      const parts: Part[] = []
      const counts = { added: 0, duplicate: 0, conflict: 0, unmatched: 0 }
      for (const part of importPages(file, backend.mode)) {
        const preview = await backend.notes.previewImport({ file: part })
        parts.push({ file: part, preview })
        for (const id of preview.conflicts ?? []) copies.set(id, randomUUID())
        if (preview.playlists) {
          playlists.added += preview.playlists.added
          playlists.duplicate += preview.playlists.duplicate
          playlists.conflict += preview.playlists.conflict
          // A copied member needs its own playlist, even if the saved order hasn't changed.
          for (const list of part.playlists ?? []) {
            if (preview.duplicateLists?.includes(list.id) && list.ids.some(id => copies.has(id))) {
              playlists.duplicate--
              playlists.conflict++
            }
          }
        }
        counts.added += preview.counts.added
        counts.duplicate += preview.counts.duplicate
        counts.conflict += preview.counts.conflict
        counts.unmatched += preview.counts.unmatched
      }
      const token = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '')
      pending = { path, identity, parts, copies, catalogId, token, expires: Date.now() + PLAN_TTL_MS }
      return { counts, token, ...(file.playlists?.length && { playlists }) }
    },
    async commit(catalogId: string, token: string, conflict: 'skip' | 'copy') {
      if (!pending || pending.catalogId !== catalogId || pending.token !== token || pending.expires <= Date.now()) {
        throw new Error('导入内容已失效，请重新预览')
      }
      const { parts, path, identity, copies } = pending
      pending = null
      if (parts.length > 1) {
        for (const part of parts) {
          if ((await backend.notes.previewImport({ file: part.file })).token !== part.preview.token) {
            throw new Error('部分笔记已变化，请重新预览')
          }
        }
      }
      const opened = await openNoteArchive(path)
      try {
        if (opened.identity !== identity) throw new Error('笔记包已变化，请重新预览')
        const result: NoteImportResult = { changed: 0, skipped: 0 }
        for (const part of parts) {
          try {
            const { file, preview } = part
            const exclude = new Set([...(preview.duplicates ?? []), ...(conflict === 'skip' ? preview.conflicts ?? [] : [])])
            const uploads = await opened.stage(backend, { ...file, notes: file.notes.filter(row => !exclude.has(row.id)) })
            const links = conflict === 'copy' && copies.size ? noteImportIds(file).map(id => copies.get(id) ?? null) : undefined
            const page = await backend.notes.importNotes({ file, token: preview.token, conflict, uploads, copies: links }, ipcMutation())
            if (page.playlists) result.playlists = (result.playlists ?? 0) + page.playlists
            result.changed += page.changed
            result.skipped += page.skipped
          } catch (error) {
            if (!result.changed) throw error
            throw new Error(`已导入 ${result.changed} 条，后续批次未完成。请重新预览后继续。`)
          }
        }
        return result
      } finally { opened.close() }
    }
  }
}
