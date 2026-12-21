import path from 'node:path'
import type Database from 'better-sqlite3'
import type { ManageOperationId } from '@shared/manage/operations'
import type { NetworkRootCommit, NetworkRootPreviewRequest } from '@shared/networkRoot'
import { structuredError } from '@shared/protocol/errors'
import { mountSelection } from '@library/scan/mountSelection'
import { probeNetworkPath, probeResourceMount } from '@library/scan/networkMount'

type Selection = { mountSelectionId: string; relativePath?: string }

async function checkSelection(input: Selection): Promise<void> {
  const { configured, segments } = mountSelection(input.mountSelectionId, input.relativePath)
  if (!await probeNetworkPath(path.join(configured, ...segments))) {
    throw structuredError('ROOT_OFFLINE', '网络存储未响应或无法核验，请检查挂载、协议版本和目录权限')
  }
}

// Only touch the selected resource or roots. A broken NAS must not stall
// unrelated management requests or playback from other storage.
export function probeManageStorage(operation: ManageOperationId, value: unknown, db: Database.Database) {
  if (process.platform !== 'linux') return
  const input = value as { libraryId: number; resourceId: number; rootId?: number }
  if (operation === 'play.grant' || operation === 'libraries.fillCover' || operation.startsWith('subtitles.')) {
    return probeResourceMount(db, input.libraryId, input.resourceId)
  }
  if (operation === 'libraries.browseMount') {
    const selection = value as Selection
    return selection.mountSelectionId ? checkSelection(selection) : undefined
  }
  if (operation === 'libraries.addRoot') return checkSelection((value as { root: Selection }).root)
  if (operation === 'libraries.create') {
    const { remoteRoots } = value as { remoteRoots?: Selection[] }
    return remoteRoots?.length ? Promise.all(remoteRoots.map(checkSelection)) : undefined
  }

  let ids: number[]
  let rootId: number | undefined
  if (operation === 'libraries.networkPreview' || operation === 'libraries.networkCommit') {
    const request = operation === 'libraries.networkPreview' ? value as NetworkRootPreviewRequest : (value as NetworkRootCommit).request
    if (request.action === 'add' || request.action === 'create') return checkSelection(request)
    ids = [request.libraryId]
    rootId = request.rootId
  } else if (operation === 'libraries.restore' || operation === 'libraries.updateRoot') {
    if (operation === 'libraries.updateRoot' && (value as { state?: string }).state !== 'active') return
    const targets = input.rootId
      ? db.prepare('SELECT path FROM media_library_roots WHERE library_id=? AND id=?').all(input.libraryId, input.rootId)
      : db.prepare("SELECT path FROM media_library_roots WHERE library_id=? AND state='archived'").all(input.libraryId)
    return Promise.all((targets as { path: string }[]).map(async root => {
      if (!await probeNetworkPath(root.path)) throw structuredError('ROOT_OFFLINE', '网络存储未响应，请恢复挂载后再启用')
    }))
  } else if (operation === 'libraries.get' ||
      operation === 'libraries.removeRoot' || operation === 'libraries.removeRootPreview') {
    ids = [input.libraryId]
    rootId = input.rootId
  } else if (operation.startsWith('files.')) {
    ids = [input.libraryId]
    rootId = (value as { location: { rootId: number } }).location.rootId
  } else if (operation === 'nfo.plan') {
    ids = (value as { libraryIds: number[] }).libraryIds
  } else return

  const roots = db.prepare('SELECT path FROM media_library_roots WHERE library_id=? AND id=?')
  const network = db.prepare('SELECT r.path FROM catalog_network_roots n JOIN media_library_roots r ON r.id=n.root_id WHERE r.library_id=?')
  const paths = ids.flatMap(id => rootId ? roots.all(id, rootId) : network.all(id)) as { path: string }[]
  if (paths.length) return Promise.all(paths.map(item => probeNetworkPath(item.path)))
}
