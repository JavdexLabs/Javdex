import { noteImportResultSchema } from '@shared/videoNoteTransfer'
import { noteStorageSchema } from '@shared/videoNotes'
import { noteSourceSchema } from '@shared/noteTimeReference'
import { clipPlaylistRefSchema, clipPlaylistSchema, clipQueueEntrySchema } from '@shared/clipPlaylists'
import { noteImportPreviewSchema, videoNoteFileSchema } from '@shared/videoNoteTransfer'
import {
  noteBatchResultSchema, noteRemovalPreviewSchema, noteShiftPreviewSchema,
  videoNotePageSchema, videoNoteSchema, videoNoteTagsSchema, videoNoteVersionSchema
} from '@shared/videoNotes'
import { personalCoverOutcomeSchema, personalCoverTargetSchema } from '@shared/manage/inputs'
import { DIRECT_ID_BATCH_MAX, PAGE_SIZE_MAX } from '@shared/protocol/limits'
import { MANAGE_SUBTITLE_MAX_BYTES, SUBTITLE_BASE64_MAX_CHARS } from '@shared/protocol/subtitles'
import { z } from 'zod'
import { applyMetadataTranslationResultSchema, translationTargetsResultSchema } from '@shared/metadataTranslation'
import { playlistSelectionResultSchema } from '@shared/playlistSchemas'
import { playlistApplyImportResultSchema } from '@shared/playlistImportCommit'
import { catalogVideoSourcePageSchema } from '@shared/catalogVideoSourceSchemas'
import { videoLifecycleImpactSchema, videoLifecycleResultSchema } from '@shared/videoLifecycleSchemas'
import { browseMediaMountResultSchema } from '@shared/mediaLibraryIpcContract'
import { playlistDetailSchema, playlistMetadataSchema, playlistPageSchema, playlistVideosPageSchema, playlistListPageSchema } from '@shared/playlistSchemas'
import { actressEditResultSchema } from '@shared/actressEditContract'
import { structuredError } from '@shared/protocol/errors'
import { scopedVideoDetailSchema, actressDetailSchema, actressProfileSchema, actressMetadataSchema, videoCardSchema, videoSelectionCardSchema } from '@shared/catalogDetailSchemas'
import type { CatalogOperationResults } from '../../application/catalogOperationResults'

type OperationsReturning<T> = {
  [K in keyof CatalogOperationResults]: CatalogOperationResults[K] extends T ? K : never
}[keyof CatalogOperationResults]

const booleanOperations = {
  'videos.edit': true,
  'videos.clearMeta': true,
  'videos.markScrapeSuccess': true,
  'videos.markScrapeFailed': true,
  'videos.setRating': true,
  'videos.setPoster': true,
  'videos.deleteSample': true,
  'videos.addManualTag': true,
  'videos.addExistingManualTag': true,
  'videos.removeManualTag': true,
  'videos.organize': true,
  'videos.fillMissingResourceQuality': true,
  'videos.setPrimaryResource': true,
  'actresses.edit': true,
  'actresses.clearMeta': true,
  'actresses.deleteGallery': true,
  'actresses.setPoster': true,
  'actresses.merge': true,
  'actresses.markScrapeSuccess': true,
  'actresses.markScrapeFailed': true,
  'organizations.update': true,
  'directors.update': true,
  'series.update': true,
  'notes.purge': true,
  'playlists.update': true,
  'playlists.delete': true,
  'playlists.addVideo': true,
  'playlists.removeVideo': true
} satisfies Record<OperationsReturning<boolean>, true>

export type CatalogResultSchemas = {
  [K in keyof CatalogOperationResults]?: import('zod').ZodType<CatalogOperationResults[K]>
}

const subtitleFileName = z.string().min(1).max(512).regex(/^[^/\\\p{Cc}]+$/u)
const subtitleRevision = z.string().regex(/^[a-f0-9]{64}$/)
const subtitleFile = z.object({ name: subtitleFileName, revision: subtitleRevision.nullable() }).strict()
const complexResultSchemas: CatalogResultSchemas = {
  'subtitles.inspect': z.object({ anchorRevision: subtitleRevision,
    files: z.object({ bilingual: subtitleFile.optional(), japanese: subtitleFile.optional() }).strict() }).strict(),
  'subtitles.read': z.object({ content: z.string().max(MANAGE_SUBTITLE_MAX_BYTES) }).strict(),
  'subtitles.publish': z.object({ name: subtitleFileName }).strict(),
  'subtitles.listFiles': z.object({ anchorRevision: subtitleRevision,
    files: z.array(z.object({ name: subtitleFileName, revision: subtitleRevision, available: z.boolean() }).strict()).max(128) }).strict(),
  'subtitles.readFile': z.object({ body: z.string().max(SUBTITLE_BASE64_MAX_CHARS).regex(/^[A-Za-z0-9+/]*={0,2}$/) }).strict(),
  'subtitles.attachFile': z.object({ name: subtitleFileName }).strict(),
  'subtitles.deleteFile': z.object({ name: subtitleFileName }).strict(),
  'videos.applyTranslation': applyMetadataTranslationResultSchema,
  'videos.translationTargets': translationTargetsResultSchema,
  'videos.sources': catalogVideoSourcePageSchema,
  'videos.previewRemoveFromLibrary': videoLifecycleImpactSchema,
  'videos.previewMoveResource': videoLifecycleImpactSchema,
  'videos.previewDeleteGlobal': videoLifecycleImpactSchema,
  'videos.removeFromLibrary': videoLifecycleResultSchema,
  'videos.moveResource': videoLifecycleResultSchema,
  'videos.deleteGlobal': videoLifecycleResultSchema,
  'videos.selectionCards': z.array(videoSelectionCardSchema).max(DIRECT_ID_BATCH_MAX),
  'videos.selectionPage': z.object({
    items: z.array(z.object({
      videoId: z.int().positive(), libraryId: z.int().positive().nullable(), label: z.string().optional()
    })).max(PAGE_SIZE_MAX),
    readRevision: z.string().min(1), total: z.int().nonnegative()
  }).nullable(),
  'videos.cardsByIds': z.array(videoCardSchema).max(DIRECT_ID_BATCH_MAX),
  'videos.get': scopedVideoDetailSchema.nullable(),
  'actresses.get': actressDetailSchema.nullable(),
  'actresses.profile': actressProfileSchema.nullable(),
  'actresses.metadata': actressMetadataSchema.nullable(),
  'actresses.edit': actressEditResultSchema.transform(result => result.ok),
  'notes.tags': videoNoteTagsSchema,
  'notes.previewShift': noteShiftPreviewSchema,
  'notes.shift': noteBatchResultSchema,
  'notes.exportNotes': videoNoteFileSchema,
  'notes.previewImport': noteImportPreviewSchema,
  'notes.importNotes': noteImportResultSchema,
  'notes.playlists': z.array(clipPlaylistSchema),
  'notes.changePlaylist': clipPlaylistRefSchema,
  'notes.queue': z.array(clipQueueEntrySchema),
  'notes.source': noteSourceSchema.nullable(),
  'notes.storage': noteStorageSchema,
  'notes.bulk': noteBatchResultSchema,
  'notes.previewRemoval': noteRemovalPreviewSchema,
  'notes.get': videoNoteSchema.nullable(),
  'notes.list': videoNotePageSchema,
  'notes.create': videoNoteVersionSchema,
  'notes.update': videoNoteVersionSchema,
  'notes.trash': videoNoteVersionSchema,
  'notes.restore': videoNoteVersionSchema,
  'playlists.get': playlistDetailSchema.nullable(),
  'playlists.metadata': playlistMetadataSchema.nullable(),
  'playlists.getPage': playlistPageSchema.nullable(),
  'playlists.videoPage': playlistVideosPageSchema.nullable(),
  'playlists.listPage': playlistListPageSchema,
  'playlists.saveSelection': playlistSelectionResultSchema,
  'playlists.applyImport': playlistApplyImportResultSchema,
  'libraries.coverTargets': z.array(personalCoverTargetSchema).max(PAGE_SIZE_MAX),
  'libraries.fillCover': personalCoverOutcomeSchema,
  'libraries.browseMount': browseMediaMountResultSchema
}

/** HTTP envelopes and local primitive results meet at this one adapter boundary. */
export function catalogRemoteResult<K extends keyof CatalogOperationResults>(
  operation: K,
  response: unknown
): CatalogOperationResults[K] {
  // Some command transports retain the commit envelope instead of spreading
  // its data. Only unwrap the explicit envelope, never an arbitrary DTO's data.
  if (response && typeof response === 'object' && 'receipt' in response && 'data' in response) {
    response = response.data
  }
  const object = response !== null && typeof response === 'object' ? response : null
  let result: unknown = response
  const schema = complexResultSchemas[operation]
  if (schema) {
    const parsed = schema.safeParse(response)
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path.join('.') ?? ''
      throw structuredError('INVALID_INPUT', `Invalid result for ${operation} at ${field}`, { field })
    }
    return parsed.data
  } else if (operation in booleanOperations) {
    if (typeof response === 'boolean') result = response
    else if (object && 'ok' in object && typeof object.ok === 'boolean') result = object.ok
    else if (
      object && 'versions' in object &&
      (operation === 'videos.setPoster' || operation === 'actresses.setPoster' || operation === 'playlists.update')
    ) result = true
    else throw structuredError('INVALID_INPUT', `Invalid boolean result for ${operation}`)
  } else if (
    operation === 'organizations.create' || operation === 'directors.create' ||
    operation === 'series.create' || operation === 'playlists.create'
  ) {
    const key = operation === 'playlists.create' ? 'playlistId' : 'id'
    if (typeof response === 'number') result = response
    else if (object && key in object && typeof Reflect.get(object, key) === 'number') result = Reflect.get(object, key)
    else throw structuredError('INVALID_INPUT', `Invalid id result for ${operation}`)
  }
  // Unmigrated operations still share a static DTO; complex result schemas are
  // introduced per use case, alongside real HTTP round-trip coverage.
  return result as CatalogOperationResults[K]
}
