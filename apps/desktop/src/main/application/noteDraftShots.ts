import sharp from 'sharp'
import { UPLOAD_STREAM_MAX_BYTES } from '@shared/protocol/limits'
import { uploadCatalogImage } from './remoteCatalogImage'
import { ipcMutation } from './mutationContext'
import { app, clipboard, ClipboardItem, dialog, nativeImage } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import type { NoteScreenshotInput, NoteDraftShot, NoteScreenshotOrigin } from '@shared/videoNotes'
import { getSettings } from '../settings/settingsStore'
import type { CatalogBackend } from './catalogBackend'

// Profile-only data. It never participates in catalog backup, cache eviction or a media scan.
export function draftShots(backend: CatalogBackend, catalogId: string) {
  const { mode, serverId } = backend.identity
  const owner = JSON.stringify([mode, serverId, catalogId])
  const check = (view = false) => {
    if (backend.identity.catalogId !== catalogId || backend.identity.serverId !== serverId ||
      backend.mode !== mode || backend.session().state !== 'available') throw new Error('当前资料库不可用，请重新连接后继续')
    if (view && getSettings().privacyModeEnabled) throw new Error('请先解除防窥再查看或截取画面')
  }
  function store<T>(action: (db: Database.Database) => T): T {
    check()
    const db = new Database(path.join(app.getPath('userData'), 'note-drafts.db'))
    try {
      db.exec(`PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS frames (
          owner TEXT NOT NULL, id TEXT PRIMARY KEY, info TEXT NOT NULL, jpeg BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS staged (
          owner TEXT NOT NULL, op TEXT NOT NULL, id TEXT NOT NULL REFERENCES frames(id) ON DELETE CASCADE,
          upload TEXT NOT NULL, PRIMARY KEY(owner, op, id)
        )`)
      return action(db)
    } finally { db.close() }
  }
  function read(id: string) {
    const row = store(db => db.prepare<[string, string], { jpeg: Buffer; info: string }>(
      'SELECT jpeg, info FROM frames WHERE owner = ? AND id = ?'
    ).get(owner, id))
    if (!row) throw new Error('本机截图草稿已不可用')
    return { bytes: row.jpeg, info: JSON.parse(row.info) as NoteDraftShot }
  }
  return {
    check,
    save(draftId: string, origin: NoteScreenshotOrigin, jpeg: Buffer, selectionStartMs?: number): NoteDraftShot {
      check(true)
      const info = { id: randomUUID(), draftId, ...(selectionStartMs != null && { selectionStartMs }), origin, bytes: jpeg.length, createdAt: new Date().toISOString() }
      store(db => db.prepare('INSERT INTO frames (owner, id, info, jpeg) VALUES (?, ?, ?, ?)')
        .run(owner, info.id, JSON.stringify(info), jpeg))
      return info
    },
    async cover(source: { file: string } | { frame: string }) {
      check(true)
      let body: Buffer
      if ('file' in source) {
        const file = await fs.stat(source.file)
        if (!file.isFile() || file.size > UPLOAD_STREAM_MAX_BYTES) throw new Error('图片文件无效或超过 32 MB')
        body = await sharp(await fs.readFile(source.file)).rotate()
          .resize(1920, 1920, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 94 }).toBuffer()
      } else body = Buffer.from(source.frame.slice('data:image/jpeg;base64,'.length), 'base64')
      check(true)
      const result = await uploadCatalogImage(backend, 'noteScreenshot', body)
      check(true)
      if (result.kind !== 'upload') throw new Error('上传封面失败')
      return { uploadId: result.uploadId }
    },
    async stage(ids: string[], op: string): Promise<NoteScreenshotInput[]> {
      const previous = store(db => db.prepare<[string, string], { id: string; upload: string }>(
        'SELECT id, upload FROM staged WHERE owner = ? AND op = ?'
      ).all(owner, op))
      const cached = new Map(previous.map(row => [row.id, row.upload]))
      const ready: { id: string; uploadId: string; origin: NoteScreenshotOrigin; caption: string }[] = []
      for (const id of ids) {
        const { bytes, info } = read(id)
        let uploadId = cached.get(id)
        if (!uploadId) {
          const contentType = 'image/jpeg'
          const upload = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ipcMutation())
          check()
          uploadId = upload.uploadId
          await backend.assets.putUpload({ uploadId, body: bytes, contentType })
        }
        ready.push({ id, uploadId, origin: info.origin, caption: '' })
      }
      // Only a completed staging batch can have reached the write operation. Reuse exactly its
      // upload handles if the response was lost, even after restarting the renderer.
      if (!previous.length) store(db => db.transaction(() => {
        const save = db.prepare('INSERT INTO staged (owner, op, id, upload) VALUES (?, ?, ?, ?)')
        for (const item of ready) save.run(owner, op, item.id, item.uploadId)
      })())
      return ready
    },
    async share(id: string, action: 'save' | 'copy', noteId?: string) {
      check(true)
      const note = noteId && await backend.notes.get({ id: noteId })
      const path = note && note.screenshots?.find(item => item.id === id)?.imagePath
      if (noteId && !path) throw new Error('找不到笔记截图')
      const bytes = path ? (await backend.assets.readImage({ relPath: path })).body : read(id).bytes
      check(true)
      if (action === 'copy') {
        const image = nativeImage.createFromBuffer(bytes)
        if (image.isEmpty()) throw new Error('无法读取原图')
        const blob = new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' })
        await clipboard.write([new ClipboardItem({ 'image/png': blob })])
        return true
      }
      const result = await dialog.showSaveDialog({
        title: '保存笔记截图', defaultPath: 'Javdex-' + id.slice(0, 8) + '.jpg',
        filters: [{ name: 'JPEG', extensions: ['jpg', 'jpeg'] }]
      })
      if (result.canceled || !result.filePath) return false
      if (!/\.jpe?g$/i.test(result.filePath)) throw new Error('请使用 JPEG 文件扩展名')
      check(true)
      const temp = result.filePath + '.' + randomUUID() + '.tmp'
      try {
        await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
        check(true)
        await fs.rename(temp, result.filePath)
      } finally { await fs.rm(temp, { force: true }).catch(() => {}) }
      return true
    },
    image(id: string) {
      check(true)
      return 'data:image/jpeg;base64,' + read(id).bytes.toString('base64')
    },
    list() {
      return store(db => db.prepare<[string], { info: string }>(
        'SELECT info FROM frames WHERE owner = ? ORDER BY rowid'
      ).all(owner).map(row => JSON.parse(row.info) as NoteDraftShot))
    },
    remove(ids: string[]) {
      store(db => db.prepare('DELETE FROM frames WHERE owner = ? AND id IN (SELECT value FROM json_each(?))')
        .run(owner, JSON.stringify(ids)))
    }
  }
}
