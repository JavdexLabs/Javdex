import type { AggregateVersion } from '@shared/protocol/versions'
import type { CatalogBackend } from '../application/catalogBackend'

// Keep bytes and source authorization in main. An edit may have a pinned draft
// while the user previews a different source, then cancels that preview.
interface Draft {
  videoId: number
  version: AggregateVersion
  bytes: Buffer
  validate: () => Promise<void>
}
const drafts = new WeakMap<CatalogBackend, Map<string, Draft>>()

export function discardCoverDraft(backend: CatalogBackend, id?: string): void {
  if (id === undefined) drafts.delete(backend)
  else drafts.get(backend)?.delete(id)
}

export function pinCoverDraft(backend: CatalogBackend, id: string, draft: Draft): void {
  let map = drafts.get(backend)
  if (!map) drafts.set(backend, map = new Map())
  if (map.size >= 3) map.delete(map.keys().next().value!)
  map.set(id, draft)
}

export async function readCoverDraft(backend: CatalogBackend, id: string, videoId: number, version?: AggregateVersion) {
  const draft = drafts.get(backend)?.get(id)
  if (!draft || videoId !== draft.videoId || version?.generation !== draft.version.generation ||
      version.revision !== draft.version.revision) throw new Error('影片或所选画面已变化，请重新选取')
  await draft.validate()
  if (drafts.get(backend)?.get(id) !== draft) throw new Error('所选画面已失效，请重新选取')
  return draft.bytes
}
