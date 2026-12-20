import { z } from 'zod'

const id = z.number().int().positive().safe()
const existing = { libraryId: id, rootId: id }

export const networkRootRequestSchema = z.union([
  z.object({ action: z.literal('add'), libraryId: id, mountSelectionId: z.string().min(1).max(200),
    relativePath: z.string().max(1024) }).strict(),
  z.object({ ...existing, action: z.enum(['register', 'bind', 'restoreLocal', 'confirmEmpty']) }).strict()
])
export type NetworkRootRequest = z.infer<typeof networkRootRequestSchema>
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
