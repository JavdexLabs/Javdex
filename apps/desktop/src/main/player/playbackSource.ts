import fs from 'node:fs'
import path from 'node:path'
import { createAuthorizedMediaLibraryRootFileInspector, MediaLibraryRootFileMissingError, MediaLibraryRootFileAccessError } from '@library/scan/mediaLibraryRootFileGuard'
import { resolveCanonicalMediaPath } from '@library/mediaLibraryRootPath'
import { resourceLocatorRevision } from '@library/catalog/catalogPlay'
import type { PlaybackTarget } from '@shared/desktop/playback'
import type { CatalogBackend } from '../application/catalogBackend'
import { playbackResumeKey } from './playbackResumeStore'
import type { VideoResource } from '@shared/videoTypes'
import { isHttpStrmResource } from '@shared/videoResourceLinks'
import { PlaybackFailure } from './playbackFailure'
import { strmPlaybackUrl } from './strmPlayback'

export interface PlaybackSource {
  target: PlaybackTarget
  title: string
  mode: 'local' | 'remote' | 'strm'
  /** Main-only; never spread this object into IPC state. */
  locator: string
  identityKey: string
  revision: string
  /** Stable device progress key; deliberately excludes writer epoch and session generation. */
  resumeKey: string
  /** Name from the catalog, never derived from a stream URL. */
  mediaName?: string
  /** Main-only physical file identity; rechecked even for manually imported files. */
  fileIdentity?: string
}
export function playbackCatalogKey(backend: CatalogBackend): string {
  const session = backend.session()
  // Remote epochs fence writes across all devices, not this device's playback
  // identity. Its grant and authenticated validation still enforce revocation.
  return JSON.stringify([backend.identity.mode, backend.identity.catalogId, backend.identity.serverId ?? null,
    backend.generation, backend.mode === 'remote' ? null : session.writerEpoch, session.state])
}

export function createPlaybackSourceResolver(backend: CatalogBackend) {
  const inspectFile = (resource: VideoResource): { locator: string; fileIdentity: string } => {
    if (!path.isAbsolute(resource.locator)) throw new PlaybackFailure('file')
    let locator: string
    let stat: fs.Stats
    if (resource.root_id != null) {
      try {
        const checked = createAuthorizedMediaLibraryRootFileInspector()(resource.library_id, resource.root_id, resource.locator)
        locator = checked.fileRealPath; stat = checked.stat
      } catch (error) { throw new PlaybackFailure(error instanceof MediaLibraryRootFileMissingError ? 'missing'
        : error instanceof MediaLibraryRootFileAccessError ? 'file' : 'root') }
    } else {
      // An explicit manual import already authorized this catalog locator. Never accept a renderer path.
      try {
        locator = resolveCanonicalMediaPath(resource.locator).realPath
        stat = fs.statSync(locator)
        if (!stat.isFile()) throw new PlaybackFailure('file')
      } catch (error) {
        if (error instanceof PlaybackFailure) throw error
        const code = (error as NodeJS.ErrnoException).code
        throw new PlaybackFailure(code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'file')
      }
    }
    return { locator, fileIdentity: JSON.stringify([locator, stat.dev, stat.ino, stat.size, stat.mtimeMs]) }
  }
  const inspect = async (target: PlaybackTarget) => {
    const identityKey = playbackCatalogKey(backend)
    if (backend.session().state !== 'available') throw new PlaybackFailure(backend.session().state === 'authInvalid' ? 'authorization' : 'connection')
    const library = await backend.libraries.get({ libraryId: target.libraryId })
    if (!library || library.status !== 'active') throw new PlaybackFailure('library')
    const resource = await backend.queries.getResource(target)
    if (!resource || resource.is_missing || resource.id !== target.resourceId || resource.video_id !== target.videoId || resource.library_id !== target.libraryId) {
      throw new PlaybackFailure('resource')
    }
    const strm = isHttpStrmResource(resource)
    if (resource.kind !== 'local' && !strm) throw new PlaybackFailure('unsupported')
    if (identityKey !== playbackCatalogKey(backend)) throw new PlaybackFailure('identity')
    return { resource, identityKey, strm }
  }
  return {
    async resolve(target: PlaybackTarget, purpose: 'media' | 'metadata' = 'media'): Promise<PlaybackSource> {
      const { resource, identityKey, strm } = await inspect(target)
      const revision = resource.locatorRevision ?? resourceLocatorRevision(resource)
      let locator: string
      let fileIdentity: string | undefined
      if (strm) {
        locator = strmPlaybackUrl(resource.locator)
      } else if (backend.mode === 'remote' && purpose === 'metadata') {
        locator = ''
      } else if (backend.mode === 'remote') {
        const grant = await backend.assets.grantPlayback({ ...target, locatorRevision: revision }, { sessionBound: true })
        let url: URL
        try {
          url = new URL(grant.playbackHandle)
          if (grant.resourceId !== target.resourceId || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
            throw new PlaybackFailure('grant')
          if (identityKey !== playbackCatalogKey(backend)) throw new PlaybackFailure('identity')
        } catch (error) {
          backend.releasePlayback?.(grant.playbackHandle)
          throw error instanceof PlaybackFailure ? error : new PlaybackFailure('grant')
        }
        locator = grant.playbackHandle
      } else {
        const checked = inspectFile(resource)
        locator = checked.locator; fileIdentity = checked.fileIdentity
      }
      if (identityKey !== playbackCatalogKey(backend)) throw new PlaybackFailure('identity')
      const mediaName = (resource.strm_source_path ?? resource.locator).split(/[/\\]/).at(-1)
      return { target, title: resource.display_name || '影片播放', mode: strm ? 'strm' : backend.mode, locator, identityKey, revision, mediaName,
        resumeKey: playbackResumeKey(backend.identity, target.resourceId, fileIdentity ? JSON.stringify([revision, fileIdentity]) : revision), fileIdentity }
    },
    release(source: PlaybackSource): void {
      if (source.mode === 'remote' && source.locator) backend.releasePlayback?.(source.locator)
    },
    async validate(source: PlaybackSource): Promise<void> {
      const { resource, identityKey, strm } = await inspect(source.target)
      if (identityKey !== source.identityKey || (strm ? 'strm' : backend.mode) !== source.mode ||
        (resource.locatorRevision ?? resourceLocatorRevision(resource)) !== source.revision) {
        throw new PlaybackFailure('identity')
      }
      if (source.mode === 'strm' && strmPlaybackUrl(resource.locator) !== source.locator) {
        throw new PlaybackFailure('identity')
      }
      if (source.mode === 'local' && inspectFile(resource).fileIdentity !== source.fileIdentity) {
        throw new PlaybackFailure('identity')
      }
    }
  }
}
