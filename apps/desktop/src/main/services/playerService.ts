import { shell } from 'electron'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  getPrimaryVideoResource,
  getVideoById,
  getVideoResourceInLibrary
} from '@library/db/videoRepo'
import { getMediaLibrary } from '@library/db/mediaLibraryRepo'
import { resourceLocatorRevision } from '@library/catalog/catalogPlay'
import type { PlayResult } from '@shared/libraryTypes'
import type { VideoResource } from '@shared/videoTypes'
import { isHttpStrmResource } from '@shared/videoResourceLinks'
import type { PlayGrant } from '@shared/protocol/play'
import { isStructuredError } from '@shared/protocol/errors'
import type { CatalogBackend } from '../application/catalogBackend'
import { canPlayBuiltinResource, type PlaybackTarget } from '@shared/desktop/playback'
import type { ThisComputerSettings } from '@shared/desktop/settings'
import { playbackStreamUrl } from '../player/strmPlayback'
import { playbackFailure } from '../player/playbackFailure'

interface PlayerServiceDependencies {
  getMediaLibrary: typeof getMediaLibrary
  getVideoById: typeof getVideoById
  getPrimaryVideoResource: typeof getPrimaryVideoResource
  getVideoResourceInLibrary: typeof getVideoResourceInLibrary
  fileExists: (filePath: string) => boolean
  openPath: (filePath: string) => Promise<string>
  openExternal: (url: string) => Promise<void>
  showItemInFolder: (filePath: string) => void
  catalog?: CatalogBackend
  readExternalPlayer?: () => Promise<Pick<ThisComputerSettings, 'playerPath' | 'useSystemPlayer'>>
  readPlayerPreference?: () => Promise<'builtin' | 'external'>
  openBuiltin?: (target: PlaybackTarget) => Promise<PlayResult>
  externalStarted?: (videoId: number, current: () => boolean) => Promise<void>
  spawnPlayer?: (program: string, args: string[]) => Promise<PlayResult>
}

export interface PlayerService {
  playVideo(libraryId: number, videoId: number): Promise<PlayResult>
  openResource(libraryId: number, resourceId: number, videoId?: number, player?: 'external'): Promise<PlayResult>
  revealVideo(libraryId: number, videoId: number): PlayResult | Promise<PlayResult>
  revealResource(libraryId: number, resourceId: number): PlayResult | Promise<PlayResult>
}

function spawnPlayerProgram(program: string, args: string[]): Promise<PlayResult> {
  if (!path.isAbsolute(program)) {
    return Promise.resolve({ ok: false, error: '播放器路径必须是绝对路径' })
  }
  if (!fs.existsSync(program)) {
    return Promise.resolve({ ok: false, error: '找不到播放器程序' })
  }
  const isMacApp = process.platform === 'darwin' && program.toLowerCase().endsWith('.app')
  if (isMacApp && !fs.statSync(program).isDirectory()) {
    return Promise.resolve({ ok: false, error: '所选路径不是应用程序' })
  }
  return new Promise((resolve) => {
    const child = spawn(isMacApp ? '/usr/bin/open' : program, isMacApp ? ['-a', program, ...args] : args, {
      shell: false,
      stdio: 'ignore',
      detached: true
    })
    child.once('error', (error) => resolve({ ok: false, error: error.message }))
    child.once('spawn', () => {
      child.unref()
      resolve({ ok: true })
    })
  })
}

function playError(error: unknown, fallback: string): PlayResult {
  if (isStructuredError(error)) return { ok: false, error: error.message }
  return { ok: false, error: error instanceof Error ? error.message : fallback }
}

export function createPlayerService(
  dependencies: Partial<PlayerServiceDependencies> = {}
): PlayerService {
  const readMediaLibrary = dependencies.getMediaLibrary ?? getMediaLibrary
  const readVideo = dependencies.getVideoById ?? getVideoById
  const readPrimaryResource = dependencies.getPrimaryVideoResource ?? getPrimaryVideoResource
  const readResource = dependencies.getVideoResourceInLibrary ?? getVideoResourceInLibrary
  const fileExists = dependencies.fileExists ?? fs.existsSync
  const openPath = dependencies.openPath ?? ((filePath) => shell.openPath(filePath))
  const openExternal = dependencies.openExternal ?? ((url) => shell.openExternal(url))
  const showItemInFolder =
    dependencies.showItemInFolder ?? ((filePath) => shell.showItemInFolder(filePath))
  const spawnPlayer = dependencies.spawnPlayer ?? spawnPlayerProgram
  const readExternalPlayer = dependencies.readExternalPlayer ?? (async () => ({ playerPath: null, useSystemPlayer: true }))
  const catalog = dependencies.catalog
  const catalogKey = (): string => JSON.stringify([catalog?.mode, catalog?.identity, catalog?.generation])
  const captureOwner = (): (() => boolean) => {
    const key = catalogKey()
    return () => key === catalogKey()
  }
  const staleResult = (): PlayResult => ({ ok: false, error: '资料库已更换，请重新打开影片' })

  function requireActiveMediaLibrary(libraryId: number): PlayResult | null {
    const library = readMediaLibrary(libraryId)
    if (!library) return { ok: false, error: '媒体库不存在' }
    if (library.status !== 'active') {
      return { ok: false, error: '已归档媒体库必须恢复后才能播放或定位资源' }
    }
    return null
  }

  async function openExternalLink(locator: string): Promise<PlayResult> {
    try {
      await openExternal(locator)
      return { ok: true }
    } catch {
      return { ok: false, error: '系统无法打开该资源' }
    }
  }

  async function openExternalStrm(resource: VideoResource, current: () => boolean): Promise<PlayResult> {
    let locator: string
    try { locator = playbackStreamUrl(resource.locator, 'strm') }
    catch (error) { return { ok: false, error: playbackFailure(error, 'strmUrl').message } }
    const { playerPath, useSystemPlayer = !playerPath } = await readExternalPlayer()
    if (!current()) return staleResult()
    if (catalog?.mode !== 'remote' && useSystemPlayer) return openExternalLink(locator)
    if (!playerPath) {
      return { ok: false, error: 'STRM 需要使用内置播放器，或手动指定支持网络播放的外部播放器' }
    }
    return spawnPlayer(playerPath, [locator])
  }

  async function openLocalOrExternal(resource: VideoResource, current: () => boolean): Promise<PlayResult> {
    if (resource.kind === 'local') {
      if (!fileExists(resource.locator)) {
        return { ok: false, fileMissing: true, error: '文件不存在' }
      }
      const { playerPath, useSystemPlayer = !playerPath } = await readExternalPlayer()
      if (!current()) return staleResult()
      if (!useSystemPlayer) {
        return playerPath ? spawnPlayer(playerPath, [resource.locator])
          : { ok: false, error: '请在此电脑设置中指定外部播放器程序' }
      }
      const error = await openPath(resource.locator)
      return error ? { ok: false, error } : { ok: true }
    }
    return openExternalLink(resource.locator)
  }

  async function openPreferred(resource: VideoResource, libraryId: number, videoId: number, current: () => boolean, player?: 'external'): Promise<PlayResult> {
    if (resource.is_missing) return { ok: false, error: '文件已缺失，请重新定位或选择其他资源' }
    if (!current()) return staleResult()
    if (resource.library_id !== libraryId || resource.video_id !== videoId) return { ok: false, error: '资源不属于所选影片或媒体库' }
    const strm = isHttpStrmResource(resource)
    const direct = resource.kind === 'direct' && !strm
    const preference = player ?? (canPlayBuiltinResource(resource) ? await dependencies.readPlayerPreference?.() : undefined)
    if (!current()) return staleResult()
    // The system URL handler is normally a browser. Only pass a video URL to a configured player.
    let directPlayer: string | null = null
    if (direct && preference === 'external') {
      const { playerPath, useSystemPlayer } = await readExternalPlayer()
      if (!current()) return staleResult()
      if (catalog?.mode === 'remote' || !useSystemPlayer) directPlayer = playerPath
      if (!directPlayer && player === 'external') return { ok: false, error: '请先指定支持网络播放的外部播放器' }
    }
    if (preference === 'builtin' || direct && !directPlayer) {
      // The native owner revalidates the target and obtains any remote grant itself.
      // An opening window is not evidence of actual playback and must not mark watch-later as played.
      return dependencies.openBuiltin?.({ libraryId, videoId, resourceId: resource.id })
        ?? { ok: false, error: '内置播放不可用，请显式选择外部播放' }
    }
    let result: PlayResult
    if (directPlayer) {
      let url: string
      try { url = playbackStreamUrl(resource.locator, 'direct') }
      catch (error) { return { ok: false, error: playbackFailure(error, 'directUrl').message } }
      result = await spawnPlayer(directPlayer, [url])
    } else if (strm) result = await openExternalStrm(resource, current)
    else if (catalog?.mode === 'remote') result = await openRemoteResource(libraryId, videoId, resource, current)
    else result = await openLocalOrExternal(resource, current)
    if (result.ok && current()) {
      try { await dependencies.externalStarted?.(videoId, current) }
      catch { console.warn('播放已开始，但未能从稍后观看移出影片') }
    }
    return result
  }

  async function openRemoteResource(
    libraryId: number,
    videoId: number,
    resource: VideoResource & { locatorRevision?: string },
    current: () => boolean
  ): Promise<PlayResult> {
    if (resource.kind === 'web' || resource.kind === 'magnet' || resource.kind === 'ed2k') {
      return openExternalLink(resource.locator)
    }
    const { playerPath } = await readExternalPlayer()
    if (!current()) return staleResult()
    if (!playerPath) {
      return { ok: false, error: '请在此电脑设置中指定播放器程序（例如 mpv）' }
    }
    if (!catalog) return { ok: false, error: '远程播放未装配资料库后端' }
    let handle: string | undefined
    let opened = false
    try {
      const grant = (await catalog.assets.grantPlayback({
        libraryId,
        videoId,
        resourceId: resource.id,
        locatorRevision: resource.locatorRevision ?? resourceLocatorRevision(resource)
      })) as PlayGrant
      handle = grant.playbackHandle
      if (!current()) return staleResult()
      const result = await spawnPlayer(playerPath, [grant.playbackHandle])
      opened = result.ok
      return result
    } catch (error) {
      return playError(error, '无法签发播放凭据')
    } finally {
      if (handle) catalog.finishExternalPlayback?.(handle, opened)
    }
  }

  function revealResource(resource: VideoResource | null): PlayResult {
    if (catalog?.mode === 'remote') {
      return { ok: false, error: '远程模式不能在本机显示文件位置' }
    }
    if (!resource || (resource.kind !== 'local' && !resource.strm_source_path)) {
      return { ok: false, error: '该资源不是本地文件' }
    }
    const sourcePath = resource.kind === 'local' ? resource.locator : resource.strm_source_path
    if (!sourcePath || !fileExists(sourcePath)) {
      return { ok: false, fileMissing: true, error: '文件不存在' }
    }
    showItemInFolder(sourcePath)
    return { ok: true }
  }

  return {
    async playVideo(libraryId, videoId): Promise<PlayResult> {
      const current = captureOwner()
      if (catalog?.mode === 'remote') {
        try {
          const detail = (await catalog.queries.getVideo({
            scope: { kind: 'library', libraryId },
            videoId
          })) as { resources?: Array<VideoResource & { locatorRevision?: string }> } | null
          const primary =
            detail?.resources?.find((resource) => resource.is_primary === 1)
          if (!current()) return staleResult()
          if (!primary) return { ok: false, error: '影片没有可打开的资源' }
          if ((primary.part_number ?? 1) !== 1 || primary.is_missing) return { ok: false, error: '默认版本缺少首盘，请手动选择资源' }
          const resource = await catalog.queries.getResource({
            libraryId,
            videoId,
            resourceId: primary.id
          })
          if (!current()) return staleResult()
          if (!resource || resource.id !== primary.id || !resource.is_primary || (resource.part_number ?? 1) !== 1 || resource.is_missing) {
            return { ok: false, error: '默认版本已变化或首盘不可用，请刷新后手动选择资源' }
          }
          return openPreferred(resource, libraryId, videoId, current)
        } catch (error) {
          return playError(error, '无法读取远程影片资源')
        }
      }
      const libraryError = requireActiveMediaLibrary(libraryId)
      if (libraryError) return libraryError
      if (!readVideo(videoId)) return { ok: false, error: '视频记录不存在' }
      const resource = readPrimaryResource(libraryId, videoId)
      if (!resource) return { ok: false, error: '影片没有可打开的资源' }
      if ((resource.part_number ?? 1) !== 1) return { ok: false, error: '默认版本缺少首盘，请手动选择资源' }
      return openPreferred(resource, libraryId, videoId, current)
    },
    async openResource(libraryId, resourceId, videoId, player): Promise<PlayResult> {
      const current = captureOwner()
      if (catalog?.mode === 'remote') {
        if (videoId == null) return { ok: false, error: '缺少影片编号' }
        try {
          const resource = (await catalog.queries.getResource({
            libraryId,
            videoId,
            resourceId
          })) as (VideoResource & { locatorRevision?: string }) | null
          if (!resource) return { ok: false, error: '资源记录不存在' }
          return openPreferred(resource, libraryId, videoId, current, player)
        } catch (error) {
          return playError(error, '无法读取远程影片资源')
        }
      }
      const libraryError = requireActiveMediaLibrary(libraryId)
      if (libraryError) return libraryError
      const resource = readResource(libraryId, resourceId)
      if (!resource) return { ok: false, error: '资源记录不存在' }
      return openPreferred(resource, libraryId, videoId ?? resource.video_id, current, player)
    },
    revealVideo(libraryId, videoId): PlayResult {
      if (catalog?.mode === 'remote') {
        return { ok: false, error: '远程模式不能在本机显示文件位置' }
      }
      const libraryError = requireActiveMediaLibrary(libraryId)
      if (libraryError) return libraryError
      if (!readVideo(videoId)) return { ok: false, error: '视频记录不存在' }
      return revealResource(readPrimaryResource(libraryId, videoId))
    },
    revealResource(libraryId, resourceId): PlayResult {
      if (catalog?.mode === 'remote') {
        return { ok: false, error: '远程模式不能在本机显示文件位置' }
      }
      const libraryError = requireActiveMediaLibrary(libraryId)
      if (libraryError) return libraryError
      return revealResource(readResource(libraryId, resourceId))
    }
  }
}

const playerService = createPlayerService()

export const playVideo = playerService.playVideo
export const openVideoResource = playerService.openResource
export const revealVideo = playerService.revealVideo
export const revealVideoResource = playerService.revealResource
