import type { SubtitleOutput, SubtitleOutputs } from '../desktop/subtitleTasks'
import type { PlayGrantInput } from './play'

export const MANAGE_SUBTITLE_MAX_BYTES = 4 * 1024 * 1024
export const SUBTITLE_BASE64_MAX_CHARS = Math.ceil(MANAGE_SUBTITLE_MAX_BYTES / 3) * 4
export interface SubtitleSidecars {
  anchorRevision: string
  files: SubtitleOutputs
}
export interface ReadSubtitleSidecar extends PlayGrantInput {
  output: SubtitleOutput
  revision: string
}
export interface WriteSubtitleSidecar extends PlayGrantInput {
  output: SubtitleOutput
  anchorRevision: string
  replaceRevision?: string
  content: string
}
export interface ManagedSubtitleFile {
  name: string
  revision: string
  available: boolean
}
export interface ListManagedSubtitles {
  anchorRevision: string
  files: ManagedSubtitleFile[]
}
export interface SelectManagedSubtitle extends PlayGrantInput {
  name: string
  revision: string
}
export interface AttachManagedSubtitle extends PlayGrantInput {
  name: string
  anchorRevision: string
  body: string
}
