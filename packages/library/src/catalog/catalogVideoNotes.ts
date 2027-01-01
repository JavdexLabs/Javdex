import { commitManageImageMutation } from './catalogImageApply'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { videoNoteTransfer } from '@library/catalog/videoNoteTransfer'
import { structuredError } from '@shared/protocol/errors'
import type { ManageOperationInput } from '@shared/manage/inputs'
import type { VideoNoteInput } from '@shared/videoNotes'
import { commitCatalogMutation, type CatalogWriteContext } from './catalogOperations'
import { videoNoteService } from './videoNoteService'

// Receipts must not retain deleted note text, tags or playback positions.
export function createCatalogNote(input: VideoNoteInput, context: CatalogWriteContext) {
  const commit = input.screenshots?.length ? commitManageImageMutation : commitCatalogMutation
  return mediaAssetStore.coordinateDatabaseChange(() => commit({ ...context, operation: 'notes.create', input }, () => {
    const { id, generation, revision } = videoNoteService.create(input, context.operationId)
    return { id, generation, revision }
  }, context.database))
}

function requireNoteVersion(id: string, context: CatalogWriteContext) {
  const expected = context.expectedVersions.N
  if (!expected) throw structuredError('INVALID_INPUT', '缺少笔记修订信息')
  const note = videoNoteService.get(id)
  if (!note || note.generation !== expected.generation || note.revision !== expected.revision) {
    throw structuredError('VERSION_CONFLICT', '笔记已被修改，请查看最新版或另存为新笔记',
      { entityKind: 'videoNote', entityId: id }, context.operationId)
  }
  return { id, revision: expected.revision }
}

export function updateCatalogNote(input: ManageOperationInput<'notes.update'>, context: CatalogWriteContext) {
  const commit = input.patch.screenshots ? commitManageImageMutation : commitCatalogMutation
  return mediaAssetStore.coordinateDatabaseChange(() => commit({ ...context, operation: 'notes.update', input }, () => {
    const target = requireNoteVersion(input.id, context)
    const { id, generation, revision } = videoNoteService.update({ ...target, patch: input.patch }, context.operationId)
    return { id, generation, revision }
  }, context.database))
}

export function moveCatalogNote(action: 'trash' | 'restore', input: { id: string }, context: CatalogWriteContext) {
  return commitCatalogMutation({ ...context, operation: 'notes.' + action, input }, () => {
    const { id, generation, revision } = videoNoteService[action](requireNoteVersion(input.id, context))
    return { id, generation, revision }
  }, context.database)
}

export function purgeCatalogNote(input: { id: string }, context: CatalogWriteContext) {
  return commitManageImageMutation({ ...context, operation: 'notes.purge', input },
    () => videoNoteService.purge(requireNoteVersion(input.id, context)), context.database)
}

export function shiftCatalogNotes(input: ManageOperationInput<'notes.shift'>, context: CatalogWriteContext) {
  return commitCatalogMutation({ ...context, operation: 'notes.shift', input },
    () => videoNoteService.shift(input), context.database)
}

export function importCatalogNotes(input: ManageOperationInput<'notes.importNotes'>, context: CatalogWriteContext) {
  const commit = input.uploads?.length ? commitManageImageMutation : commitCatalogMutation
  return mediaAssetStore.coordinateDatabaseChange(() => commit({ ...context, operation: 'notes.importNotes', input },
    () => videoNoteTransfer.importNotes(input, context.operationId), context.database))
}

export function bulkCatalogNotes(input: ManageOperationInput<'notes.bulk'>, context: CatalogWriteContext) {
  return commitCatalogMutation({ ...context, operation: 'notes.bulk', input },
    () => videoNoteService.bulk(input), context.database)
}

export function changeCatalogClipPlaylist(input: ManageOperationInput<'notes.changePlaylist'>, context: CatalogWriteContext) {
  const commit = input.action === 'delete' || input.action === 'edit' || (input.action === 'create' && input.cover)
    ? commitManageImageMutation : commitCatalogMutation
  return mediaAssetStore.coordinateDatabaseChange(() => commit({ ...context, operation: 'notes.changePlaylist', input },
    () => videoNoteService.changePlaylist(input, context.operationId), context.database))
}
