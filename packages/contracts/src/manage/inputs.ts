import { noteSourceQuerySchema } from '../noteTimeReference'
import { clipPlaylistChangeSchema, clipPlaylistQuerySchema, clipQueueQuerySchema } from '../clipPlaylists'
import { exportNotesSchema, importNotesSchema, previewNoteImportSchema } from '../videoNoteTransfer'
import {
  noteRemovalPlanSchema, noteRemovalTargetSchema, noteShiftCommitSchema, noteShiftSchema,
  videoNoteBulkSchema, videoNoteInputSchema, videoNoteQuerySchema, videoNoteUpdateSchema
} from '../videoNotes'
import { networkRootCommitSchema, networkRootPreviewRequestSchema } from '../networkRoot'
import { CENSORSHIP_FILTERS, PLAYBACK_EDITIONS, PLAYBACK_FILTERS } from '../videoTypes'
import { editionRecognitionSchema, uncensoredPrefixesSchema } from '../editionRecognition'
import { playbackPlanSchema } from '../playbackVersions'
import { backupRequestSchema } from '../protocol/backup'
import { actressFiltersSchema } from '../actressFilters'
import { actressProfileEditFieldsSchema } from '../actressEditContract'
import { z } from 'zod'
import { applyMetadataTranslationSchema, translationTargetsSchema } from '../metadataTranslation'
import { ALL_VIDEO_SCRAPE_FIELDS } from '../videoScrapeTypes'
import { ALL_ACTRESS_SCRAPE_FIELDS } from '../actressScrapeTypes'
import { NFO_EXPORT_PROFILE_IDS } from '../nfoExportTypes'
import { SCAN_AUDIT_OUTCOMES, SCAN_AUDIT_SECTIONS } from '../scanAuditReadTypes'
import { DIRECT_ID_BATCH_MAX, PAGE_SIZE_MAX } from '../protocol/limits'
import { MANAGE_SUBTITLE_MAX_BYTES, SUBTITLE_BASE64_MAX_CHARS } from '../protocol/subtitles'
import type { ManageOperationId } from './operations'
import {
  catalogImageRefSchema,
  catalogScopeSchema,
  codeSchema,
  digestSchema,
  directorAssignmentSchema,
  idListSchema,
  idSchema,
  imageContentTypeSchema,
  limitedTextSchema,
  mountSelectionSchema,
  createRootSelectionSchema,
  organizationAssignmentSchema,
  pageQuerySchema,
  relatedLinksSchema,
  searchTextSchema,
  seriesAssignmentSchema,
  sortDirSchema,
  tagNameSchema,
  tagNamesSchema,
  uploadPurposeSchema,
  uuidSchema
} from './primitives'

const emptyInput = z.object({}).strict()
const resourceLocatorInput = z.object({
  libraryId: idSchema,
  videoId: idSchema,
  resourceId: idSchema,
  locatorRevision: z.string().min(1).max(128)
}).strict()
export const personalCoverTargetSchema = resourceLocatorInput.extend({
  generation: idSchema, revision: idSchema
})
export type PersonalCoverTarget = z.infer<typeof personalCoverTargetSchema>
export const personalCoverOutcomeSchema = z.enum(['capture', 'saved', 'skipped'])
export type PersonalCoverOutcome = z.infer<typeof personalCoverOutcomeSchema>
const subtitleFileName = z.string().min(1).max(512).regex(/^[^/\\\p{Cc}]+\.(srt|ass)$/iu)
const selectSubtitleFile = resourceLocatorInput.extend({ name: subtitleFileName, revision: digestSchema })
const videoScrapeFieldSchema = z.enum(ALL_VIDEO_SCRAPE_FIELDS as unknown as [string, ...string[]])
const actressScrapeFieldSchema = z.enum(
  ALL_ACTRESS_SCRAPE_FIELDS as unknown as [string, ...string[]]
)
const scrapeModeSchema = z.enum(['replace', 'fillEmpty', 'replaceIfPresent'])
const agentTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('video'), id: idSchema }).strict(),
  z.object({ kind: z.literal('actress'), id: idSchema }).strict()
])
const agentFieldList = (field: z.ZodType<string>) => z.array(field).max(20)
const agentVideoResultSchema = z
  .object({
    code: z.string().min(1).max(200),
    title: limitedTextSchema.optional(),
    summary: limitedTextSchema.optional(),
    coverUrl: z.string().max(4096).optional(),
    releaseDate: z.string().max(80).optional(),
    maker: limitedTextSchema.optional(),
    publisher: limitedTextSchema.optional(),
    series: limitedTextSchema.optional(),
    director: limitedTextSchema.optional(),
    durationSeconds: z.number().finite().nonnegative().optional(),
    sourceUrl: z.string().max(4096).optional(),
    ratingAverage: z.number().finite().optional(),
    ratingCount: z.number().finite().nonnegative().optional(),
    sampleImageUrls: z.array(z.string().max(4096)).max(40).optional(),
    actresses: z
      .array(
        z
          .object({
            name: limitedTextSchema.min(1),
            avatarUrl: z.string().max(4096).optional(),
            gender: z.enum(['female', 'male']).optional()
          })
          .strict()
      )
      .max(100)
      .optional(),
    tags: z.array(limitedTextSchema).max(100).optional()
  })
  .strict()
const agentActressResultSchema = z
  .object({
    mainName: limitedTextSchema.optional(),
    nameZh: limitedTextSchema.optional(),
    nameEn: limitedTextSchema.optional(),
    avatarUrl: z.string().max(4096).optional(),
    birthDate: z.string().max(80).optional(),
    debutDate: z.string().max(80).optional(),
    heightCm: z.number().finite().optional(),
    bustCm: z.number().finite().optional(),
    waistCm: z.number().finite().optional(),
    hipCm: z.number().finite().optional(),
    cupSize: z.string().max(80).optional(),
    bloodType: z.string().max(80).optional(),
    zodiac: z.string().max(80).optional(),
    nationality: limitedTextSchema.optional(),
    profileSummary: limitedTextSchema.optional(),
    galleryImageUrls: z.array(z.string().max(4096)).max(40).optional(),
    aliases: z.array(limitedTextSchema).max(100).optional(),
    sourceUrl: z.string().max(4096).optional()
  })
  .strict()
const agentPayloadSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('video'),
      result: agentVideoResultSchema,
      observedFields: agentFieldList(videoScrapeFieldSchema),
      explicitlyEmptyFields: agentFieldList(videoScrapeFieldSchema),
      evidenceRefs: z.array(z.string().max(4096)).max(100)
    })
    .strict(),
  z
    .object({
      kind: z.literal('actress'),
      result: agentActressResultSchema,
      observedFields: agentFieldList(actressScrapeFieldSchema),
      explicitlyEmptyFields: agentFieldList(actressScrapeFieldSchema),
      identityMatched: z.boolean(),
      evidenceRefs: z.array(z.string().max(4096)).max(100)
    })
    .strict()
])
const agentCandidateSchema = z
  .object({
    draftId: z.string().min(1).max(200),
    target: agentTargetSchema,
    revision: z.number().int().positive(),
    source: z
      .object({
        requestedUrl: z.string().max(4096),
        finalUrl: z.string().max(4096).optional(),
        displayUrl: z.string().max(4096),
        sourceName: limitedTextSchema.optional(),
        pageTitle: limitedTextSchema.optional()
      })
      .strict(),
    payload: agentPayloadSchema,
    resources: z
      .array(
        z
          .object({
            field: z.enum(['cover', 'samples', 'actressAvatar', 'avatar', 'gallery']),
            position: z.number().int().nonnegative().max(100),
            remoteUrl: z.string().max(4096).nullable(),
            width: z.number().int().nonnegative().nullable(),
            height: z.number().int().nonnegative().nullable(),
            sizeBytes: z
              .number()
              .int()
              .nonnegative()
              .max(32 * 1024 * 1024),
            sha256: z.string().regex(/^[a-f0-9]{64}$/)
          })
          .strict()
      )
      .max(100),
    warnings: z.array(limitedTextSchema).max(100)
  })
  .strict()
const agentSelectionSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('video'),
      draftId: z.string().min(1).max(200),
      expectedRevision: z.number().int().positive(),
      fields: agentFieldList(videoScrapeFieldSchema),
      mode: scrapeModeSchema,
      directorSelectionId: idSchema.optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal('actress'),
      draftId: z.string().min(1).max(200),
      expectedRevision: z.number().int().positive(),
      fields: agentFieldList(actressScrapeFieldSchema),
      mode: scrapeModeSchema,
      identityConfirmed: z.boolean().optional()
    })
    .strict()
])
const agentAggregateVersionSchema = z
  .object({
    generation: z.number().int().positive(),
    revision: z.number().int().positive()
  })
  .strict()
const agentPreviewVersionsSchema = z
  .object({
    V: agentAggregateVersionSchema.optional(),
    A: agentAggregateVersionSchema.optional(),
    Q: agentAggregateVersionSchema.optional()
  })
  .strict()
const agentReviewSchema = z
  .object({
    kind: z.enum(['video', 'actress']),
    draftId: z.string().min(1).max(200),
    revision: z.number().int().positive(),
    token: z.string().min(1).max(200),
    selection: agentSelectionSchema,
    previewVersions: agentPreviewVersionsSchema.optional()
  })
  .strict()
const videoScrapeFieldsSchema = z
  .array(videoScrapeFieldSchema)
  .min(1)
  .max(16)
  .refine((values) => new Set(values).size === values.length, 'scrape fields must be unique')
const actressScrapeFieldsSchema = z
  .array(actressScrapeFieldSchema)
  .min(1)
  .max(20)
  .refine(
    (values) => new Set(values).size === values.length,
    'actress scrape fields must be unique'
  )
const pendingScanAnchorSchema = z.object({ kind: z.literal('group'), id: idSchema }).strict()
const scanAuditViewAnchorSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('path'),
      value: z.string().min(1).max(32768),
      rootId: idSchema.optional()
    })
    .strict(),
  z.object({ kind: z.literal('group'), id: idSchema }).strict()
])
const pendingAuditIdListsSchema = z
  .object({
    groupIds: z.array(idSchema).max(100).default([]),
    scrapeIds: z.array(idSchema).max(100).default([])
  })
  .strict()
const videoSourceQuerySchema = z
  .object({
    source: z.string().min(1).max(200).optional(),
    externalCode: z.string().min(1).max(200).optional(),
    url: z.string().url().max(2048).optional(),
    videoIds: idListSchema.optional(),
    codes: z.array(codeSchema).max(50).optional(),
    ...pageQuerySchema.shape
  })
  .strict()
  .refine(
    (value) =>
      Boolean(value.videoIds?.length) ||
      Boolean(value.codes?.length) ||
      Boolean(value.source && value.externalCode) ||
      Boolean(value.source && value.url),
    'videos.sources requires codes, videoIds, or source plus externalCode/url'
  )
const pendingVideoScrapeCandidateSchema = z
  .object({
    result: z.unknown(),
    sourceUrl: z.string().url().max(2048).nullable().optional(),
    cover: catalogImageRefSchema.optional(),
    samples: z.array(catalogImageRefSchema).max(40).optional(),
    actressAvatars: z
      .array(
        z
          .object({
            name: limitedTextSchema.min(1),
            image: catalogImageRefSchema
          })
          .strict()
      )
      .max(40)
      .optional()
  })
  .strict()
const pendingVideoScrapeSourceSchema = z
  .object({
    pluginName: limitedTextSchema.min(1),
    pluginSource: z.enum(['builtin', 'user', 'composite']),
    pluginVersion: z.string().max(80).nullable().optional(),
    pluginConfig: z.unknown().optional(),
    sourceName: limitedTextSchema.min(1),
    selectedFields: videoScrapeFieldsSchema,
    candidates: z.array(pendingVideoScrapeCandidateSchema).min(1).max(20)
  })
  .strict()
const playlistImportVideoLinkSchema = z
  .object({
    videoId: idSchema,
    label: limitedTextSchema.min(1),
    url: z.string().url().max(2048)
  })
  .strict()
const playlistImportEntrySchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('existing'),
      videoId: idSchema,
      links: relatedLinksSchema.optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal('create'),
      code: z.string().max(200),
      title: limitedTextSchema.nullable().optional(),
      links: relatedLinksSchema.optional()
    })
    .strict()
])
const targetVideoFilterSchema = z
  .object({
    libraryId: idSchema.optional(),
    status: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal('all')]).optional(),
    missingFields: videoScrapeFieldsSchema.optional(),
    sourceName: limitedTextSchema.max(200).optional(),
    ratingSourceName: limitedTextSchema.max(200).optional(),
    ratingLinkSupported: z.boolean().optional()
  })
  .strict()
const targetActressFilterSchema = z
  .object({
    scope: z.enum(['all', 'female', 'male']).optional(),
    scrapeStatus: z.enum(['all', 'unscraped', 'success', 'failed']).optional(),
    missingFields: actressScrapeFieldsSchema.optional()
  })
  .strict()
const resourceFilterSchema = z.enum(['local', 'direct', 'web', 'magnet', 'ed2k', 'none'])
const playlistSortSchema = z
  .object({
    playlistId: idSchema,
    sortBy: z.enum(['added_at', 'release_date', 'manual']).optional(),
    sortDir: sortDirSchema.optional()
  })
  .strict()
const playlistPageSchema = playlistSortSchema
  .extend({
    ...pageQuerySchema.shape,
    resourceKinds: z.array(resourceFilterSchema).max(6).optional()
  })
  .strict()
const lastResourceModeSchema = z.enum(['retain-video'])
const scrapedStatusSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal('all')])
const videoQuerySchema = z
  .object({
    search: searchTextSchema.optional(),
    exactCode: codeSchema.optional(),
    hasNotes: z.boolean().optional(),
    scrapedStatus: scrapedStatusSchema.optional(),
    minRating: z.number().min(0).max(5).optional(),
    year: z.union([z.number().int(), z.literal('all')]).optional(),
    actressId: idSchema.optional(),
    tagId: idSchema.optional(),
    tagIds: idListSchema.optional(),
    makerOrganizationId: idSchema.optional(),
    publisherOrganizationId: idSchema.optional(),
    seriesId: idSchema.optional(),
    directorId: idSchema.optional(),
    codePrefix: z.string().max(32).optional(),
    resourceKinds: z.array(resourceFilterSchema).max(6).optional(),
    censorship: z.enum(CENSORSHIP_FILTERS).optional(),
    edition: z.enum(PLAYBACK_EDITIONS).optional(),
    playback: z.enum(PLAYBACK_FILTERS).optional(),
    pendingScrape: z.enum(['all', 'pending', 'none']).optional(),
    sortBy: z.enum(['add_time', 'release_date', 'rating', 'external_rating', 'code']).optional(),
    sortDir: sortDirSchema.optional(),
    limit: z.number().int().min(1).max(PAGE_SIZE_MAX).optional(),
    offset: z.number().int().min(0).optional()
  })
  .strict()

export const videoSelectionSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ids'), videoIds: idListSchema, withLabels: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('actress'), actressId: idSchema }),
  playlistSortSchema.extend({ kind: z.literal('playlist'), resourceKinds: z.array(resourceFilterSchema).max(6).optional() }),
  z.strictObject({ kind: z.literal('catalog'), scope: catalogScopeSchema, query: videoQuerySchema, works: z.boolean().optional() })
])

const videoEditFields = z
  .object({
    externalRatings: z.object({
      deletedSources: z.array(z.string().min(1).max(256)).max(200),
      defaultSource: z.string().min(1).max(256).nullable(),
      entries: z.array(z.object({
        originalSource: z.string().min(1).max(256).nullable(),
        sourceUrl: z.string().max(2048).nullable().optional(),
        source: z.string().trim().min(1).max(256),
        ratingAverage: z.number().nonnegative().nullable(),
        ratingCount: z.number().int().nonnegative().nullable()
      }).strict()).max(200).optional()
    }).strict().optional(),
    title: limitedTextSchema.nullable().optional(),
    summary: limitedTextSchema.nullable().optional(),
    release_date: z.string().max(32).nullable().optional(),
    makerOrganization: organizationAssignmentSchema.nullable().optional(),
    publisherOrganization: organizationAssignmentSchema.nullable().optional(),
    directorAssignment: directorAssignmentSchema.nullable().optional(),
    seriesAssignment: seriesAssignmentSchema.nullable().optional(),
    duration_seconds: z.number().int().nonnegative().nullable().optional(),
    rating: z.number().min(0).max(5).optional(),
    tags: tagNamesSchema.optional(),
    actressesFemale: tagNamesSchema.optional(),
    actressesMale: tagNamesSchema.optional(),
    cover: catalogImageRefSchema.optional(),
    links: relatedLinksSchema.optional()
  })
  .strict()

const resourceTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('new') }).strict(),
  z.object({ kind: z.literal('existing'), videoId: idSchema }).strict()
])

const rootRelativeSchema = z
  .object({
    rootId: idSchema,
    relativePath: z.string().min(1).max(4096)
  })
  .strict()

const planCommitSchema = z
  .object({
    planId: uuidSchema,
    planDigest: digestSchema
  })
  .strict()

const organizationRoleSchema = z.enum(['maker', 'publisher'])
const classificationSortSchema = z.enum(['video_count', 'updated_at'])
const classificationEntitySchema = z
  .object({
    kind: z.enum(['organization', 'director', 'series']),
    id: idSchema
  })
  .strict()

const nfoPreferencesSchema = z
  .object({
    libraryIds: idListSchema,
    profileId: z.enum(NFO_EXPORT_PROFILE_IDS),
    includeCover: z.boolean(),
    includeFanart: z.boolean(),
    includeSamples: z.boolean(),
    includeActorAvatars: z.boolean()
  })
  .strict()

const pendingScanResolutionSchema = z
  .object({
    groupId: idSchema,
    assignments: z
      .array(
        z
          .object({
            resourceId: idSchema,
            target: resourceTargetSchema
          })
          .strict()
      )
      .min(1)
      .max(DIRECT_ID_BATCH_MAX),
    primaryResourceIds: z.record(z.string().max(200), idSchema).optional()
  })
  .strict()

const actressPickerQuery = z
  .object({
    search: searchTextSchema.optional(),
    limit: z.number().int().min(1).max(PAGE_SIZE_MAX).optional(),
    offset: z.number().int().min(0).optional()
  })
  .strict()

const mediaLibraryConfigPatchSchema = z
  .object({
    autoScanEnabled: z.boolean().optional(),
    autoScanIntervalMinutes: z.number().int().positive().optional(),
    minImportDurationMinutes: z.number().int().nonnegative().optional(),
    useFilenameAsCode: z.boolean().optional(),
    editionRecognition: editionRecognitionSchema.optional(),
    originalRecognitionEnabled: z.boolean().optional(),
    uncensoredPrefixes: uncensoredPrefixesSchema.optional(),
    autoMergeSameCodeResources: z.boolean().optional(),
    autoImportLocalNfo: z.boolean().optional(),
    removeMissingPersonalResources: z.boolean().optional(),
    autoDetectPersonalDiscs: z.boolean().optional(),
    removeResourceLessMemberships: z.boolean().optional(),
    defaultVideoScraper: z.string().max(200).nullable().optional(),
    defaultSortBy: z.enum(['add_time', 'release_date', 'rating', 'code']).optional(),
    defaultSortDir: sortDirSchema.optional(),
    includeInHomeDiscovery: z.boolean().optional()
  })
  .strict()

export const MANAGE_OPERATION_INPUTS = {
  'handshake.get': emptyInput,
  'writer.status': emptyInput,
  'devices.list': emptyInput,
  'devices.revoke': z.object({ deviceId: uuidSchema }).strict(),
  'writer.claim': z
    .object({
      kind: z.enum(['initialBind', 'handoff', 'deployRecover', 'deviceAdd']),
      oneTimeToken: z.string().min(32).max(256),
      candidate: z
        .object({
          claimId: uuidSchema,
          secretDigest: digestSchema,
          name: z.string().trim().min(1).max(80).optional()
        })
        .strict()
    })
    .strict(),
  'writer.claimStatus': z.object({ claimId: uuidSchema }).strict(),
  'writer.handoffBegin': emptyInput,
  'writer.recoverIssue': emptyInput,
  'uploads.create': z
    .object({
      purpose: uploadPurposeSchema,
      contentType: imageContentTypeSchema
    })
    .strict(),
  'uploads.inspect': z.object({ uploadId: uuidSchema }).strict(),
  'play.grant': resourceLocatorInput,
  'subtitles.inspect': resourceLocatorInput,
  'subtitles.read': resourceLocatorInput.extend({ output: z.enum(['bilingual', 'japanese']), revision: digestSchema }),
  'subtitles.publish': resourceLocatorInput.extend({
    output: z.enum(['bilingual', 'japanese']),
    anchorRevision: digestSchema,
    replaceRevision: digestSchema.optional(),
    content: z.string().min(1).max(MANAGE_SUBTITLE_MAX_BYTES)
  }),
  'subtitles.listFiles': resourceLocatorInput,
  'subtitles.readFile': selectSubtitleFile,
  'subtitles.attachFile': resourceLocatorInput.extend({
    name: subtitleFileName, anchorRevision: digestSchema,
    body: z.string().min(4).max(SUBTITLE_BASE64_MAX_CHARS).regex(/^[A-Za-z0-9+/]+={0,2}$/)
  }),
  'subtitles.deleteFile': selectSubtitleFile,
  'tasks.get': z.object({ taskId: uuidSchema }).strict(),
  'tasks.list': z
    .object({
      libraryId: idSchema.optional(),
      kind: z.string().min(1).max(128).optional(),
      activeOnly: z.boolean().optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'tasks.cancel': z.object({ taskId: uuidSchema }).strict(),
  'operations.get': z.object({ operationId: uuidSchema }).strict(),
  'targetLists.create': z
    .object({
      kind: z.string().min(1).max(100),
      filterDigest: digestSchema,
      ids: idListSchema.optional(),
      videoFilter: targetVideoFilterSchema.optional(),
      actressFilter: targetActressFilterSchema.optional()
    })
    .strict(),
  'targetLists.count': z
    .object({
      kind: z.string().min(1).max(100),
      filterDigest: digestSchema,
      ids: idListSchema.optional(),
      videoFilter: targetVideoFilterSchema.optional(),
      actressFilter: targetActressFilterSchema.optional()
    })
    .strict(),
  'scrape.fields': z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('video'),
        id: idSchema,
        fields: videoScrapeFieldsSchema,
        sourceName: limitedTextSchema.optional(),
        ratingSourceName: limitedTextSchema.optional(),
        ratingLinkSupported: z.boolean().optional()
      })
      .strict(),
    z
      .object({
        kind: z.literal('actress'),
        id: idSchema,
        fields: actressScrapeFieldsSchema
      })
      .strict()
  ]),
  'targetLists.page': z
    .object({
      targetListId: uuidSchema,
      ...pageQuerySchema.shape
    })
    .strict(),
  'backup.control': backupRequestSchema,
  'home.load': z
    .object({
      seed: z.string().min(1).max(200),
      recentLimit: z.number().int().min(1).max(PAGE_SIZE_MAX).optional(),
      discoveryLimit: z.number().int().min(1).max(PAGE_SIZE_MAX).optional(),
      libraryIds: idListSchema.optional()
    })
    .strict(),
  'home.search': videoQuerySchema.extend({ libraryIds: idListSchema.optional() }).strict(),
  'videos.list': z
    .object({
      scope: catalogScopeSchema,
      query: videoQuerySchema.optional()
    })
    .strict(),
  'videos.selectionCards': z.strictObject({ entries: z.array(z.strictObject({
    videoId: idSchema, libraryId: idSchema.nullable(), resourceId: idSchema.optional()
  })).max(DIRECT_ID_BATCH_MAX) }),
  'videos.selectionPage': pageQuerySchema.extend({ source: videoSelectionSourceSchema }).strict(),
  'videos.cardsByIds': z.object({ videoIds: idListSchema }).strict(),
  'videos.get': z.object({ scope: catalogScopeSchema, videoId: idSchema }).strict(),
  'videos.sources': videoSourceQuerySchema,
  'videos.years': z.object({ scope: catalogScopeSchema }).strict(),
  'videos.edit': z.object({ videoId: idSchema, fields: videoEditFields }).strict(),
  'videos.applyTranslation': applyMetadataTranslationSchema,
  'videos.translationTargets': translationTargetsSchema,
  'videos.clearMeta': z.object({ videoId: idSchema }).strict(),
  'videos.markScrapeSuccess': z.object({ videoId: idSchema }).strict(),
  'videos.markScrapeFailed': z.object({ videoId: idSchema }).strict(),
  'videos.setRating': z.object({ videoId: idSchema, rating: z.number().min(0).max(5) }).strict(),
  'videos.correctImport': z
    .object({
      videoId: idSchema,
      code: codeSchema,
      discardPendingScrape: z.boolean()
    })
    .strict(),
  'videos.setPoster': z.object({ videoId: idSchema, image: catalogImageRefSchema }).strict(),
  'videos.importSamples': z
    .object({
      videoId: idSchema,
      images: z.array(catalogImageRefSchema).min(1).max(40)
    })
    .strict(),
  'videos.deleteSample': z.object({ videoId: idSchema, assetId: idSchema }).strict(),
  'videos.addManualTag': z.object({ videoId: idSchema, name: tagNameSchema }).strict(),
  'videos.addExistingManualTag': z.object({ videoId: idSchema, tagId: idSchema }).strict(),
  'videos.removeManualTag': z.object({ videoId: idSchema, tagId: idSchema }).strict(),
  'videos.importResource': z
    .object({
      libraryId: idSchema,
      code: z.union([codeSchema,z.literal('')]),
      title: limitedTextSchema.optional(),
      target: resourceTargetSchema,
      url: z.string().min(1).max(4096).optional(),
      kind: z.enum(['direct', 'web', 'magnet', 'ed2k']).optional(),
      displayName: limitedTextSchema.nullable().optional(),
      sizeBytes: z.number().nonnegative().nullable().optional(),
      resources: z
        .array(
          z
            .object({
              url: z.string().min(1).max(4096),
              kind: z.enum(['direct', 'web', 'magnet', 'ed2k']).optional(),
              displayName: limitedTextSchema.nullable().optional(),
              sizeBytes: z.number().nonnegative().nullable().optional()
            })
            .strict()
        )
        .max(20)
        .optional(),
      links: relatedLinksSchema.optional()
    })
    .strict(),
  'videos.getResource': z
    .object({ libraryId: idSchema, videoId: idSchema, resourceId: idSchema, includeFileRevision: z.boolean().optional() })
    .strict(),
  'videos.updateResource': z
    .object({
      libraryId: idSchema,
      videoId: idSchema,
      resourceId: idSchema,
      url: z.string().min(1).max(4096),
      kind: z.enum(['direct', 'web', 'magnet', 'ed2k']).optional(),
      displayName: limitedTextSchema.nullable().optional(),
      sizeBytes: z.number().nonnegative().nullable().optional()
    })
    .strict(),
  'videos.updateLocalResourceLabel': z
    .object({
      libraryId: idSchema,
      videoId: idSchema,
      resourceId: idSchema,
      label: limitedTextSchema.nullable()
    })
    .strict(),
  'videos.organize': playbackPlanSchema,
  'videos.fillMissingResourceQuality': resourceLocatorInput.extend({
    width: z.number().int().positive().max(65535),
    height: z.number().int().positive().max(65535)
  }),
  'videos.setPrimaryResource': z
    .object({ libraryId: idSchema, videoId: idSchema, resourceId: idSchema })
    .strict(),
  'videos.removeResource': z
    .object({
      libraryId: idSchema,
      videoId: idSchema,
      resourceId: idSchema,
      lastResourceMode: lastResourceModeSchema.optional(),
      notePlan: noteRemovalPlanSchema.optional()
    })
    .strict(),
  'videos.previewRemoveFromLibrary': z.object({ libraryId: idSchema, videoId: idSchema }).strict(),
  'videos.removeFromLibrary': z
    .object({ libraryId: idSchema, videoId: idSchema })
    .extend(planCommitSchema.shape)
    .strict(),
  'videos.previewMoveResource': z
    .object({
      sourceLibraryId: idSchema,
      targetLibraryId: idSchema,
      resourceId: idSchema
    })
    .strict(),
  'videos.moveResource': z
    .object({
      sourceLibraryId: idSchema,
      targetLibraryId: idSchema,
      resourceId: idSchema
    })
    .extend(planCommitSchema.shape)
    .strict(),
  'videos.previewDeleteGlobal': z.object({ videoId: idSchema }).strict(),
  'videos.deleteGlobal': z.object({ videoId: idSchema, noteAction: z.enum(['keep', 'trash']).optional() }).extend(planCommitSchema.shape).strict(),
  'videos.merge': z
    .object({
      retainedVideoId: idSchema,
      sourceVideoId: idSchema
    })
    .strict(),
  'videos.splitResource': z
    .object({ libraryId: idSchema, videoId: idSchema, resourceId: idSchema })
    .strict(),
  'videos.applyScrapeCandidate': z
    .object({
      videoId: idSchema,
      fields: videoScrapeFieldsSchema,
      mode: scrapeModeSchema,
      candidate: z.unknown(),
      sourceName: limitedTextSchema.max(200).optional(),
      ratingSourceName: limitedTextSchema.max(200).optional(),
      cover: catalogImageRefSchema.optional(),
      samples: z.array(catalogImageRefSchema).max(40).optional(),
      actressAvatars: z
        .array(
          z
            .object({
              name: limitedTextSchema.min(1),
              image: catalogImageRefSchema
            })
            .strict()
        )
        .max(40)
        .optional(),
      directorSelectionId: idSchema.optional(),
      directorAmbiguity: z.enum(['choice', 'preserve']).optional()
    })
    .strict(),
  'pendingVideoScrapes.count': emptyInput,
  'pendingVideoScrapes.existingIds': z
    .object({
      scrapeIds: z.array(idSchema).max(100).optional(),
      videoIds: idListSchema.optional()
    })
    .strict()
    .refine(
      (value) => !(value.scrapeIds != null && value.videoIds != null),
      'pending scrape existingIds cannot combine scrapeIds and videoIds'
    ),
  'pendingVideoScrapes.page': pageQuerySchema
    .extend({
      anchorId: idSchema.optional(),
      videoId: idSchema.optional()
    })
    .strict()
    .refine(
      (value) => !(value.anchorId != null && value.videoId != null),
      'pending scrape page cannot combine anchorId and videoId'
    ),
  'pendingVideoScrapes.get': z.object({ pendingScrapeId: idSchema }).strict(),
  'pendingVideoScrapes.list': emptyInput,
  'pendingVideoScrapes.replace': z
    .object({
      videoId: idSchema,
      selectedFields: videoScrapeFieldsSchema,
      applicableFields: videoScrapeFieldsSchema,
      updateMode: scrapeModeSchema,
      request: z.unknown().optional(),
      warnings: z.array(z.string().max(2000)).max(50).optional(),
      batchJobId: z.string().max(200).nullable().optional(),
      sources: z.array(pendingVideoScrapeSourceSchema).min(1).max(20)
    })
    .strict(),
  'pendingVideoScrapes.confirm': z
    .object({
      pendingScrapeId: idSchema,
      selections: z
        .array(
          z
            .object({
              sourceId: idSchema,
              candidateId: idSchema
            })
            .strict()
        )
        .min(1)
        .max(20),
      directorSelectionId: idSchema.optional(),
      mergeRetainedVideoId: idSchema.optional()
    })
    .strict(),
  'pendingVideoScrapes.discard': z.object({ pendingScrapeId: idSchema }).strict(),
  'tags.list': emptyInput,
  'tags.listManual': emptyInput,
  'tags.labels': z.object({ ids: idListSchema }).strict(),
  'tags.filterOptions': z
    .object({
      libraryId: idSchema.optional(),
      search: searchTextSchema.optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'tags.manualOptions': z
    .object({
      search: searchTextSchema.optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'actresses.list': z
    .object({
      search: searchTextSchema.optional(),
      gender: z.enum(['female', 'male', 'all']).optional(),
      sortBy: z.string().max(40).optional(),
      sortDir: sortDirSchema.optional()
    })
    .strict(),
  'actresses.listPage': z
    .object({
      filters: actressFiltersSchema.optional(),
      search: searchTextSchema.optional(),
      gender: z.enum(['female', 'male', 'all']).optional(),
      status: z.enum(['all', 'success', 'unscraped', 'failed']).optional(),
      avatar: z.enum(['all', 'with', 'without', 'without-face']).optional(),
      sortBy: z.string().max(40).optional(),
      sortDir: sortDirSchema.optional(),
      actressIds: idListSchema.optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'actresses.pickerPage': actressPickerQuery,
  'actresses.pickerGet': z.object({ actressId: idSchema }).strict(),
  'actresses.testTargetPage': actressPickerQuery,
  'actresses.mergeCandidates': actressPickerQuery.extend({ keepId: idSchema }).strict(),
  'actresses.galleryPage': z
    .object({
      actressId: idSchema,
      anchorId: idSchema.optional(),
      localOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(100).default(60),
      offset: pageQuerySchema.shape.offset
    })
    .strict(),
  'actresses.profile': z.object({ actressId: idSchema }).strict(),
  'actresses.metadata': z.object({ actressId: idSchema }).strict(),
  'actresses.videoPage': z
    .object({
      actressId: idSchema,
      withCover: z.boolean().optional(),
      limit: z.number().int().min(1).max(240).default(60),
      offset: pageQuerySchema.shape.offset
    })
    .strict(),
  'actresses.get': z.object({ actressId: idSchema }).strict(),
  'actresses.avatarSourceInfo': z.object({ actressId: idSchema }).strict(),
  'actresses.edit': z
    .object({
      actressId: idSchema,
      fields: actressProfileEditFieldsSchema
        .extend({ avatar: catalogImageRefSchema.optional() })
        .strict()
    })
    .strict(),
  'actresses.delete': z
    .object({
      actressId: idSchema,
      mode: z.enum(['only-unlinked', 'unlink-videos-and-delete'])
    })
    .strict(),
  'actresses.deleteBatch': z
    .object({
      ids: idListSchema.min(1),
      mode: z.enum(['only-unlinked', 'unlink-videos-and-delete'])
    })
    .strict(),
  'actresses.deletePreview': z.object({ ids: idListSchema.min(1) }).strict(),
  'actresses.clearMeta': z.object({ actressId: idSchema }).strict(),
  'actresses.importGallery': z
    .object({
      actressId: idSchema,
      images: z.array(catalogImageRefSchema).min(1).max(40)
    })
    .strict(),
  'actresses.deleteGallery': z.object({ actressId: idSchema, assetId: idSchema }).strict(),
  'actresses.setPoster': z
    .object({
      actressId: idSchema,
      image: catalogImageRefSchema,
      slot: z.literal('galleryPoster').optional()
    })
    .strict(),
  'actresses.merge': z
    .object({
      retainedActressId: idSchema,
      sourceActressId: idSchema,
      mainNameActressId: idSchema
    })
    .strict(),
  'actresses.markScrapeSuccess': z.object({ actressId: idSchema }).strict(),
  'actresses.markScrapeFailed': z.object({ actressId: idSchema }).strict(),
  'actresses.applyCrop': z
    .object({
      actressId: idSchema,
      sourceAssetId: idSchema,
      sourceDigest: digestSchema,
      sourceVersion: z.string().min(1).max(128),
      image: catalogImageRefSchema
    })
    .strict(),
  'actresses.applyScrapeCandidate': z
    .object({
      actressId: idSchema,
      candidate: z.unknown(),
      avatar: catalogImageRefSchema.optional(),
      gallery: z.array(catalogImageRefSchema).max(40).optional(),
      fields: actressScrapeFieldsSchema.optional(),
      mode: scrapeModeSchema.optional()
    })
    .strict(),
  'actressConflicts.list': emptyInput,
  'actressConflicts.queuePage': pageQuerySchema.safeExtend({
    anchorName: limitedTextSchema.min(1).optional()
  }),
  'actressConflicts.get': z.union([
    z.object({ pendingId: idSchema }).strict(),
    z.object({ normalizedName: limitedTextSchema.min(1) }).strict()
  ]),
  'actressConflicts.count': emptyInput,
  'actressConflicts.summary': emptyInput,
  'actressConflicts.inspectName': z.object({ name: limitedTextSchema.min(1) }).strict(),
  'actressConflicts.submit': z
    .object({
      actressId: idSchema,
      pluginName: limitedTextSchema.min(1),
      pluginSource: z.enum(['builtin', 'user', 'composite']),
      pluginVersion: z.string().max(80).nullable().optional(),
      queryName: limitedTextSchema.min(1),
      selectedFields: actressScrapeFieldsSchema,
      applicableFields: actressScrapeFieldsSchema,
      mode: scrapeModeSchema,
      candidate: z.unknown(),
      warnings: z.array(z.string().max(2000)).max(50).optional(),
      batchJobId: z.string().max(200).nullable().optional(),
      avatar: catalogImageRefSchema.optional(),
      gallery: z.array(catalogImageRefSchema).max(40).optional()
    })
    .strict(),
  'actressConflicts.discard': z.object({ pendingId: idSchema }).strict(),
  'actressConflicts.validateIllegal': z
    .object({ pendingId: idSchema, replacements: z.unknown() })
    .strict(),
  'actressConflicts.resolve': z.object({ pendingId: idSchema, choices: z.unknown() }).strict(),
  'organizations.list': z
    .object({
      role: organizationRoleSchema,
      search: searchTextSchema.optional(),
      sortBy: classificationSortSchema.optional(),
      sortDir: sortDirSchema.optional()
    })
    .strict(),
  'organizations.page': z
    .object({
      role: organizationRoleSchema,
      search: searchTextSchema.optional(),
      sortBy: classificationSortSchema.optional(),
      sortDir: sortDirSchema.optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'organizations.get': z
    .object({
      organizationId: idSchema,
      role: organizationRoleSchema.optional()
    })
    .strict(),
  'organizations.options': z
    .object({
      search: searchTextSchema.optional()
    })
    .strict(),
  'organizations.mergeOptions': z
    .object({
      organizationId: idSchema.optional(),
      search: searchTextSchema.optional()
    })
    .strict(),
  'organizations.create': z
    .object({
      role: organizationRoleSchema,
      mainName: limitedTextSchema.min(1),
      aliases: tagNamesSchema.optional(),
      summary: limitedTextSchema.nullable().optional(),
      links: relatedLinksSchema.optional()
    })
    .strict(),
  'organizations.update': z
    .object({
      organizationId: idSchema,
      mainName: limitedTextSchema.min(1),
      aliases: tagNamesSchema.optional(),
      summary: limitedTextSchema.nullable().optional(),
      keepPreviousMainName: z.boolean().optional(),
      links: relatedLinksSchema.optional()
    })
    .strict(),
  'organizations.merge': z.object({ targetId: idSchema, sourceId: idSchema }).strict(),
  'organizations.roleRemovePreview': z
    .object({ organizationId: idSchema, role: organizationRoleSchema })
    .strict(),
  'organizations.roleRemove': z
    .object({ organizationId: idSchema, role: organizationRoleSchema })
    .extend(planCommitSchema.shape)
    .strict(),
  'organizations.deletePreview': z.object({ organizationId: idSchema }).strict(),
  'organizations.delete': z
    .object({ organizationId: idSchema })
    .extend(planCommitSchema.shape)
    .strict(),
  'directors.page': z
    .object({
      search: searchTextSchema.optional(),
      sortBy: classificationSortSchema.optional(),
      sortDir: sortDirSchema.optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'directors.list': z.object({ search: searchTextSchema.optional() }).strict(),
  'directors.get': z.object({ directorId: idSchema }).strict(),
  'directors.options': z.object({ search: searchTextSchema.optional() }).strict(),
  'directors.create': z
    .object({
      mainName: limitedTextSchema.min(1),
      aliases: tagNamesSchema.optional()
    })
    .strict(),
  'directors.update': z
    .object({
      directorId: idSchema,
      mainName: limitedTextSchema.min(1),
      aliases: tagNamesSchema.optional()
    })
    .strict(),
  'directors.merge': z.object({ targetId: idSchema, sourceId: idSchema }).strict(),
  'directors.deletePreview': z.object({ directorId: idSchema }).strict(),
  'directors.delete': z.object({ directorId: idSchema }).extend(planCommitSchema.shape).strict(),
  'series.list': z.object({ search: searchTextSchema.optional() }).strict(),
  'series.page': z
    .object({
      search: searchTextSchema.optional(),
      sortBy: classificationSortSchema.optional(),
      sortDir: sortDirSchema.optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'series.get': z.object({ seriesId: idSchema }).strict(),
  'series.options': z.object({ search: searchTextSchema.optional() }).strict(),
  'series.create': z
    .object({
      mainName: limitedTextSchema.min(1),
      organizationId: idSchema.nullable().optional()
    })
    .strict(),
  'series.update': z
    .object({
      seriesId: idSchema,
      mainName: limitedTextSchema.min(1),
      organizationId: idSchema.nullable().optional()
    })
    .strict(),
  'series.merge': z.object({ targetId: idSchema, sourceId: idSchema }).strict(),
  'series.deletePreview': z.object({ seriesId: idSchema }).strict(),
  'series.delete': z.object({ seriesId: idSchema }).extend(planCommitSchema.shape).strict(),
  'classificationImages.page': z
    .object({ entity: classificationEntitySchema })
    .extend(pageQuerySchema.shape)
    .strict(),
  'classificationImages.candidates': z.object({ entity: classificationEntitySchema }).strict(),
  'classificationImages.set': z
    .object({
      entity: classificationEntitySchema,
      image: z.union([
        catalogImageRefSchema,
        z.object({ kind: z.literal('videoCover'), videoId: idSchema }).strict()
      ])
    })
    .strict(),
  'notes.tags': z.strictObject({ search: searchTextSchema.optional(), limit: z.int().min(1).max(100).optional(), offset: z.int().nonnegative().optional() }),
  'notes.previewShift': noteShiftSchema,
  'notes.shift': noteShiftCommitSchema,
  'notes.exportNotes': exportNotesSchema,
  'notes.previewImport': previewNoteImportSchema,
  'notes.importNotes': importNotesSchema,
  'notes.playlists': clipPlaylistQuerySchema,
  'notes.changePlaylist': clipPlaylistChangeSchema,
  'notes.queue': clipQueueQuerySchema,
  'notes.source': noteSourceQuerySchema,
  'notes.storage': z.strictObject({}),
  'notes.bulk': videoNoteBulkSchema,
  'notes.previewRemoval': noteRemovalTargetSchema,
  'notes.get': z.strictObject({ id: z.uuid() }),
  'notes.list': videoNoteQuerySchema,
  'notes.trash': z.strictObject({ id: z.uuid() }),
  'notes.restore': z.strictObject({ id: z.uuid() }),
  'notes.purge': z.strictObject({ id: z.uuid() }),
  'notes.update': videoNoteUpdateSchema.omit({ revision: true }),
  'notes.create': videoNoteInputSchema,
  'playlists.list': emptyInput,
  'playlists.listPage': pageQuerySchema.extend({ kind: z.enum(['builtin', 'custom']).optional() })
    .extend({
      search: searchTextSchema.optional(),
      videoId: idSchema.optional(),
      locale: z.string().max(100).optional()
    })
    .strict(),
  'playlists.get': playlistSortSchema,
  'playlists.getPage': playlistPageSchema,
  'playlists.metadata': playlistSortSchema,
  'playlists.videoPage': playlistPageSchema,
  'playlists.create': z
    .object({
      name: limitedTextSchema.min(1),
      description: limitedTextSchema.nullable().optional(),
      cover: catalogImageRefSchema.optional(),
      links: relatedLinksSchema.optional()
    })
    .strict(),
  'playlists.update': z
    .object({
      playlistId: idSchema,
      name: limitedTextSchema.min(1),
      description: limitedTextSchema.nullable().optional(),
      cover: catalogImageRefSchema.optional(),
      links: relatedLinksSchema.optional()
    })
    .strict(),
  'playlists.delete': z.object({ playlistId: idSchema }).strict(),
  'playlists.listForVideo': z.object({ videoId: idSchema }).strict(),
  'playlists.saveSelection': z.union([
    z.strictObject({ name: limitedTextSchema.trim().min(1), videoIds: idListSchema.min(1) }),
    z.strictObject({ playlistId: idSchema, videoIds: idListSchema.min(1) })
  ]),
  'playlists.addVideo': z.object({ playlistId: idSchema, videoId: idSchema }).strict(),
  'playlists.removeVideo': z.object({ playlistId: idSchema, videoId: idSchema }).strict(),
  'playlists.applyImport': z
    .object({
      name: limitedTextSchema.min(1),
      videoIds: idListSchema.min(1).optional(),
      entries: z.array(playlistImportEntrySchema).min(1).max(DIRECT_ID_BATCH_MAX).optional(),
      libraryId: idSchema,
      cover: catalogImageRefSchema.optional(),
      sourceUrl: z.string().url().max(2048).optional(),
      videoLinks: z.array(playlistImportVideoLinkSchema).max(DIRECT_ID_BATCH_MAX).optional()
    })
    .strict()
    .refine((value) => Boolean(value.entries?.length || value.videoIds?.length), {
      message: '清单导入至少需要一个影片或导入条目。'
    }),
  'libraries.list': z.object({ includeArchived: z.boolean().optional() }).strict(),
  'libraries.get': z.object({ libraryId: idSchema }).strict(),
  'libraries.create': z
    .object({
      productionType: z.enum(['studio', 'personal']).optional(),
      autoPersonalCover: z.boolean().optional(),
      name: limitedTextSchema.min(1),
      icon: z.string().max(40).optional(),
      color: z.string().max(40).optional(),
      remoteRoots: z.array(createRootSelectionSchema).max(100).optional(),
      config: mediaLibraryConfigPatchSchema.optional()
    })
    .strict(),
  'libraries.coverTargets': z.object({
    // Without a library, only pending imports assigned to the caller are visible.
    libraryId: idSchema.optional(),
    afterVideoId: z.number().int().nonnegative().optional()
  }).strict(),
  'libraries.fillCover': resourceLocatorInput.extend({
    automatic: z.boolean(),
    source: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('prepare') }).strict(),
      z.object({ kind: z.literal('skip') }).strict(),
      z.object({ kind: z.literal('upload'), uploadId: uuidSchema }).strict()
    ])
  }),
  'libraries.update': z
    .object({
      libraryId: idSchema,
      productionType: z.enum(['studio', 'personal']).optional(),
      autoPersonalCover: z.boolean().optional(),
      name: limitedTextSchema.min(1).optional(),
      icon: z.string().max(40).optional(),
      color: z.string().max(40).optional(),
      position: z.number().int().nonnegative().optional()
    })
    .strict(),
  'libraries.updateConfig': z
    .object({
      libraryId: idSchema,
      patch: mediaLibraryConfigPatchSchema
    })
    .strict(),
  'libraries.networkPreview': networkRootPreviewRequestSchema,
  'libraries.networkCommit': networkRootCommitSchema,
  'libraries.browseMount': z
    .object({
      includeStorage: z.boolean().optional(),
      mountSelectionId: z.string().min(1).max(200).optional(),
      relativePath: z.string().max(1024).optional(),
      search: z.string().max(100).optional()
    })
    .strict(),
  'libraries.addRoot': z
    .object({
      libraryId: idSchema,
      root: mountSelectionSchema.extend({
        position: z.number().int().nonnegative().optional(),
        state: z.enum(['active', 'pending_removal', 'disabled']).optional()
      })
    })
    .strict(),
  'libraries.updateRoot': z
    .object({
      libraryId: idSchema,
      rootId: idSchema,
      position: z.number().int().nonnegative().optional(),
      state: z.enum(['active', 'pending_removal', 'disabled']).optional()
    })
    .strict(),
  'libraries.removeRoot': z
    .object({ libraryId: idSchema, rootId: idSchema })
    .extend(planCommitSchema.shape)
    .strict(),
  'libraries.removeRootPreview': z.object({ libraryId: idSchema, rootId: idSchema }).strict(),
  'libraries.cancelRootRemoval': z.object({ libraryId: idSchema, rootId: idSchema }).strict(),
  'libraries.archive': z.object({ libraryId: idSchema }).strict(),
  'libraries.restore': z.object({ libraryId: idSchema }).strict(),
  'libraries.deletePreview': z.object({ libraryId: idSchema }).strict(),
  'libraries.delete': z.object({ libraryId: idSchema }).extend(planCommitSchema.shape).strict(),
  'scans.run': z.object({ libraryId: idSchema }).strict(),
  'scans.cancel': z.object({ libraryId: idSchema, taskId: uuidSchema.optional() }).strict(),
  'scans.getLatest': z.object({ libraryId: idSchema }).strict(),
  'scans.auditGet': z.object({ libraryId: idSchema }).strict(),
  'scans.auditHeader': z.object({ libraryId: idSchema }).strict(),
  'scans.auditPage': z
    .object({
      libraryId: idSchema,
      section: z.enum(SCAN_AUDIT_SECTIONS).optional(),
      outcome: z.enum(SCAN_AUDIT_OUTCOMES).optional(),
      attention: z.boolean().optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'scans.auditViewPage': z
    .object({
      libraryId: idSchema,
      tab: z.enum(['failed', 'all', 'added_updated', 'skipped', 'changes']),
      outcome: z
        .enum([
          'all',
          'added',
          'updated',
          'pending',
          'skipped',
          'unrecognized',
          'strm_failure',
          'processing_failure'
        ])
        .optional(),
      changesFilter: z.enum(['all', 'removed', 'promoted', 'deleted']).optional(),
      search: searchTextSchema.optional(),
      locale: z.string().min(1).max(100).optional(),
      anchor: scanAuditViewAnchorSchema.optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'files.renamePreview': z
    .object({
      libraryId: idSchema,
      location: rootRelativeSchema,
      newFileName: z.string().min(1).max(512)
    })
    .strict(),
  'files.rename': z
    .object({
      libraryId: idSchema,
      resourceId: idSchema.optional(),
      location: rootRelativeSchema,
      newFileName: z.string().min(1).max(512)
    })
    .extend(planCommitSchema.shape)
    .strict(),
  'files.importManual': z
    .object({
      libraryId: idSchema,
      location: rootRelativeSchema,
      code: codeSchema,
      target: resourceTargetSchema
    })
    .strict(),
  'pendingAudit.presence': z
    .object({
      libraryId: idSchema,
      ...pendingAuditIdListsSchema.shape
    })
    .strict()
    .refine(
      (value) => value.groupIds.length + value.scrapeIds.length <= 100,
      'pending audit ids must total at most 100'
    ),
  'pendingScan.queuePage': z
    .object({
      libraryId: idSchema.optional(),
      anchor: pendingScanAnchorSchema.optional(),
      ...pageQuerySchema.shape
    })
    .strict(),
  'pendingScan.queueCount': z.object({ libraryId: idSchema.optional() }).strict(),
  'pendingScan.get': z.object({ groupId: idSchema }).strict(),
  'pendingScan.list': z.object({ libraryId: idSchema.optional() }).strict(),
  'pendingScan.resolve': pendingScanResolutionSchema,
  'nfo.getOptions': emptyInput,
  'nfo.updatePreferences': nfoPreferencesSchema,
  'nfo.plan': nfoPreferencesSchema
    .extend({ collisionPolicy: z.enum(['skip', 'replace']) })
    .strict(),
  'nfo.discardPlan': z.object({ planId: uuidSchema }).strict(),
  'nfo.start': z.object({ planId: uuidSchema, planDigest: digestSchema }).strict(),
  'nfo.terminate': z.object({ taskId: uuidSchema }).strict(),
  'nfo.state': emptyInput,
  'browser.status': emptyInput,
  'browser.setEnabled': z.object({ enabled: z.boolean() }).strict(),
  'browser.pairOpen': emptyInput,
  'browser.pairClose': emptyInput,
  'browser.pairInspect': z.object({ code: z.string().min(1).max(32) }).strict(),
  'browser.pairDecide': z
    .object({
      code: z.string().min(1).max(32),
      decision: z.enum(['approve', 'deny'])
    })
    .strict(),
  'browser.playerRemove': z.object({ deviceId: z.string().regex(/^[a-f0-9]{32}$/) }).strict(),
  'browser.deviceRemove': z.object({ deviceId: z.string().min(1).max(80) }).strict(),
  'browser.deviceRename': z
    .object({
      deviceId: z.string().min(1).max(80),
      name: limitedTextSchema.min(1)
    })
    .strict(),
  'browser.deviceReset': z.object({ deviceId: z.string().min(1).max(80) }).strict(),
  'browser.revokeSessions': emptyInput,
  'catalog.overviewStats': emptyInput,
  'catalog.storageInfo': emptyInput,
  'agentMetadata.preview': z
    .object({
      candidate: agentCandidateSchema,
      selection: agentSelectionSchema,
      reviewRevision: z.number().int().positive().optional()
    })
    .strict(),
  'agentMetadata.findReady': z
    .object({
      target: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('video'), id: idSchema }).strict(),
        z.object({ kind: z.literal('actress'), id: idSchema }).strict()
      ])
    })
    .strict(),
  'agentMetadata.apply': z
    .object({
      draftId: z.string().min(1).max(200),
      reviewToken: z.string().min(1).max(200),
      uploads: z.array(catalogImageRefSchema).max(40).optional(),
      transfer: z
        .object({
          candidate: agentCandidateSchema,
          review: agentReviewSchema,
          uploads: z
            .array(
              z
                .object({
                  field: z.enum(['cover', 'samples', 'actressAvatar', 'avatar', 'gallery']),
                  position: z.number().int().nonnegative().max(100),
                  image: z
                    .object({
                      kind: z.literal('upload'),
                      uploadId: z.string().min(1).max(200)
                    })
                    .strict()
                })
                .strict()
            )
            .max(100)
        })
        .strict()
        .optional()
    })
    .strict(),
  'agentMetadata.discard': z.object({ draftId: z.string().min(1).max(200) }).strict()
} as const satisfies Record<ManageOperationId, z.ZodType>

export type ManageOperationInput<K extends ManageOperationId> = z.infer<
  (typeof MANAGE_OPERATION_INPUTS)[K]
>
