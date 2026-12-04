export interface BatchProgress {
  jobId?: string
  total: number
  current: number
  success: number
  pending: number
  failed: number
  currentCode: string | null
  status: 'idle' | 'running' | 'paused' | 'done' | 'cancelled'
  requestedAction?: 'pause' | 'discard'
  discardError?: string
  logs: BatchLogEntry[]
}

export interface BatchScrapeState {
  kind: 'video' | 'actress' | null
  progress: BatchProgress | null
  recoverable: boolean
  unrecoverableReason?: string
}

export interface BatchLogEntry {
  time: string
  code: string
  level: 'info' | 'success' | 'error'
  message: string
}
