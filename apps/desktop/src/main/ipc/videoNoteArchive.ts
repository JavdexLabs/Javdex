import { crc32 } from 'node:zlib'
import { buffer } from 'node:stream/consumers'
import { openPromise as openZip, type Entry } from 'yauzl'
import { UPLOAD_STREAM_MAX_BYTES } from '@shared/protocol/limits'
import { BACKUP_MAX_BYTES } from '@shared/protocol/backup'
import { ipcMutation } from '../application/mutationContext'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import { videoNoteFileSchema, type VideoNoteFile, type ImportNotes } from '@shared/videoNoteTransfer'
import type { VideoNote, VideoNoteVersion } from '@shared/videoNotes'
import type { CatalogBackend } from '../application/catalogBackend'

type Original = { id: string; bytes: number; sha256: string }
const attachmentPath = (noteId: string, id: string) => 'attachments/' + noteId + '/' + id + '.jpg'

export function originalImages(backend: CatalogBackend, selected: VideoNoteVersion[]) {
  const versions = new Map(selected.map(item => [item.id, item]))
  let note: VideoNote | null = null
  return async (noteId: string, { id, bytes, sha256 }: Original) => {
    if (note?.id !== noteId) note = await backend.notes.get({ id: noteId })
    const ref = versions.get(noteId)
    if (!note || !ref || note.revision !== ref.revision || note.generation !== ref.generation) {
      throw new Error('笔记已修改，请刷新后重新导出')
    }
    const relPath = note.screenshots?.find(shot => shot.id === id)?.imagePath
    if (!relPath) throw new Error('笔记截图缺失')
    const image = await backend.assets.readImage({ relPath }).catch(() => { throw new Error('无法读取笔记截图原图') })
    if (image.body.length !== bytes || image.mime !== 'image/jpeg') throw new Error('笔记截图不完整')
    if (digest(image.body) !== sha256) throw new Error('笔记截图与保存的原图不符')
    return image.body
  }
}

export async function writeNoteArchive(filename: string, file: VideoNoteFile, backend: CatalogBackend, selected: VideoNoteVersion[]) {
  const zip = new ZipFile()
  const output = zip.outputStream as Readable
  const original = originalImages(backend, selected)
  const manifest = Buffer.from(JSON.stringify({ ...file, complete: true }))
  const expected = digest(manifest)
  zip.on('error', error => output.destroy(error))
  const writing = pipeline(output, createWriteStream(filename, { flags: 'wx', mode: 0o600, flush: true }))
  for (const note of file.notes) {
    for (const shot of note.screenshots ?? []) {
      const key = attachmentPath(note.id, shot.id)
      // Open one JPEG at a time, even for a large multi-film selection.
      zip.addReadStreamLazy(key, { compress: false, size: shot.bytes }, done => {
        original(note.id, shot).then(data => done(null, Readable.from([data]))).catch(error => output.destroy(error))
      })
    }
  }
  zip.addBuffer(manifest, 'notes.json')
  zip.end()
  await writing
  const verified = await openNoteArchive(filename)
  try {
    if (verified.identity !== expected) {
      throw new Error('笔记包校验失败，请重新导出')
    }
  } finally { verified.close() }
}

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const metadataLimit = 128 * 1024 * 1024

/** The archive is read in place. No member name is ever used as a local path. */
export async function openNoteArchive(filename: string) {
  const zip = await openZip(filename, { lazyEntries: true, autoClose: false, strictFileNames: true })
  try {
    const entries = new Map<string, Entry>()
    let total = 0
    for await (const entry of zip.eachEntry()) {
      const key = entry.fileName
      const type = (entry.externalFileAttributes >>> 16) & 0o170000
      const max = key === 'notes.json' ? metadataLimit : UPLOAD_STREAM_MAX_BYTES
      if (entries.has(key) || (type && type !== 0o100000) || entry.isEncrypted() || entry.uncompressedSize < 1 ||
        entry.uncompressedSize > max || (total += entry.uncompressedSize) > BACKUP_MAX_BYTES ||
        (key !== 'notes.json' && !/^attachments\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.jpg$/i.test(key))) {
        throw new Error('笔记包包含无效的文件或超出大小限制')
      }
      entries.set(key, entry)
    }
    async function read(key: string) {
      const entry = entries.get(key)
      if (!entry) throw new Error('笔记包缺少内容，无法完整导入')
      const data = await buffer(await zip.openReadStreamPromise(entry))
      if (data.length !== entry.uncompressedSize || crc32(data) !== entry.crc32) throw new Error('笔记包校验失败')
      return data
    }
    const data = await read('notes.json')
    const { complete, ...rest } = JSON.parse(data.toString('utf8'))
    if (complete !== true) throw new Error('笔记包不完整')
    const file = videoNoteFileSchema.parse(rest)
    async function original(noteId: string, { id, bytes, sha256 }: Original) {
      const image = await read(attachmentPath(noteId, id))
      if (image.length !== bytes || sha256 !== digest(image)) throw new Error('笔记包截图校验失败')
      return image
    }
    let images = 0
    for (const note of file.notes) {
      for (const shot of note.screenshots ?? []) {
        await original(note.id, shot)
        images++
      }
    }
    if (images + 1 !== entries.size) throw new Error('笔记包附件数量不符')
    return {
      file, identity: digest(data), close: () => zip.close(),
      async stage(backend: CatalogBackend, part: VideoNoteFile) {
        const uploads: NonNullable<ImportNotes['uploads']> = []
        const contentType = 'image/jpeg'
        for (const note of part.notes) {
          for (const shot of note.screenshots ?? []) {
            const body = await original(note.id, shot)
            const { uploadId } = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ipcMutation())
            await backend.assets.putUpload({ uploadId, body, contentType })
            uploads.push({ noteId: note.id, id: shot.id, uploadId })
          }
        }
        return uploads
      }
    }
  } catch (error) {
    zip.close()
    throw error
  }
}
