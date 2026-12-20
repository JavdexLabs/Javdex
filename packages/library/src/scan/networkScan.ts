import { readRootImpact } from '@library/db/mediaLibraryRepo'
import fs from 'node:fs'
import type { MediaLibraryRoot } from '@shared/mediaLibraryTypes'
import { getDb } from '@library/db/database'
import { checkNetworkRoot, MountProblem, networkProblem, pinMount, probeNetworkPath, readNetworkBinding } from './networkMount'

type Root = Readonly<MediaLibraryRoot>

// Keep a mount reference until the scan (including cleanup) has completely settled.
// Failure is sticky for this run, even when a subsequent probe succeeds.
export class NetworkScan {
  private readonly pins = new Map<number, number>()
  private readonly issues = new Map<number, string>()
  private readonly counts = new Map<number, number>()

  async probe(roots: readonly Root[]): Promise<void> {
    await Promise.all(roots.filter(root => root.networkBinding && !this.hasIssue(root)).map(async root => {
      if (!await probeNetworkPath(root.path)) {
        this.skip(root, new MountProblem('网络存储未响应，已暂停本次扫描和清理'))
      }
    }))
  }

  begin(root: Root): boolean {
    if (this.hasIssue(root)) return false
    if (!root.networkBinding) return true
    try {
      const mount = checkNetworkRoot(root)
      this.pins.set(root.id, pinMount(root.path, mount.id))
      return true
    } catch (error) {
      this.skip(root, error)
      return false
    }
  }

  skip(root: Root, error: unknown): void {
    if (!root.networkBinding || this.issues.has(root.id)) return
    const problem = networkProblem(error ?? new MountProblem('扫描期间挂载已变化，请核对来源'))
    this.issues.set(root.id, problem.message)
    getDb().prepare('UPDATE catalog_network_roots SET verified_mount=NULL, empty_permit=NULL, last_issue=? WHERE root_id=? AND binding_id=?')
      .run(problem.message, root.id, root.networkBinding.id)
  }

  hasIssue(root: Root): boolean { return this.issues.has(root.id) }

  summary(): string | null {
    if (!this.issues.size) return null
    return Array.from(this.issues, ([id, message]) => `已跳过目录 #${id}，${message}`).join('。')
  }

  enumerated(root: Root, count: number): void {
    const binding = readNetworkBinding(root.id)!
    const mount = checkNetworkRoot(root, binding)
    if (binding.source && count === 0) {
      if (binding.empty_mount === mount.instance && binding.empty_permit &&
          binding.empty_permit === readRootImpact(root.libraryId, root.id, mount.instance).impactRevision) {
        this.counts.set(root.id, count)
        return
      }
      const db = getDb()
      const affected = db.prepare(`SELECT
        (SELECT count(*) FROM video_resources WHERE root_id=@id AND is_missing=0) +
        (SELECT count(*) FROM pending_scan_resources WHERE root_id=@id) +
        (SELECT count(*) FROM library_unrecognized_files WHERE root_id=@id)`).pluck().get({ id: root.id }) as number
      if (binding.last_count || affected) {
        db.prepare('UPDATE catalog_network_roots SET empty_mount=?,last_count=max(last_count,?) WHERE root_id=?')
          .run(mount.instance, affected, root.id)
        throw new MountProblem('目录意外变空，已冻结清理，请在来源目录核对')
      }
    }
    this.counts.set(root.id, count)
  }

  beforeCleanup(root: Root): void {
    if (!root.networkBinding || this.counts.get(root.id) !== 0) return
    // Someone may have added or reassigned resources since enumeration.
    this.enumerated(root, 0)
  }

  commit(root: Root): void {
    if (!root.networkBinding) return
    const count = this.counts.get(root.id)
    const binding = readNetworkBinding(root.id)!
    const mount = checkNetworkRoot(root, binding)
    if (count == null || this.hasIssue(root)) throw new MountProblem('目录核对未完成')
    const db = getDb()
    if (binding.source && (mount.observedDevice !== binding.last_device || mount.observedInode !== binding.last_inode)) {
      db.prepare(`INSERT INTO catalog_network_root_history(root_id, action, binding_id, source, device, inode)
        VALUES(?, 'reverified', ?, ?, ?, ?)`)
        .run(root.id, binding.binding_id, binding.source, mount.observedDevice, mount.observedInode)
    }
    db.prepare(`UPDATE catalog_network_roots SET verified_mount=?, verified_at=?, last_count=?,
      last_device=?, last_inode=?, last_issue=NULL, empty_mount=NULL, empty_permit=NULL WHERE root_id=? AND binding_id=?`)
      .run(mount.instance, new Date().toISOString(), count, mount.observedDevice, mount.observedInode,
        root.id, root.networkBinding.id)
  }

  close(): void {
    for (const fd of this.pins.values()) fs.closeSync(fd)
    this.pins.clear()
  }
}
