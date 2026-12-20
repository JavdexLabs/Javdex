import { getDb } from '@library/db/database'
import { getMediaLibraryRoot } from '@library/db/mediaLibraryRepo'
import { readCatalogIdentity } from '@library/catalog/catalogIdentity'
import { recoverNetworkRenames } from '@library/catalog/catalogFileMaintenance'
import { hasOpenCatalogMaintenance } from '@library/catalog/catalogTasks'
import { enqueueLibraryScan, startLibraryScan } from '@library/catalog/catalogScanRuntime'
import { maintenanceTaskGate } from '@library/scan/maintenanceTaskGate'
import { networkStatus, probeNetworkPath } from '@library/scan/networkMount'

// Recovery is deliberately scoped to the affected roots. An unavailable NAS must
// neither trigger an unrelated local scan nor prevent another library recovering.
export async function recoverNetworkRoots(stopped: () => boolean = () => false): Promise<void> {
  if (maintenanceTaskGate.active || hasOpenCatalogMaintenance() || readCatalogIdentity()?.frozen) return
  const db = getDb()
  const roots = db.prepare(`SELECT r.library_id, r.id, r.path FROM catalog_network_roots n
    JOIN media_library_roots r ON r.id=n.root_id JOIN media_libraries l ON l.id=r.library_id
    WHERE n.source IS NOT NULL AND r.state='active' AND l.status='active'`).all() as { library_id: number; id: number; path: string }[]
  await Promise.all(roots.map(row => probeNetworkPath(row.path)))
  if (stopped() || !db.open || maintenanceTaskGate.active || hasOpenCatalogMaintenance() || readCatalogIdentity()?.frozen) return
  const recover = new Map<number, number[]>()
  const available = new Set<number>()
  for (const row of roots) {
    const root = getMediaLibraryRoot(row.library_id, row.id)
    if (!root?.networkBinding) continue
    const { state } = networkStatus(root)
    if (state === 'online' || state === 'recovering') available.add(root.id)
    if (state === 'offline' || state === 'conflict') {
      db.prepare(`UPDATE catalog_network_roots SET verified_mount=NULL, empty_permit=NULL
        WHERE root_id=? AND (verified_mount IS NOT NULL OR empty_permit IS NOT NULL)`).run(root.id)
    } else if (state === 'recovering') {
      const ids = recover.get(root.libraryId) ?? []
      ids.push(root.id)
      recover.set(root.libraryId, ids)
    }
  }
  await recoverNetworkRenames(available, stopped, db)
  for (const [libraryId, ids] of recover) {
    if (stopped() || !db.open || maintenanceTaskGate.active || hasOpenCatalogMaintenance() || readCatalogIdentity()?.frozen) return
    const { taskId } = enqueueLibraryScan({ libraryId, trigger: 'resume' })
    await startLibraryScan(taskId, ids)
  }
}
