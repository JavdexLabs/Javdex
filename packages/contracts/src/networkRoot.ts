import { z } from 'zod'
import { mountSelectionSchema } from './manage/primitives'

const id = z.number().int().positive().safe()
const existing = { libraryId: id, rootId: id }

export const networkRootRequestSchema = z.union([
  mountSelectionSchema.required({ relativePath: true }).extend({ action: z.literal('add'), libraryId: id }),
  z.object({ ...existing, action: z.enum(['register', 'bind', 'restoreLocal', 'confirmEmpty']) }).strict()
])
export type NetworkRootRequest = z.infer<typeof networkRootRequestSchema>
// The create wizard has no library ID yet. Its preview cannot be used for a standalone commit.
export const networkRootPreviewRequestSchema = z.union([
  networkRootRequestSchema,
  mountSelectionSchema.required().extend({ action: z.literal('create') })
])
export type NetworkRootPreviewRequest = z.infer<typeof networkRootPreviewRequestSchema>
export const networkRootCommitSchema = z.object({
  request: networkRootRequestSchema, token: z.string().uuid()
}).strict()
export type NetworkRootCommit = z.infer<typeof networkRootCommitSchema> & { expectedRevision: number }

export interface NetworkStorage {
  protocol: 'SSHFS' | 'SMB' | 'NFS'
  version?: string
  server: string
  share: string
  relativePath: string
}

export interface NetworkRootStatus {
  storage?: NetworkStorage
  state: 'registered' | 'online' | 'offline' | 'conflict' | 'recovering' | 'empty'
  source: string | null
  checkedAt: string
  verifiedAt?: string | null
  message: string
  resourceCount?: number
  canRestoreLocal: boolean
}

export interface NetworkRootPreview {
  storage?: NetworkStorage
  token?: string
  networkConfirmation?: string
  revision: number
  path: string
  source: string | null
  previousSource: string | null
  marker: 'missing' | 'empty' | 'verified' | 'invalid'
  writable: boolean
  samples: { name: string; matched: boolean }[]
  resourceCount: number
  pendingScanResourceCount: number
  unrecognizedFileCount: number
  blockers: string[]
}
