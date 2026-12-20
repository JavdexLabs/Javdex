import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { structuredError } from '@shared/protocol/errors'
import { MANAGE_SUBTITLE_MAX_BYTES } from '@shared/protocol/subtitles'
import { inspectSubtitleEntry, subtitlePending, subtitlePendingPath } from '@library/sidecarSubtitles'

const changed = () => structuredError('VERSION_CONFLICT', '字幕已变化，请刷新后重新确认')
const uncertain = () => structuredError('RECOVERY_REQUIRED', '保存结果待核对。请恢复原共享后用相同内容重试，如文件不完整请先核对并移走。')

/** Read the same regular entry through a bounded, non-following handle, including on retry. */
async function readEntry(file: string, limit: number, identity = file) {
  const before = await inspectSubtitleEntry(file, identity)
  if (!before) return null
  if (!before.revision) throw changed()
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    // Opening the reader can flush a delayed SMB close and finalize the write timestamp.
    // Snapshot after open, then require the entry to remain stable throughout the read.
    const entry = await inspectSubtitleEntry(file, identity)
    if (!entry?.revision) throw changed()
    const stat = await handle.stat()
    const linked = await fs.lstat(file)
    if (!linked.isFile() || stat.dev !== linked.dev || stat.ino !== linked.ino) throw changed()
    if (!stat.isFile() || stat.size > limit) throw structuredError('INVALID_INPUT', '字幕文件过大或不可读取')
    const data = Buffer.alloc(stat.size + 1)
    let length = 0
    while (length < data.length) {
      const { bytesRead } = await handle.read(data, length, data.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== stat.size || (await inspectSubtitleEntry(file, identity))?.revision !== entry.revision) throw changed()
    return { revision: entry.revision, data: data.subarray(0, length) }
  } finally { await handle.close() }
}

export async function readPublishedSubtitle(file: string, network: boolean, identity = file) {
  if (await subtitlePending(file)) throw uncertain()
  const entry = await readEntry(file, MANAGE_SUBTITLE_MAX_BYTES, identity)
  if (await subtitlePending(file)) throw uncertain()
  if (!entry) return null
  // SSHFS may expose only whole-second timestamps. Equal size and inode are not a replacement token.
  const revision = network ? createHash('sha256').update(entry.revision).update(entry.data).digest('hex') : entry.revision
  return { ...entry, revision }
}

async function writeNew(file: string, data: Buffer, opened?: () => void) {
  const handle = await fs.open(file, 'wx', 0o600)
  opened?.()
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally { await handle.close() }
}

type Validate = () => Promise<void>

async function verifyContent(file: string, data: Buffer) {
  if (!(await readEntry(file, data.length))?.data.equals(data)) throw uncertain()
}

/**
 * No link, attribute copying or overwriting rename for new network files. A durable
 * guard hides the name from every reader BEFORE wx. After a crash only an explicit
 * retry for this binding, media and exact payload may reconcile the guard. Never
 * unlink the target, even if our handle reported a short write.
 */
export async function createNetworkSubtitle(file: string, data: Buffer, binding: string, validate: Validate) {
  const guard = subtitlePendingPath(file)
  const receipt = (nonce: string) => Buffer.from(nonce + ':' +
    createHash('sha256').update(JSON.stringify([nonce, binding, path.basename(file)])).update(data).digest('hex'))
  let proof = receipt(randomUUID())
  let markerRevision: string | undefined
  const checkGuard = async () => {
    const marker = await readEntry(guard, proof.length)
    if (!marker?.data.equals(proof) || (markerRevision && marker.revision !== markerRevision)) throw uncertain()
    markerRevision = marker.revision
  }
  const release = async () => {
    await validate()
    await checkGuard()
    await fs.unlink(guard)
  }
  let held = false
  let opened = false
  try {
    await validate()
    const recovering = await subtitlePending(file)
    if (recovering) {
      held = true
      const existing = await readEntry(guard, proof.length)
      const nonce = existing?.data.toString('ascii', 0, 36)
      if (!nonce || !existing?.data.equals(receipt(nonce))) throw uncertain()
      proof = existing.data
      markerRevision = existing.revision
    } else {
      await writeNew(guard, proof, () => { held = true })
    }
    await checkGuard()
    const previous = recovering ? await readEntry(file, MANAGE_SUBTITLE_MAX_BYTES) : null
    if (previous) {
      if (!previous.data.equals(data)) throw uncertain()
    } else {
      await validate()
      await checkGuard()
      try {
        await writeNew(file, data, () => { opened = true })
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (opened || !['EEXIST', 'EROFS', 'EPERM', 'EACCES', 'ENOSPC', 'EDQUOT', 'ENAMETOOLONG'].includes(code ?? '')) {
          throw uncertain()
        }
        await release()
        held = false
        throw error
      }
    }
    await verifyContent(file, data)
    await release()
  } catch (error) {
    if (held || opened) throw uncertain()
    throw error
  }
}

/** Only an explicit revision permits atomic replacement of a complete sidecar. */
export async function replaceNetworkSubtitle(file: string, identity: string, data: Buffer, revision: string, validate: Validate) {
  const temporary = path.join(path.dirname(file), `.javdex-subtitle-${randomUUID()}.tmp`)
  let created = false
  let committing = false
  try {
    await validate()
    await writeNew(temporary, data, () => { created = true })
    await verifyContent(temporary, data)
    await validate()
    if ((await readPublishedSubtitle(file, true, identity))?.revision !== revision) throw changed()
    committing = true
    await fs.rename(temporary, file)
    await verifyContent(file, data)
    await validate()
  } catch (error) {
    if (committing) throw uncertain()
    if (created) {
      try {
        await validate()
        await verifyContent(temporary, data)
        await fs.unlink(temporary)
      } catch { /* Leave an unproven temporary file alone. */ }
    }
    throw error
  }
}
