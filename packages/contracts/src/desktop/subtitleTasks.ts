import type { PlaybackTarget } from './playback'

export type SubtitleTaskStatus = 'queued' | 'running' | 'paused' | 'failed' | 'saving' | 'awaiting-save' | 'partial' | 'completed'
export const MAX_SUBTITLE_TASKS = 10000
export const subtitleBulkOperations = ['resume', 'pause', 'remove-active', 'clear-completed'] as const
export type SubtitleBulkOperation = typeof subtitleBulkOperations[number]
export function canApplySubtitleBulkOperation(status: SubtitleTaskStatus, operation: SubtitleBulkOperation): boolean {
  switch (operation) {
    case 'resume': return status === 'paused'
    case 'pause': return status === 'queued' || status === 'running'
    case 'remove-active': return status === 'queued' || status === 'running' || status === 'paused'
    case 'clear-completed': return status === 'completed'
  }
}
export interface SubtitleTaskView {
  id: string
  title: string
  target: PlaybackTarget
  audioIndex: number
  output: 'bilingual' | 'japanese'
  status: SubtitleTaskStatus
  duration: number
  recognizedSeconds: number
  translatedSeconds: number
  error: string | null
  /** Usable result with missing audio, recognition or translation. */
  audioWarning?: string
  /** Approximate cue timing does not prevent a completed result. */
  estimatedSegments?: number
  /** Transient work counters. Completed coverage still comes from the durations. */
  recovery?: { checked: number; total: number; pending: number; repairing: boolean }
  outputName: string | null
  canDeleteOutput?: boolean
  skippedExisting?: boolean
  /** A regular file observed at the default destination. This is not permission to overwrite it. */
  saveConflict?: { name: string; revision: string }
}
export interface SubtitleTasksSnapshot { tasks: SubtitleTaskView[]; error: string | null }
export interface SubtitleFileView {
  path: string
  name: string
  source: 'directory' | 'linked'
  /** Resource-bound revision for deletion of a listed regular file. */
  deleteRevision?: string
  available: boolean
  error: string | null
}
export interface SubtitleAssociationResult {
  name: string
  status: 'saved' | 'conflict' | 'failed' | 'uncertain'
  message: string
}
export interface SubtitleFilesSnapshot {
  files: SubtitleFileView[]
  error: string | null
  serverSide?: boolean
  readOnly?: boolean
  associations?: SubtitleAssociationResult[]
}
export interface SubtitlePreparation {
  streamRevision?: string
  duration: number | null
  error: string | null
  requiresModelSetup?: boolean
  audio: Array<{ index: number; label: string }>
  subtitles: string[]
  existingFiles: SubtitleOutputs
}
export type SubtitleTaskCommand =
  | { action: 'bulk'; operation: SubtitleBulkOperation; ids: string[] }
  | { action: 'enqueue'; streamRevision?: string; target: PlaybackTarget; audioIndex: number; output: 'bilingual' | 'japanese'; replaceRevision?: string }
  | { action: 'resolve-conflict'; id: string; decision: 'overwrite' | 'discard'; revision: string }
  | { action: 'resume' | 'pause' | 'mark-success' | 'retry-save' | 'save-as' | 'export-srt' | 'remove' | 'delete-output'; id: string }

export type SubtitleOutput = SubtitleTaskView['output']
export type SubtitleOutputs = Partial<Record<SubtitleOutput, { name: string; revision: string | null }>>
export interface BatchSubtitlePreview {
  videoId: number
  code: string
  resources: Array<{ id: number; name: string; primary: boolean; error?: string }>
  resourceId: number | null
  signature: string
  audio: Array<{ index: number; label: string; language: string }>
  suggestedAudio: number | null
  existingFiles: SubtitleOutputs
  jobs: Array<Pick<SubtitleTaskView, 'id' | 'audioIndex' | 'output' | 'status'>>
  error?: string
}
export type ExistingSubtitlePolicy = 'skip' | 'overwrite'
export interface BatchSubtitleItem {
  videoId: number
  resourceId: number
  signature: string
  audioIndex: number
  resumeId?: string
  replaceRevision?: string
  existingPolicy?: ExistingSubtitlePolicy
}
export interface BatchSubtitleResult {
  videoId: number
  outcome: 'queued' | 'resumed' | 'skipped' | 'failed'
  message: string
}
