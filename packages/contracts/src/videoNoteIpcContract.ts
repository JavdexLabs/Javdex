import type { NoteSourceQuery, NoteSource } from './noteTimeReference'
import type { ClipPlaylist, ClipPlaylistChange, ClipPlaylistQuery, ClipPlaylistRef, ClipQueueQuery, ClipQueueEntry } from './clipPlaylists'
import { IPC } from './ipc-channels'
import type * as N from './videoNotes'

export interface VideoNoteIpcContract {
  [IPC.NOTE_EXPORT_AFFECTED]: { args: [catalogId: string, videoIds: number[]]; result: number }
  [IPC.NOTE_PREVIEW_REMOVAL]: { args: [input: N.NoteRemovalTarget]; result: N.NoteRemovalPreview }
  [IPC.NOTE_PREVIEW_SHIFT]: { args: [input: N.NoteShift]; result: N.NoteShiftPreview }
  [IPC.NOTE_PLAYLISTS]: { args: [query?: ClipPlaylistQuery]; result: ClipPlaylist[] }
  [IPC.NOTE_CHANGE_PLAYLIST]: { args: [catalogId: string, input: ClipPlaylistChange, operationId?: string]; result: ClipPlaylistRef }
  [IPC.NOTE_DRAFT_SHOTS]: { args: [catalogId: string]; result: N.NoteDraftShot[] }
  [IPC.NOTE_DRAFT_IMAGE]: { args: [catalogId: string, id: string]; result: string }
  [IPC.NOTE_DISCARD_DRAFT_SHOTS]: { args: [catalogId: string, ids: string[]]; result: void }
  [IPC.NOTE_STAGE_DRAFT_SHOTS]: { args: [catalogId: string, ids: string[], operationId: string]; result: N.NoteScreenshotInput[] }
  [IPC.NOTE_SHARE_SHOT]: { args: [catalogId: string, id: string, action: 'save' | 'copy', noteId?: string]; result: boolean }
  [IPC.NOTE_STAGE_CLIP_COVER]: { args: [catalogId: string, source: { file: string } | { frame: string }]; result: { uploadId: string } }
  [IPC.NOTE_PREVIEW_EXPORT]: { args: [catalogId: string, selected: import('./videoNoteTransfer').NoteExportSelection]; result: import('./videoNoteTransfer').NoteExportSummary }
  [IPC.NOTE_QUEUE]: { args: [query: ClipQueueQuery]; result: ClipQueueEntry[] }
  [IPC.NOTE_SOURCE]: { args: [query: NoteSourceQuery]; result: NoteSource | null }
  [IPC.NOTE_STORAGE]: { args: [query: Record<string, never>]; result: N.NoteStorage }
  [IPC.NOTE_BULK]: { args: [catalogId: string, input: N.VideoNoteBulk]; result: N.NoteBatchResult }
  [IPC.NOTE_SHIFT]: { args: [catalogId: string, input: N.NoteShiftCommit]; result: N.NoteBatchResult }
  [IPC.NOTE_PREVIEW_IMPORT]: { args: [catalogId: string]; result: import('./videoNoteTransfer').NoteImportPreview | null }
  [IPC.NOTE_IMPORT]: { args: [catalogId: string, token: string, conflict: 'skip' | 'copy']; result: import('./videoNoteTransfer').NoteImportResult }
  [IPC.NOTE_EXPORT]: { args: [catalogId: string, selected: import('./videoNoteTransfer').NoteExportSelection, format: 'zip' | 'md', token?: string]; result: number }
  [IPC.NOTE_TAGS]: { args: [input: import('./manage/inputs').ManageOperationInput<'notes.tags'>]; result: N.VideoNoteTags }
  [IPC.NOTE_UPDATE]: { args: [catalogId: string, ref: N.VideoNoteVersion, patch: N.VideoNoteUpdate['patch'], operationId?: string]; result: N.VideoNoteVersion }
  [IPC.NOTE_TRASH]: { args: [catalogId: string, ref: N.VideoNoteVersion]; result: N.VideoNoteVersion }
  [IPC.NOTE_RESTORE]: { args: [catalogId: string, ref: N.VideoNoteVersion]; result: N.VideoNoteVersion }
  [IPC.NOTE_PURGE]: { args: [catalogId: string, ref: N.VideoNoteVersion]; result: boolean }
  [IPC.NOTE_CREATE]: { args: [catalogId: string, input: N.VideoNoteInput, operationId?: string]; result: N.VideoNoteVersion }
  [IPC.NOTE_LIST]: { args: [input: N.VideoNoteQuery]; result: N.VideoNotePage }
  [IPC.NOTE_GET]: { args: [id: string]; result: N.VideoNote | null }
}
