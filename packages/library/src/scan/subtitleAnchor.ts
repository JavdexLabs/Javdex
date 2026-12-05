import path from 'node:path'
import { createHash } from 'node:crypto'
import type { VideoResource } from '@shared/videoTypes'
import { isHttpStrmResource } from '@shared/videoResourceLinks'
import { createAuthorizedMediaLibraryRootFileInspector } from './mediaLibraryRootFileGuard'
import { isStrmFile, readStrmFile } from './strmParser'

export function inspectManagedSubtitleAnchor(resource: VideoResource): { file: string; revision: string } {
  const strm = isHttpStrmResource(resource)
  const candidate = strm ? resource.strm_source_path : resource.kind === 'local' ? resource.locator : null
  if (!candidate || resource.root_id == null) throw new Error('此资源没有受管理的字幕保存目录')
  const { fileRealPath: file, stat } = createAuthorizedMediaLibraryRootFileInspector()(resource.library_id, resource.root_id, candidate)
  if (strm && (!isStrmFile(file) || readStrmFile(file).locator !== resource.locator)) {
    throw new Error('STRM 目标已变化，请重新扫描媒体库')
  }
  const revision = createHash('sha256').update(JSON.stringify([path.normalize(file), stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs])).digest('hex')
  return { file, revision }
}
