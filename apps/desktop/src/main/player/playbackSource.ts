import fs from 'node:fs'
import path from 'node:path'
import { createAuthorizedMediaLibraryRootFileInspector, MediaLibraryRootFileMissingError, MediaLibraryRootFileAccessError } from '@library/scan/mediaLibraryRootFileGuard'
import { resolveCanonicalMediaPath } from '@library/mediaLibraryRootPath'
import { resourceLocatorRevision } from '@library/catalog/catalogPlay'
import { canPlayBuiltinResource, canProbeResolution, playbackDiscs, type PlaybackSnapshot, type PlaybackTarget, type VideoResolution } from '@shared/desktop/playback'
import type { AggregateVersion } from '@shared/protocol/versions'
import { ipcMutation } from '../application/mutationContext'
import type { CatalogBackend } from '../application/catalogBackend'
import { playbackResumeKey } from './playbackResumeStore'
import type { VideoResource } from '@shared/videoTypes'
import { isHttpStrmResource } from '@shared/videoResourceLinks'
import { PlaybackFailure } from './playbackFailure'
import { playbackStreamUrl } from './strmPlayback'

export interface PlaybackSource {
  target: PlaybackTarget
  title: string
  mode: PlaybackSnapshot['source']
  /** Main-only; never spread this object into IPC state. */
  locator: string
  identityKey: string
  revision: string
  projection?: VideoResource['projection']
  /** Only present when quality was blank at open. A subsequent manual edit invalidates this version. */
  qualityVersion?: AggregateVersion
  /** Stable device progress key; deliberately excludes writer epoch and session generation. */
  resumeKey: string
  /** Name from the catalog, never derived from a stream URL. */
  mediaName?: string
  disc?: { version: string; number: number }
  /** Main-only physical file identity; rechecked even for manually imported files. */
  fileIdentity?: string
  /** Physical revision from the catalog host, never exposed to the renderer. */
  coverFileRevision?: string | null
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
  const inspect = async (target: PlaybackTarget, purpose: 'media' | 'metadata' | 'resolution', checkCover = false, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    const identityKey = playbackCatalogKey(backend)
    if (backend.session().state !== 'available') throw new PlaybackFailure(backend.session().state === 'authInvalid' ? 'authorization' : 'connection')
    const context = signal ? { signal } : undefined
    const library = await backend.libraries.get({ libraryId: target.libraryId }, context)
    signal?.throwIfAborted()
    if (!library || library.status !== 'active') throw new PlaybackFailure('library')
    const resource = await backend.queries.getResource(checkCover && library.productionType === 'personal'
      ? { ...target, includeFileRevision: true } : target, context)
    signal?.throwIfAborted()
    if (!resource || resource.is_missing || resource.id !== target.resourceId || resource.video_id !== target.videoId || resource.library_id !== target.libraryId) {
      throw new PlaybackFailure('resource')
    }
    // Plain direct URLs have no catalog directory for sidecar files. Ordinary web pages remain probe-only.
    const supported = purpose === 'resolution' ? canProbeResolution(resource)
      : purpose === 'metadata' ? resource.kind === 'local' || isHttpStrmResource(resource)
        : canPlayBuiltinResource(resource)
    if (!supported) {
      throw new PlaybackFailure('unsupported')
    }
    if (identityKey !== playbackCatalogKey(backend)) throw new PlaybackFailure('identity')
    const stream = resource.kind === 'local' ? null : isHttpStrmResource(resource) ? 'strm' as const : 'direct' as const
    return { resource, identityKey, stream }
  }
  const resolver = {
    // Read the progress key for the selected film without opening a decoder or granting a stream.
    async resumeKey(target: PlaybackTarget) {
      const { resource, stream } = await inspect(target, 'media')
      const revision = resource.locatorRevision ?? resourceLocatorRevision(resource)
      const identity = !stream && backend.mode === 'local' ? inspectFile(resource).fileIdentity : undefined
      return playbackResumeKey(backend.identity, target.resourceId, identity ? JSON.stringify([revision, identity]) : revision)
    },
    async discs(source: PlaybackSource) {
      const { libraryId, videoId, resourceId } = source.target
      const detail = await backend.queries.getVideo({ scope: { kind: 'library', libraryId }, videoId })
      const current = detail?.resources.find(r => r.id === resourceId)
      if (!detail || detail.activeLibraryId !== libraryId || source.identityKey !== playbackCatalogKey(backend)
        || !source.disc || current?.version_key !== source.disc.version || current.part_number !== source.disc.number) {
        throw new PlaybackFailure('identity')
      }
      return playbackDiscs(detail.resources, source.target)
    },
    async resolve(target: PlaybackTarget, purpose: 'media' | 'metadata' | 'resolution' = 'media', onReadError?: () => void): Promise<PlaybackSource> {
      const { resource, identityKey, stream } = await inspect(target, purpose, purpose === 'media')
      const revision = resource.locatorRevision ?? resourceLocatorRevision(resource)
      let locator: string
      let fileIdentity: string | undefined
      if (stream) {
        locator = playbackStreamUrl(resource.locator, stream)
      } else if (backend.mode === 'remote' && purpose === 'metadata') {
        locator = ''
      } else if (backend.mode === 'remote') {
        const grant = await backend.assets.grantPlayback({ ...target, locatorRevision: revision }, { sessionBound: true, ...(onReadError && { onReadError }) })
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
      const mediaName = (stream ? resource.strm_source_path : resource.locator)?.split(/[/\\]/).at(-1)
      return { target, title: resource.display_name || '影片播放', mode: stream ?? backend.mode, locator, identityKey, revision, mediaName,
        coverFileRevision: resource.fileRevision, projection: resource.projection,
        ...(purpose === 'media' && !resource.quality?.trim() && resource.videoVersion && { qualityVersion: resource.videoVersion }),
        ...(resource.version_key && resource.part_number ? { disc: { version: resource.version_key, number: resource.part_number } } : {}),
        resumeKey: playbackResumeKey(backend.identity, target.resourceId, fileIdentity ? JSON.stringify([revision, fileIdentity]) : revision), fileIdentity }
    },
    async fillQuality(source: PlaybackSource, size: VideoResolution, current: () => boolean): Promise<boolean> {
      const version = source.qualityVersion
      if (!version || !current() || source.identityKey !== playbackCatalogKey(backend)) return false
      // Only a device-local file needs a physical identity recheck here. The host
      // validates the catalog locator and version atomically for every source.
      if (source.mode === 'local') await resolver.validate(source)
      if (!current() || source.identityKey !== playbackCatalogKey(backend)) return false
      return backend.videos.fillMissingResourceQuality({
        ...source.target, locatorRevision: source.revision, width: size.width, height: size.height
      }, ipcMutation(undefined, { V: version }))
    },
    release(source: PlaybackSource): void {
      if (source.mode === 'remote' && source.locator) backend.releasePlayback?.(source.locator)
    },
    async validate(source: PlaybackSource, purpose: 'media' | 'resolution' | 'cover' = 'media', signal?: AbortSignal): Promise<void> {
      const { resource, identityKey, stream } = await inspect(source.target, purpose === 'cover' ? 'media' : purpose, purpose === 'cover', signal)
      if (identityKey !== source.identityKey || (stream ?? backend.mode) !== source.mode ||
        (resource.locatorRevision ?? resourceLocatorRevision(resource)) !== source.revision) {
        throw new PlaybackFailure('identity')
      }
      if (stream && playbackStreamUrl(resource.locator, stream) !== source.locator) {
        throw new PlaybackFailure('identity')
      }
      if (source.mode === 'local' && inspectFile(resource).fileIdentity !== source.fileIdentity) {
        throw new PlaybackFailure('identity')
      }
      if (purpose === 'cover' && (source.mode === 'strm' || source.mode === 'remote') &&
        (!source.coverFileRevision || source.coverFileRevision !== resource.fileRevision)) {
        throw new Error('视频文件或 STRM 来源已变化或不可用，请重新扫描后选帧')
      }
    }
  }
  return resolver
}
