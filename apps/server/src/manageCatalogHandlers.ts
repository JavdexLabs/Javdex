import { videoNoteTransfer } from '@library/catalog/videoNoteTransfer'
import { videoNoteService } from '@library/catalog/videoNoteService'
import { changeCatalogClipPlaylist, shiftCatalogNotes, importCatalogNotes, bulkCatalogNotes, createCatalogNote, moveCatalogNote, purgeCatalogNote, updateCatalogNote } from '@library/catalog/catalogVideoNotes'
import { networkStatus } from '@library/scan/networkMount'
import { coverTargets, fillRemoteCover } from '@library/catalog/remotePersonalCovers'
import { remoteCoverDetail } from '@library/db/personalCoverSettings'
import { createLibraryFromMounts } from '@library/scan/networkRootService'
import { editCatalogActress } from '@library/catalog/catalogActressEdit'
import type Database from 'better-sqlite3'
import path from 'node:path'
import { getDb } from '@library/db/database'
import { createHomeDiscoveryRepo } from '@library/db/homeDiscoveryRepo'
import { scopedVideoCatalogRepo } from '@library/db/scopedVideoCatalogRepo'
import { videoCardsByIds, getVideoResourceInLibrary } from '@library/db/videoRepo'
import { listCatalogVideoSources } from '@library/catalog/catalogVideoSources'
import type { ScopedStoredVideoDetail } from '@shared/catalogTypes'
import { projectVideoDetail } from '@library/catalog/videoDetailProjection'
import { resourceLocatorRevision } from '@library/catalog/catalogPlay'
import { managedMediaRevision } from '@library/scan/managedMediaAnchor'
import {
  getMediaLibraryDetail,
  getMediaLibraryRoot,
  MediaLibraryRepoError
} from '@library/db/mediaLibraryRepo'
import {
  addVideoToPlaylist,
  getPlaylistDetail,
  getPlaylistMetadata,
  getPlaylistPage,
  listPlaylistVideoPage,
  listPlaylists,
  listPlaylistsForVideo,
  removeVideoFromPlaylist
} from '@library/db/playlistRepo'
import { videoSelectionCards, videoSelectionPage } from '@library/db/videoSelectionPage'
import { listPlaylistBrowsePage } from '@library/db/playlistListPageRepo'
import { tagQueryService } from '@library/catalog/tagQueryService'
import { actressQueryService } from '@library/catalog/actressQueryService'
import { actressMaintenanceService } from '@library/catalog/actressMaintenanceService'
import { recordActressScrapeFailure } from '@library/db/actressRepo'
import { actressIdentityConflictWorkflow } from '@library/catalog/actressIdentityConflictWorkflow'
import { classificationQueryService } from '@library/catalog/classificationQueryService'
import { classificationMaintenanceService } from '@library/catalog/classificationMaintenanceService'
import { catalogVideoCommands } from '@library/catalog/catalogVideoCommands'
import { deletePlaylist, savePlaylistSelection } from '@library/catalog/playlistService'
import {
  createMediaLibraryService,
  createMediaLibraryServiceDependencies
} from '@library/catalog/mediaLibraryService'
import {
  commitCatalogMutation
} from '@library/catalog/catalogOperations'
import {
  assertExpectedActressVersion,
  assertExpectedClassificationVersion,
  assertExpectedPlaylistVersion,
  readActressAggregateVersion,
  readClassificationAggregateVersion,
  readPlaylistAggregateVersion,
  readVideoAggregateVersion
} from '@library/catalog/catalogAggregateVersion'
import { structuredError } from '@shared/protocol/errors'
import type { ExpectedVersions } from '@shared/protocol/versions'
import type { ManageOperationId } from '@shared/manage/operations'
import type { CatalogImageRef } from '@shared/protocol/uploads'
import type { VideoResource } from '@shared/videoTypes'
import type { ActressEditInput, ActressGenderFilter, ActressListQuery, ActressListSortBy } from '@shared/actressTypes'
import type { TagOptionsQuery, SortDir } from '@shared/commonTypes'
import type { GlobalSearchInput } from '@shared/catalogTypes'
import type {
  ClassificationEntityRef,
  ClassificationPageQuery,
  DirectorProfileInput,
  OrganizationCreateInput,
  OrganizationRole,
  OrganizationUpdateInput,
  SeriesProfileInput,
  SeriesUpdateInput
} from '@shared/classificationTypes'
import {
  DEFAULT_AUTO_PERSONAL_COVER,
  type CatalogScope,
  type CreateMediaLibraryInput,
  type MediaLibraryConfigPatch,
  type MediaLibraryPatch
} from '@shared/mediaLibraryTypes'
import type { PlaylistListQuery, PlaylistPageQuery } from '@shared/playlistTypes'
import { remainderHandlers } from './manageCatalogRemainder'
import { maintenanceHandlers } from './manageCatalogMaintenance'
import { scrapeHandlers } from './manageCatalogScrape'
import { requireManageBrowserSurface } from './manageBrowser'

export interface ManageEnvelope {
  serverId?: string
  catalogId?: string
  writerEpoch?: number
  operationId?: string
  expectedVersions?: ExpectedVersions
  input: unknown
}

export const CATALOG_NOT_HANDLED: unique symbol = Symbol('catalog-not-handled')

export interface HandlerArgs {
  operation: ManageOperationId
  envelope: ManageEnvelope
  auth: { epoch: number; claimId?: string }
  database?: Database.Database
}

export type CatalogHandler = (args: HandlerArgs) => unknown | Promise<unknown>

function requireCoverDevice(input: MediaLibraryPatch, claimId?: string): void {
  const enabled = input.autoPersonalCover ?? (input.productionType === 'personal' && DEFAULT_AUTO_PERSONAL_COVER)
  if (enabled && !claimId) throw structuredError('AUTH_REQUIRED', '请先连接可信设备')
}

const mediaLibraries = createMediaLibraryService(
  createMediaLibraryServiceDependencies({
    isVideoScraperRunnable: () => true
  })
)

export function catalogDb(database?: Database.Database): Database.Database {
  return database ?? getDb()
}

export function requireMutation(envelope: ManageEnvelope): {
  operationId: string
  writerEpoch: number
  expectedVersions: ExpectedVersions
} {
  if (!envelope.operationId || envelope.writerEpoch === undefined || !envelope.expectedVersions) {
    throw structuredError('INVALID_INPUT', '写入请求缺少操作包络')
  }
  return {
    operationId: envelope.operationId,
    writerEpoch: envelope.writerEpoch,
    expectedVersions: envelope.expectedVersions
  }
}

function spreadMutation<T>(receipt: unknown, data: T): unknown {
  if (typeof data === 'boolean') return { receipt, ok: data }
  if (typeof data === 'number') return { receipt, id: data }
  if (data && typeof data === 'object') return { receipt, ...data }
  return { receipt, data }
}

function projectRemoteResourcePath(
  libraryId: number,
  rootId: number | null,
  value: string | null
): string | null {
  if (!value || !path.isAbsolute(value)) return value
  const root = rootId == null || libraryId < 1 ? null : getMediaLibraryRoot(libraryId, rootId)
  if (!root) return path.basename(value)
  const relative = [root.path, root.realPath]
    .filter((base): base is string => Boolean(base))
    .map((base) => path.relative(base, value))
    .find((candidate) =>
      candidate &&
      !path.isAbsolute(candidate) &&
      candidate !== '..' &&
      !candidate.startsWith(`..${path.sep}`)
    )
  if (relative) return relative.split(path.sep).join('/')
  return path.basename(value)
}

function projectRemoteResource(libraryId: number, resource: VideoResource): VideoResource {
  if (resource.kind === 'local') {
    return {
      ...resource,
      locator: projectRemoteResourcePath(libraryId, resource.root_id, resource.locator) ?? resource.locator,
      strm_source_path: projectRemoteResourcePath(libraryId, resource.root_id, resource.strm_source_path)
    }
  }
  return {
    ...resource,
    strm_source_path: projectRemoteResourcePath(libraryId, resource.root_id, resource.strm_source_path)
  }
}

/** Match desktop detail fields while keeping server paths out of presentation data. */
export function projectRemoteVideoDetail(detail: ScopedStoredVideoDetail) {
  return projectVideoDetail(detail, {
    projectResource: resource => projectRemoteResource(detail.activeLibraryId, resource)
  })
}

export function commit<T>(args: HandlerArgs, work: () => T): unknown {
  const mutation = requireMutation(args.envelope)
  const result = commitCatalogMutation(
    {
      operationId: mutation.operationId,
      operation: args.operation,
      expectedVersions: mutation.expectedVersions,
      input: args.envelope.input,
      writerEpoch: args.auth.epoch
    },
    work,
    args.database
  )
  return spreadMutation(result.receipt, result.data)
}


export function runLibrary<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (error instanceof MediaLibraryRepoError) {
      if (error.code === 'REVISION_CONFLICT') {
        throw structuredError('VERSION_CONFLICT', error.message)
      }
      throw structuredError('INVALID_INPUT', error.message)
    }
    throw error
  }
}

export function requireLibraryRevision(expected: ExpectedVersions, scope: 'L' | 'C', operationId: string): number {
  const version = expected[scope]
  if (!version) {
    throw structuredError(
      'INVALID_INPUT',
      scope === 'L' ? '媒体库更新需要 L 版本' : '媒体库配置需要 C 版本',
      { field: `expectedVersions.${scope}` },
      operationId
    )
  }
  return version.revision
}


const handlers: Partial<Record<ManageOperationId, CatalogHandler>> = {
  'home.search'(args) {
    const input = args.envelope.input as GlobalSearchInput
    return createHomeDiscoveryRepo({ database: catalogDb(args.database) }).search(input)
  },
  'videos.selectionCards'(args) {
    return videoSelectionCards(args.envelope.input as Parameters<typeof videoSelectionCards>[0], catalogDb(args.database))
  },
  'videos.selectionPage'(args) {
    return videoSelectionPage(args.envelope.input as Parameters<typeof videoSelectionPage>[0], catalogDb(args.database))
  },
  'videos.cardsByIds'(args) {
    const { videoIds } = args.envelope.input as { videoIds: number[] }
    return videoCardsByIds(videoIds, catalogDb(args.database))
  },
  'videos.years'(args) {
    const input = args.envelope.input as { scope: CatalogScope }
    return scopedVideoCatalogRepo.listYears(input.scope)
  },
  'videos.sources'(args) {
    return listCatalogVideoSources(args.envelope.input as Parameters<typeof listCatalogVideoSources>[0])
  },
  'videos.getResource'(args) {
    const input = args.envelope.input as { libraryId: number; videoId: number; resourceId: number; includeFileRevision?: boolean }
    const resource = getVideoResourceInLibrary(input.libraryId, input.resourceId)
    if (!resource || resource.video_id !== input.videoId) return null
    return {
      ...projectRemoteResource(input.libraryId, resource),
      locatorRevision: resourceLocatorRevision(resource),
      ...(!resource.quality?.trim() && { videoVersion: readVideoAggregateVersion(resource.video_id, args.database) ?? undefined }),
      ...(input.includeFileRevision && { fileRevision: managedMediaRevision(resource) })
    }
  },
  'videos.setRating'(args) {
    const mutation = requireMutation(args.envelope)
    const result = catalogVideoCommands.setRating(args.envelope.input as Parameters<typeof catalogVideoCommands.setRating>[0], { ...mutation, writerEpoch: args.auth.epoch, database: args.database })
    return { receipt: result.receipt, ...result.data }
  },
  'videos.clearMeta'(args) {
    const mutation = requireMutation(args.envelope)
    const result = catalogVideoCommands.clearMeta(args.envelope.input as Parameters<typeof catalogVideoCommands.clearMeta>[0], { ...mutation, writerEpoch: args.auth.epoch, database: args.database })
    return { receipt: result.receipt, ...result.data }
  },
  'videos.markScrapeSuccess'(args) {
    const mutation = requireMutation(args.envelope)
    const result = catalogVideoCommands.markScrapeSuccess(args.envelope.input as Parameters<typeof catalogVideoCommands.markScrapeSuccess>[0], { ...mutation, writerEpoch: args.auth.epoch, database: args.database })
    return { receipt: result.receipt, ...result.data }
  },
  'videos.markScrapeFailed'(args) {
    const mutation = requireMutation(args.envelope)
    const result = catalogVideoCommands.markScrapeFailed(args.envelope.input as Parameters<typeof catalogVideoCommands.markScrapeFailed>[0], { ...mutation, writerEpoch: args.auth.epoch, database: args.database })
    return { receipt: result.receipt, ...result.data }
  },
  'videos.deleteSample'(args) {
    const mutation = requireMutation(args.envelope)
    const result = catalogVideoCommands.deleteSample(args.envelope.input as Parameters<typeof catalogVideoCommands.deleteSample>[0], { ...mutation, writerEpoch: args.auth.epoch, database: args.database })
    return { receipt: result.receipt, ...result.data }
  },
  'videos.addManualTag'(args) {
    const mutation = requireMutation(args.envelope)
    const result = catalogVideoCommands.addManualTag(args.envelope.input as Parameters<typeof catalogVideoCommands.addManualTag>[0], { ...mutation, writerEpoch: args.auth.epoch, database: args.database })
    return { receipt: result.receipt, ...result.data }
  },
  'videos.addExistingManualTag'(args) {
    const mutation = requireMutation(args.envelope)
    const result = catalogVideoCommands.addExistingManualTag(args.envelope.input as Parameters<typeof catalogVideoCommands.addExistingManualTag>[0], { ...mutation, writerEpoch: args.auth.epoch, database: args.database })
    return { receipt: result.receipt, ...result.data }
  },
  'videos.removeManualTag'(args) {
    const mutation = requireMutation(args.envelope)
    const result = catalogVideoCommands.removeManualTag(args.envelope.input as Parameters<typeof catalogVideoCommands.removeManualTag>[0], { ...mutation, writerEpoch: args.auth.epoch, database: args.database })
    return { receipt: result.receipt, ...result.data }
  },
  'tags.list'() {
    return tagQueryService.list()
  },
  'tags.listManual'() {
    return tagQueryService.listManual()
  },
  'tags.labels'(args) {
    const input = args.envelope.input as { ids: number[] }
    return tagQueryService.labels(input.ids)
  },
  'tags.filterOptions'(args) {
    return tagQueryService.filterOptions(args.envelope.input as TagOptionsQuery)
  },
  'tags.manualOptions'(args) {
    return tagQueryService.manualOptions(args.envelope.input as TagOptionsQuery)
  },
  'actresses.list'(args) {
    const input = args.envelope.input as {
      search?: string
      gender?: ActressGenderFilter
      sortBy?: string
      sortDir?: SortDir
    }
    return actressQueryService.listLegacy(
      input.search,
      input.gender,
      input.sortBy as ActressListSortBy | undefined,
      input.sortDir
    )
  },
  'actresses.listPage'(args) {
    return actressQueryService.listActresses(args.envelope.input as ActressListQuery)
  },
  'actresses.pickerPage'(args) {
    return actressQueryService.listPicker(args.envelope.input as { search?: string; limit?: number; offset?: number })
  },
  'actresses.pickerGet'(args) {
    const input = args.envelope.input as { actressId: number }
    return actressQueryService.getPicker(input.actressId)
  },
  'actresses.testTargetPage'(args) {
    return actressQueryService.listTestTargets(
      args.envelope.input as { search?: string; limit?: number; offset?: number }
    )
  },
  'actresses.mergeCandidates'(args) {
    return actressQueryService.listMergeCandidates(
      args.envelope.input as { keepId: number; search?: string; limit?: number; offset?: number }
    )
  },
  'actresses.get'(args) {
    const input = args.envelope.input as { actressId: number }
    return actressQueryService.getActress(input.actressId)
  },
  'actresses.profile'(args) {
    const input = args.envelope.input as { actressId: number }
    return actressQueryService.getProfile(input.actressId)
  },
  'actresses.metadata'(args) {
    const input = args.envelope.input as { actressId: number }
    return actressQueryService.getMetadata(input.actressId)
  },
  'actresses.videoPage'(args) {
    const input = args.envelope.input as { actressId: number; withCover?: boolean; limit?: number; offset?: number }
    return actressQueryService.listVideos(input.actressId, input)
  },
  'actresses.galleryPage'(args) {
    const input = args.envelope.input as { actressId: number; anchorId?: number; localOnly?: boolean; limit?: number; offset?: number }
    return actressQueryService.listGallery(input.actressId, input)
  },
  'actresses.avatarSourceInfo'(args) {
    const input = args.envelope.input as { actressId: number }
    return actressQueryService.getAvatarSourceInfo(input.actressId)
  },
  'actresses.deletePreview'(args) {
    const input = args.envelope.input as { ids: number[] }
    return actressMaintenanceService.previewDelete({ ids: input.ids })
  },
  'actresses.edit'(args) {
    const input = args.envelope.input as {
      actressId: number
      fields: Omit<ActressEditInput, 'avatar'> & { avatar?: CatalogImageRef }
    }
    const mutation = requireMutation(args.envelope)
    const { avatar, ...fields } = input.fields
    const result = editCatalogActress({
      actressId: input.actressId, fields, ...(avatar ? { avatarRef: avatar } : {})
    }, { ...mutation, writerEpoch: args.auth.epoch, database: args.database })
    return { receipt: result.receipt, ...result.data }
  },
  'actresses.delete'(args) {
    const input = args.envelope.input as {
      actressId: number
      mode: 'only-unlinked' | 'unlink-videos-and-delete'
    }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedActressVersion(
        input.actressId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      return actressMaintenanceService.deleteActresses({ ids: [input.actressId], mode: input.mode })
    })
  },
  'actresses.deleteBatch'(args) {
    const input = args.envelope.input as {
      ids: number[]
      mode: 'only-unlinked' | 'unlink-videos-and-delete'
    }
    return commit(args, () => actressMaintenanceService.deleteActresses(input))
  },
  'actresses.clearMeta'(args) {
    const input = args.envelope.input as { actressId: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedActressVersion(
        input.actressId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      const ok = actressMaintenanceService.clearMetadata(input.actressId)
      return {
        ok,
        versions: { A: readActressAggregateVersion(input.actressId, args.database)! }
      }
    })
  },
  'actresses.merge'(args) {
    const input = args.envelope.input as { retainedActressId: number; sourceActressId: number; mainNameActressId?: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedActressVersion(
        input.retainedActressId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      const ok = actressMaintenanceService.mergeActresses({
        keepId: input.retainedActressId,
        mergeId: input.sourceActressId,
        mainNameFrom: input.mainNameActressId === input.sourceActressId ? 'merge' : 'keep'
      })
      return {
        ok,
        versions: { A: readActressAggregateVersion(input.retainedActressId, args.database)! }
      }
    })
  },
  'actresses.markScrapeSuccess'(args) {
    const input = args.envelope.input as { actressId: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedActressVersion(
        input.actressId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      const ok = actressMaintenanceService.markScrapeSucceeded(input.actressId)
      return {
        ok,
        versions: { A: readActressAggregateVersion(input.actressId, args.database)! }
      }
    })
  },
  'actresses.markScrapeFailed'(args) {
    const input = args.envelope.input as { actressId: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedActressVersion(
        input.actressId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      recordActressScrapeFailure(input.actressId)
      return {
        ok: true,
        versions: { A: readActressAggregateVersion(input.actressId, args.database)! }
      }
    })
  },
  'actresses.deleteGallery'(args) {
    const input = args.envelope.input as { actressId: number; assetId: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedActressVersion(
        input.actressId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      const ok = actressMaintenanceService.deleteGalleryImage(input.actressId, input.assetId)
      return {
        ok,
        versions: { A: readActressAggregateVersion(input.actressId, args.database)! }
      }
    })
  },
  'actressConflicts.list'() {
    return actressIdentityConflictWorkflow.listConflictGroups()
  },
  'actressConflicts.queuePage'(args) {
    return actressIdentityConflictWorkflow.pageConflictQueue(
      args.envelope.input as { limit?: number; offset?: number; anchorName?: string }
    )
  },
  'actressConflicts.get'(args) {
    const input = args.envelope.input as { pendingId: number } | { normalizedName: string }
    if ('normalizedName' in input) {
      return actressIdentityConflictWorkflow.getConflictGroup(input.normalizedName)
    }
    const row = catalogDb(args.database)
      .prepare(
        'SELECT normalized_name FROM pending_actress_scrape_conflicts WHERE pending_scrape_id = ? ORDER BY id LIMIT 1'
      )
      .get(input.pendingId) as { normalized_name: string } | undefined
    if (!row) return null
    return actressIdentityConflictWorkflow.getConflictGroup(row.normalized_name)
  },
  'actressConflicts.count'() {
    return actressIdentityConflictWorkflow.countPendingReviewItems()
  },
  'actressConflicts.summary'() {
    return actressIdentityConflictWorkflow.getConflictReviewSummary()
  },
  'organizations.list'(args) {
    return classificationQueryService.listOrganizations(
      args.envelope.input as { role: OrganizationRole; search?: string }
    )
  },
  'organizations.page'(args) {
    return classificationQueryService.listOrganizationsPage(
      args.envelope.input as { role: OrganizationRole; search?: string; limit?: number; offset?: number }
    )
  },
  'organizations.get'(args) {
    const input = args.envelope.input as { organizationId: number; role?: OrganizationRole }
    if (input.role) return classificationQueryService.getOrganization(input.organizationId, input.role)
    return (
      classificationQueryService.getOrganization(input.organizationId, 'maker') ??
      classificationQueryService.getOrganization(input.organizationId, 'publisher')
    )
  },
  'organizations.options'(args) {
    const input = args.envelope.input as { search?: string }
    return classificationQueryService.listOrganizationOptions(input.search)
  },
  'organizations.mergeOptions'(args) {
    const input = args.envelope.input as { organizationId?: number; search?: string }
    return classificationQueryService
      .listOrganizationMergeOptions(input.search)
      .filter((row) => row.id !== input.organizationId)
  },
  'organizations.create'(args) {
    const input = args.envelope.input as OrganizationCreateInput
    return commit(args, () => {
      const id = classificationMaintenanceService.createOrganization(input)
      return {
        id,
        versions: { F: readClassificationAggregateVersion('organization', id, args.database)! }
      }
    })
  },
  'organizations.update'(args) {
    const input = args.envelope.input as { organizationId: number } & OrganizationUpdateInput
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedClassificationVersion(
        'organization',
        input.organizationId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      const { organizationId, ...fields } = input
      const ok = classificationMaintenanceService.updateOrganization(organizationId, fields)
      return {
        ok,
        versions: { F: readClassificationAggregateVersion('organization', organizationId, args.database)! }
      }
    })
  },
  'directors.list'(args) {
    return classificationQueryService.listDirectors(args.envelope.input as { search?: string })
  },
  'directors.page'(args) {
    return classificationQueryService.listDirectorsPage(
      args.envelope.input as { search?: string; limit?: number; offset?: number }
    )
  },
  'directors.get'(args) {
    const input = args.envelope.input as { directorId: number }
    return classificationQueryService.getDirector(input.directorId)
  },
  'directors.options'(args) {
    const input = args.envelope.input as { search?: string }
    return classificationQueryService.listDirectorOptions(input.search)
  },
  'directors.create'(args) {
    const input = args.envelope.input as DirectorProfileInput
    return commit(args, () => {
      const id = classificationMaintenanceService.createDirector(input)
      return {
        id,
        versions: { F: readClassificationAggregateVersion('director', id, args.database)! }
      }
    })
  },
  'directors.update'(args) {
    const input = args.envelope.input as { directorId: number } & DirectorProfileInput
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedClassificationVersion(
        'director',
        input.directorId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      const { directorId, ...fields } = input
      const ok = classificationMaintenanceService.updateDirector(directorId, fields)
      return {
        ok,
        versions: { F: readClassificationAggregateVersion('director', directorId, args.database)! }
      }
    })
  },
  'series.list'(args) {
    return classificationQueryService.listSeries(args.envelope.input as { search?: string })
  },
  'series.page'(args) {
    return classificationQueryService.listSeriesPage(
      args.envelope.input as { search?: string; limit?: number; offset?: number }
    )
  },
  'series.get'(args) {
    const input = args.envelope.input as { seriesId: number }
    return classificationQueryService.getSeries(input.seriesId)
  },
  'series.options'(args) {
    const input = args.envelope.input as { search?: string }
    return classificationQueryService.listSeriesOptions(input.search)
  },
  'series.create'(args) {
    const input = args.envelope.input as { mainName: string; organizationId?: number | null }
    return commit(args, () => {
      const profile: SeriesProfileInput = {
        mainName: input.mainName,
        ownerOrganizationId: input.organizationId ?? null
      }
      const id = classificationMaintenanceService.createSeries(profile)
      return {
        id,
        versions: { F: readClassificationAggregateVersion('series', id, args.database)! }
      }
    })
  },
  'series.update'(args) {
    const input = args.envelope.input as {
      seriesId: number
      mainName: string
      organizationId?: number | null
    }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedClassificationVersion(
        'series',
        input.seriesId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      const fields: SeriesUpdateInput = {
        mainName: input.mainName,
        ownerOrganizationId: input.organizationId
      }
      const ok = classificationMaintenanceService.updateSeries(input.seriesId, fields)
      return {
        ok,
        versions: { F: readClassificationAggregateVersion('series', input.seriesId, args.database)! }
      }
    })
  },
  'classificationImages.page'(args) {
    const input = args.envelope.input as { entity: ClassificationEntityRef } & ClassificationPageQuery
    const { entity, ...query } = input
    return classificationQueryService.listImageCandidatesPage(entity, query)
  },
  'classificationImages.candidates'(args) {
    const input = args.envelope.input as { entity: ClassificationEntityRef }
    return classificationQueryService.listImageCandidates(input.entity)
  },
  'notes.tags'({ envelope }) {
    return videoNoteService.tags(envelope.input as Parameters<typeof videoNoteService.tags>[0])
  },
  'notes.previewShift'({ envelope }) {
    return videoNoteService.previewShift(envelope.input as Parameters<typeof videoNoteService.previewShift>[0])
  },
  'notes.shift'({ envelope, auth, database }) {
    return shiftCatalogNotes(envelope.input as Parameters<typeof shiftCatalogNotes>[0], { ...requireMutation(envelope), writerEpoch: auth.epoch, database })
  },
  'notes.exportNotes'({ envelope }) {
    return videoNoteTransfer.exportNotes(envelope.input as Parameters<typeof videoNoteTransfer.exportNotes>[0])
  },
  'notes.previewImport'({ envelope }) {
    return videoNoteTransfer.previewImport(envelope.input as Parameters<typeof videoNoteTransfer.previewImport>[0])
  },
  'notes.importNotes'({ envelope, auth, database }) {
    return importCatalogNotes(envelope.input as Parameters<typeof importCatalogNotes>[0], { ...requireMutation(envelope), writerEpoch: auth.epoch, database })
  },
  'notes.playlists'({ envelope }) {
    return videoNoteService.playlists(envelope.input as Parameters<typeof videoNoteService.playlists>[0])
  },
  'notes.changePlaylist'({ envelope, auth, database }) {
    return changeCatalogClipPlaylist(envelope.input as Parameters<typeof changeCatalogClipPlaylist>[0],
      { ...requireMutation(envelope), writerEpoch: auth.epoch, database })
  },
  'notes.queue'({ envelope }) {
    return videoNoteService.queue(envelope.input as Parameters<typeof videoNoteService.queue>[0])
  },
  'notes.source'({ envelope }) {
    return videoNoteService.source(envelope.input as Parameters<typeof videoNoteService.source>[0])
  },
  'notes.storage'() {
    return videoNoteService.storage()
  },
  'notes.bulk'({ envelope, auth, database }) {
    return bulkCatalogNotes(envelope.input as Parameters<typeof bulkCatalogNotes>[0], { ...requireMutation(envelope), writerEpoch: auth.epoch, database })
  },
  'notes.previewRemoval'({ envelope }) {
    return videoNoteService.previewRemoval(envelope.input as Parameters<typeof videoNoteService.previewRemoval>[0])
  },
  'notes.get'({ envelope }) {
    return videoNoteService.get((envelope.input as { id: string }).id)
  },
  'notes.list'({ envelope }) {
    return videoNoteService.list(envelope.input as Parameters<typeof videoNoteService.list>[0])
  },
  'notes.trash'({ envelope, auth, database }) {
    return moveCatalogNote('trash', envelope.input as { id: string }, { ...requireMutation(envelope), writerEpoch: auth.epoch, database })
  },
  'notes.restore'({ envelope, auth, database }) {
    return moveCatalogNote('restore', envelope.input as { id: string }, { ...requireMutation(envelope), writerEpoch: auth.epoch, database })
  },
  'notes.purge'({ envelope, auth, database }) {
    return purgeCatalogNote(envelope.input as { id: string }, { ...requireMutation(envelope), writerEpoch: auth.epoch, database })
  },
  'notes.update'({ envelope, auth, database }) {
    const result = updateCatalogNote(envelope.input as Parameters<typeof updateCatalogNote>[0],
      { ...requireMutation(envelope), writerEpoch: auth.epoch, database })
    return { receipt: result.receipt, data: result.data }
  },
  'notes.create'({ envelope, auth, database }) {
    const result = createCatalogNote(envelope.input as Parameters<typeof createCatalogNote>[0],
      { ...requireMutation(envelope), writerEpoch: auth.epoch, database })
    return { receipt: result.receipt, data: result.data }
  },
  'playlists.list'() {
    return listPlaylists()
  },
  'playlists.listPage'(args) {
    return listPlaylistBrowsePage(args.envelope.input as PlaylistListQuery, catalogDb(args.database))
  },
  'playlists.get'(args) {
    const input = args.envelope.input as { playlistId: number } & PlaylistPageQuery
    return getPlaylistDetail(input.playlistId, input)
  },
  'playlists.getPage'(args) {
    const input = args.envelope.input as { playlistId: number } & PlaylistPageQuery
    return getPlaylistPage(input.playlistId, input)
  },
  'playlists.metadata'(args) {
    const input = args.envelope.input as { playlistId: number } & PlaylistPageQuery
    return getPlaylistMetadata(input.playlistId, input)
  },
  'playlists.videoPage'(args) {
    const input = args.envelope.input as { playlistId: number } & PlaylistPageQuery
    return listPlaylistVideoPage(input.playlistId, input)
  },
  'playlists.listForVideo'(args) {
    const input = args.envelope.input as { videoId: number }
    return listPlaylistsForVideo(input.videoId)
  },
  'playlists.delete'(args) {
    const input = args.envelope.input as { playlistId: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedPlaylistVersion(
        input.playlistId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      deletePlaylist(input.playlistId)
      return { ok: true }
    })
  },
  'playlists.saveSelection'(args) {
    const input = args.envelope.input as Parameters<typeof savePlaylistSelection>[0]
    const mutation = requireMutation(args.envelope)
    return commit(args, () => savePlaylistSelection(input, mutation.expectedVersions, mutation.operationId))
  },
  'playlists.addVideo'(args) {
    const input = args.envelope.input as { playlistId: number; videoId: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedPlaylistVersion(
        input.playlistId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      const ok = addVideoToPlaylist(input)
      return {
        ok,
        versions: { P: readPlaylistAggregateVersion(input.playlistId, args.database)! }
      }
    })
  },
  'playlists.removeVideo'(args) {
    const input = args.envelope.input as { playlistId: number; videoId: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () => {
      assertExpectedPlaylistVersion(
        input.playlistId,
        mutation.expectedVersions,
        mutation.operationId,
        args.database
      )
      const ok = removeVideoFromPlaylist(input)
      return {
        ok,
        versions: { P: readPlaylistAggregateVersion(input.playlistId, args.database)! }
      }
    })
  },
  'libraries.get'(args) {
    const input = args.envelope.input as { libraryId: number }
    const library = getMediaLibraryDetail(input.libraryId)
    if (library) library.supportsNetworkRoots = process.platform === 'linux' && !!args.auth.claimId
    for (const root of library?.roots ?? []) {
      if (root.networkBinding) root.networkStatus = networkStatus(root)
    }
    return library && remoteCoverDetail(library, args.auth.claimId)
  },
  'libraries.coverTargets'(args) {
    if (!args.auth.claimId) throw structuredError('AUTH_REQUIRED', '请先连接可信设备')
    return coverTargets(args.envelope.input as Parameters<typeof coverTargets>[0], args.auth.claimId)
  },
  async 'libraries.fillCover'(args) {
    if (!args.auth.claimId) throw structuredError('AUTH_REQUIRED', '请先连接可信设备')
    const input = args.envelope.input as Parameters<typeof fillRemoteCover>[0]
    const result = await fillRemoteCover(input, args.auth.claimId, {
      ...requireMutation(args.envelope), writerEpoch: args.auth.epoch, operation: args.operation, input
    })
    return { receipt: result.receipt, data: result.data }
  },
  'libraries.create'(args) {
    const input = args.envelope.input as CreateMediaLibraryInput
    requireCoverDevice(input, args.auth.claimId)
    return createLibraryFromMounts(input, args.auth.claimId,
      fields => mediaLibraries.create(fields, args.auth.claimId),
      apply => commit(args, () => runLibrary(() => remoteCoverDetail(apply(), args.auth.claimId)))
    )
  },
  'libraries.update'(args) {
    const input = args.envelope.input as {
      productionType?: MediaLibraryPatch['productionType']
      autoPersonalCover?: boolean
      libraryId: number
      name?: string
      icon?: MediaLibraryPatch['icon']
      color?: MediaLibraryPatch['color']
      position?: number
    }
    requireCoverDevice(input, args.auth.claimId)
    const mutation = requireMutation(args.envelope)
    return commit(args, () =>
      runLibrary(() =>
        remoteCoverDetail(mediaLibraries.update({
          libraryId: input.libraryId,
          expectedRevision: requireLibraryRevision(mutation.expectedVersions, 'L', mutation.operationId),
          patch: {
            name: input.name,
            icon: input.icon,
            productionType: input.productionType,
            autoPersonalCover: input.autoPersonalCover,
            color: input.color,
            position: input.position
          }
        }, args.auth.claimId), args.auth.claimId)
      )
    )
  },
  'libraries.updateConfig'(args) {
    const input = args.envelope.input as { libraryId: number; patch: MediaLibraryConfigPatch }
    const mutation = requireMutation(args.envelope)
    return commit(args, () =>
      runLibrary(() =>
        mediaLibraries.updateConfig({
          libraryId: input.libraryId,
          expectedRevision: requireLibraryRevision(mutation.expectedVersions, 'C', mutation.operationId),
          patch: input.patch
        })
      )
    )
  },
  'libraries.archive'(args) {
    const input = args.envelope.input as { libraryId: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () =>
      runLibrary(() =>
        remoteCoverDetail(mediaLibraries.archive({
          libraryId: input.libraryId,
          expectedRevision: requireLibraryRevision(mutation.expectedVersions, 'L', mutation.operationId)
        }), args.auth.claimId)
      )
    )
  },
  'libraries.restore'(args) {
    const input = args.envelope.input as { libraryId: number }
    const mutation = requireMutation(args.envelope)
    return commit(args, () =>
      runLibrary(() =>
        remoteCoverDetail(mediaLibraries.restore({
          libraryId: input.libraryId,
          expectedRevision: requireLibraryRevision(mutation.expectedVersions, 'L', mutation.operationId)
        }), args.auth.claimId)
      )
    )
  },
  'libraries.deletePreview'(args) {
    const input = args.envelope.input as { libraryId: number }
    return runLibrary(() => mediaLibraries.previewRemoval(input.libraryId))
  },
  'browser.status'() {
    return requireManageBrowserSurface().status()
  },
  'browser.setEnabled'(args) {
    const input = args.envelope.input as { enabled: boolean }
    return commit(args, () => requireManageBrowserSurface().setEnabled(input.enabled))
  },
  'browser.pairOpen'(args) {
    return commit(args, () => requireManageBrowserSurface().pairOpen())
  },
  'browser.pairClose'(args) {
    return commit(args, () => requireManageBrowserSurface().pairClose())
  },
  'browser.pairInspect'(args) {
    const input = args.envelope.input as { code: string }
    return requireManageBrowserSurface().pairInspect(input.code)
  },
  'browser.pairDecide'(args) {
    const input = args.envelope.input as { code: string; decision: 'approve' | 'deny' }
    return commit(args, () =>
      requireManageBrowserSurface().pairDecide(input.code, input.decision === 'approve')
    )
  },
  'browser.playerRemove'(args) {
    const input = args.envelope.input as { deviceId: string }
    return commit(args, () => requireManageBrowserSurface().playerRemove(input.deviceId))
  },
  'browser.deviceRemove'(args) {
    const input = args.envelope.input as { deviceId: string }
    return commit(args, () => requireManageBrowserSurface().deviceRemove(input.deviceId))
  },
  'browser.deviceRename'(args) {
    const input = args.envelope.input as { deviceId: string; name: string }
    return commit(args, () => requireManageBrowserSurface().deviceRename(input.deviceId, input.name))
  },
  'browser.deviceReset'(args) {
    const input = args.envelope.input as { deviceId: string }
    return commit(args, () => requireManageBrowserSurface().deviceReset(input.deviceId))
  },
  'browser.revokeSessions'(args) {
    return commit(args, () => requireManageBrowserSurface().revokeSessions())
  },
  ...remainderHandlers,
  ...maintenanceHandlers,
  ...scrapeHandlers
}

export function dispatchCatalogManage(
  operation: ManageOperationId,
  envelope: ManageEnvelope,
  auth: { epoch: number; claimId?: string },
  database?: Database.Database
): unknown | typeof CATALOG_NOT_HANDLED {
  const handler = handlers[operation]
  if (!handler) return CATALOG_NOT_HANDLED
  return handler({ operation, envelope, auth, database })
}
