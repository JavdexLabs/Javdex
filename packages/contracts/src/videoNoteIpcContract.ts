import { IPC } from './ipc-channels'
import type * as N from './videoNotes'

export interface VideoNoteIpcContract {
  [IPC.NOTE_EXPORT_AFFECTED]: { args: [catalogId: string, videoIds: number[]]; result: number }
  [IPC.NOTE_PREVIEW_REMOVAL]: { args: [input: N.NoteRemovalTarget]; result: N.NoteRemovalPreview }
  [IPC.NOTE_PREVIEW_SHIFT]: { args: [input: N.NoteShift]; result: N.NoteShiftPreview }
  [IPC.NOTE_BULK]: { args: [catalogId: string, input: N.VideoNoteBulk]; result: N.NoteBatchResult }
  [IPC.NOTE_SHIFT]: { args: [catalogId: string, input: N.NoteShiftCommit]; result: N.NoteBatchResult }
  [IPC.NOTE_PREVIEW_IMPORT]: { args: [catalogId: string]; result: import('./videoNoteTransfer').NoteImportPreview | null }
  [IPC.NOTE_IMPORT]: { args: [catalogId: string, token: string, conflict: 'skip' | 'copy']; result: N.NoteBatchResult }
  [IPC.NOTE_EXPORT]: { args: [catalogId: string, selected: N.VideoNoteVersion[], format: 'json' | 'md']; result: number }
  [IPC.NOTE_TAGS]: { args: [input: import('./manage/inputs').ManageOperationInput<'notes.tags'>]; result: N.VideoNoteTags }
  [IPC.NOTE_UPDATE]: { args: [catalogId: string, ref: N.VideoNoteVersion, patch: N.VideoNoteUpdate['patch']]; result: N.VideoNoteVersion }
  [IPC.NOTE_TRASH]: { args: [catalogId: string, ref: N.VideoNoteVersion]; result: N.VideoNoteVersion }
  [IPC.NOTE_RESTORE]: { args: [catalogId: string, ref: N.VideoNoteVersion]; result: N.VideoNoteVersion }
  [IPC.NOTE_PURGE]: { args: [catalogId: string, ref: N.VideoNoteVersion]; result: boolean }
  [IPC.NOTE_CREATE]: { args: [catalogId: string, input: N.VideoNoteInput, operationId?: string]; result: N.VideoNoteVersion }
  [IPC.NOTE_LIST]: { args: [input: N.VideoNoteQuery]; result: N.VideoNotePage }
  [IPC.NOTE_GET]: { args: [id: string]; result: N.VideoNote | null }
}
