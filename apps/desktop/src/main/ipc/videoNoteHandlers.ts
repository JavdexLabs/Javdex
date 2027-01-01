import { noteExportSelectionSchema } from '@shared/videoNoteTransfer'
import { draftShots } from '../application/noteDraftShots'
import { exportBeforeDeletion, noteImportSession, exportNoteSelection, previewNoteExport, type NoteFileDialogs } from './videoNoteFiles'
import { MANAGE_OPERATION_INPUTS } from '@shared/manage/inputs'
import { z } from 'zod'
import { IPC } from '@shared/ipc-channels'
import { structuredError } from '@shared/protocol/errors'
import * as N from '@shared/videoNotes'
import type { VideoIpcContract } from '@shared/videoIpcContract'
import type { CatalogBackend } from '../application/catalogBackend'
import { ipcMutation } from '../application/mutationContext'
import type { createTypedIpcAdapter } from './typedIpcAdapter'

export const noteIpcSchemas = {
  [IPC.NOTE_EXPORT_AFFECTED]: z.tuple([z.string().min(1), z.array(z.int().positive()).min(1)]),
  [IPC.NOTE_PREVIEW_REMOVAL]: z.tuple([N.noteRemovalTargetSchema]),
  [IPC.NOTE_PREVIEW_SHIFT]: z.tuple([N.noteShiftSchema]),
  [IPC.NOTE_PLAYLISTS]: z.tuple([MANAGE_OPERATION_INPUTS['notes.playlists'].optional()]),
  [IPC.NOTE_CHANGE_PLAYLIST]: z.tuple([z.string().min(1), MANAGE_OPERATION_INPUTS['notes.changePlaylist'], z.uuid().optional()]),
  [IPC.NOTE_DRAFT_SHOTS]: z.tuple([z.string().min(1)]),
  [IPC.NOTE_DRAFT_IMAGE]: z.tuple([z.string().min(1), z.uuid()]),
  [IPC.NOTE_DISCARD_DRAFT_SHOTS]: z.tuple([z.string().min(1), z.array(z.uuid())]),
  [IPC.NOTE_STAGE_DRAFT_SHOTS]: z.tuple([z.string().min(1), z.array(z.uuid()).min(1), z.uuid()]),
  [IPC.NOTE_SHARE_SHOT]: z.tuple([z.string().min(1), z.uuid(), z.enum(['save', 'copy']), z.uuid().optional()]),
  [IPC.NOTE_STAGE_CLIP_COVER]: z.tuple([z.string().min(1), z.union([
    z.strictObject({ file: z.string().min(1) }),
    z.strictObject({ frame: z.string().startsWith('data:image/jpeg;base64,').max(2 * 1024 * 1024) })
  ])]),
  [IPC.NOTE_PREVIEW_EXPORT]: z.tuple([z.string().min(1), noteExportSelectionSchema]),
  [IPC.NOTE_QUEUE]: z.tuple([MANAGE_OPERATION_INPUTS['notes.queue']]),
  [IPC.NOTE_SOURCE]: z.tuple([MANAGE_OPERATION_INPUTS['notes.source']]),
  [IPC.NOTE_STORAGE]: z.tuple([MANAGE_OPERATION_INPUTS['notes.storage']]),
  [IPC.NOTE_BULK]: z.tuple([z.string().min(1), N.videoNoteBulkSchema]),
  [IPC.NOTE_SHIFT]: z.tuple([z.string().min(1), N.noteShiftCommitSchema]),
  [IPC.NOTE_PREVIEW_IMPORT]: z.tuple([z.string().min(1)]),
  [IPC.NOTE_IMPORT]: z.tuple([z.string().min(1), z.string().length(64), z.enum(['skip', 'copy'])]),
  [IPC.NOTE_EXPORT]: z.tuple([z.string().min(1), noteExportSelectionSchema, z.enum(['zip', 'md']), z.string().length(64).optional()]),
  [IPC.NOTE_TAGS]: z.tuple([MANAGE_OPERATION_INPUTS['notes.tags']]),
  [IPC.NOTE_UPDATE]: z.tuple([z.string().min(1), N.videoNoteVersionSchema, N.videoNoteUpdateSchema.shape.patch, z.uuid().optional()]),
  [IPC.NOTE_TRASH]: z.tuple([z.string().min(1), N.videoNoteVersionSchema]),
  [IPC.NOTE_RESTORE]: z.tuple([z.string().min(1), N.videoNoteVersionSchema]),
  [IPC.NOTE_PURGE]: z.tuple([z.string().min(1), N.videoNoteVersionSchema]),
  [IPC.NOTE_CREATE]: z.tuple([z.string().min(1), N.videoNoteInputSchema, z.uuid().optional()]),
  [IPC.NOTE_LIST]: z.tuple([N.videoNoteQuerySchema]),
  [IPC.NOTE_GET]: z.tuple([z.uuid()]),
}

export function registerNoteHandlers(backend: CatalogBackend,
  adapter: ReturnType<typeof createTypedIpcAdapter<VideoIpcContract>>, dialogs: NoteFileDialogs) {
  function assertCatalog(catalogId: string) {
    if (!catalogId || catalogId !== backend.identity.catalogId) {
      throw structuredError('VERSION_CONFLICT', '当前资料库已变更，请重新打开笔记')
    }
  }
  function mutation(catalogId: string, operationId?: string, ref?: N.VideoNoteVersion) {
    assertCatalog(catalogId)
    return ipcMutation(operationId, ref ? { N: { generation: ref.generation, revision: ref.revision } } : {})
  }
  const importing = noteImportSession(backend, dialogs)
  const notes = backend.notes
  adapter.register(IPC.NOTE_EXPORT_AFFECTED, (catalogId, videoIds) => {
    assertCatalog(catalogId)
    return exportBeforeDeletion(backend, dialogs, [...new Set(videoIds)].map(videoId => ({ videoId })))
  })
  adapter.register(IPC.NOTE_PREVIEW_REMOVAL, input => notes.previewRemoval(input))
  adapter.register(IPC.NOTE_PREVIEW_SHIFT, input => notes.previewShift(input))
  adapter.register(IPC.NOTE_PLAYLISTS, query => notes.playlists(query ?? {}))
  adapter.register(IPC.NOTE_CHANGE_PLAYLIST, (catalogId, input, op) => notes.changePlaylist(input, mutation(catalogId, op)))
  adapter.register(IPC.NOTE_SHARE_SHOT, (catalogId, id, action, noteId) =>
    draftShots(backend, catalogId).share(id, action, noteId))
  adapter.register(IPC.NOTE_STAGE_CLIP_COVER, (catalogId, source) => draftShots(backend, catalogId).cover(source))
  adapter.register(IPC.NOTE_STAGE_DRAFT_SHOTS, (catalogId, ids, op) => draftShots(backend, catalogId).stage(ids, op))
  adapter.register(IPC.NOTE_DRAFT_SHOTS, catalogId => draftShots(backend, catalogId).list())
  adapter.register(IPC.NOTE_DRAFT_IMAGE, (catalogId, id) => draftShots(backend, catalogId).image(id))
  adapter.register(IPC.NOTE_DISCARD_DRAFT_SHOTS, (catalogId, ids) => draftShots(backend, catalogId).remove(ids))
  adapter.register(IPC.NOTE_QUEUE, input => notes.queue(input))
  adapter.register(IPC.NOTE_SOURCE, input => notes.source(input))
  adapter.register(IPC.NOTE_STORAGE, input => notes.storage(input))
  adapter.register(IPC.NOTE_BULK, (catalogId, input) => notes.bulk(input, mutation(catalogId)))
  adapter.register(IPC.NOTE_SHIFT, (catalogId, input) => notes.shift(input, mutation(catalogId)))
  adapter.register(IPC.NOTE_PREVIEW_IMPORT, catalogId => {
    assertCatalog(catalogId)
    return importing.preview(catalogId)
  })
  adapter.register(IPC.NOTE_IMPORT, (catalogId, token, conflict) => {
    assertCatalog(catalogId)
    return importing.commit(catalogId, token, conflict)
  })
  adapter.register(IPC.NOTE_PREVIEW_EXPORT, (catalogId, selected) => {
    assertCatalog(catalogId)
    return previewNoteExport(backend, selected)
  })
  adapter.register(IPC.NOTE_EXPORT, (catalogId, selected, format, token) => {
    assertCatalog(catalogId)
    return exportNoteSelection(backend, dialogs, selected, format, token)
  })
  adapter.register(IPC.NOTE_TAGS, input => notes.tags(input))
  adapter.register(IPC.NOTE_UPDATE, (catalogId, ref, patch, op) => notes.update({ id: ref.id, patch }, mutation(catalogId, op, ref)))
  adapter.register(IPC.NOTE_TRASH, (catalogId, ref) => notes.trash({ id: ref.id }, mutation(catalogId, undefined, ref)))
  adapter.register(IPC.NOTE_RESTORE, (catalogId, ref) => notes.restore({ id: ref.id }, mutation(catalogId, undefined, ref)))
  adapter.register(IPC.NOTE_PURGE, (catalogId, ref) => notes.purge({ id: ref.id }, mutation(catalogId, undefined, ref)))
  adapter.register(IPC.NOTE_CREATE, (catalogId, input, operationId) => notes.create(input, mutation(catalogId, operationId)))
  adapter.register(IPC.NOTE_LIST, input => notes.list(input))
  adapter.register(IPC.NOTE_GET, id => notes.get({ id }))
}
