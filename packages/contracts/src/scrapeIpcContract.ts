import { IPC } from './ipc-channels'
import type {
  ActressAvatarCropTargetPage,
  ActressAvatarAutoCropRequest,
  ActressAvatarAutoCropResponse
} from './actressAvatarCropTypes'
import type {
  ActressBatchScrapeFilter,
  ActressBatchScrapeRequest,
  ActressScrapeDisposition,
  ActressScrapeField,
  ActressScrapeUpdateMode
} from './actressScrapeTypes'
import type {
  CompositeScraperInput,
  ScraperPluginDescriptor,
  ScraperPluginPackage,
  ScraperPluginUpdateInput
} from './scraperPluginTypes'
import type {
  VideoBatchScrapeFilter,
  VideoBatchScrapeRequest,
  VideoRematchBatchRequest,
  VideoRematchScope,
  VideoScrapeField,
  VideoScrapeOneResult,
  VideoScrapeTranslation,
  VideoScrapeUpdateMode
} from './videoScrapeTypes'
import type {
  PendingVideoScrape,
  PendingVideoScrapePage,
  PendingVideoScrapePageQuery,
  PendingVideoScrapeConfirmInput,
  PendingVideoScrapeResolutionResult
} from './videoScrapeTypes'
import type { BatchProgress, BatchScrapeState } from './batchScrapeTypes'
import type {
  ScraperServiceConfigInput,
  ScraperServiceConnectionResult,
  ScraperServiceId,
  ScraperServicePublicConfig
} from './scraperServiceTypes'
import type {
  IpcContractArgs,
  IpcContractChannel,
  IpcContractResult,
  IpcEventChannel,
  IpcEventPayload
} from './typedIpcContract'

export interface ScrapeIpcContract {
  [IPC.SCRAPE_ONE]: {
    args: [
      videoId: number,
      scraperName?: string,
      fields?: VideoScrapeField[],
      mode?: VideoScrapeUpdateMode,
      directorSelectionId?: number,
      libraryId?: number,
      translation?: VideoScrapeTranslation
    ]
    result: VideoScrapeOneResult
  }
  [IPC.PENDING_VIDEO_SCRAPE_COUNT]: { args: []; result: number }
  [IPC.PENDING_VIDEO_SCRAPE_EXISTING_IDS]: { args: [ids: number[]]; result: number[] }
  [IPC.PENDING_VIDEO_SCRAPE_PAGE]: { args: [query: PendingVideoScrapePageQuery]; result: PendingVideoScrapePage }
  [IPC.PENDING_VIDEO_SCRAPE_GET]: { args: [id: number]; result: PendingVideoScrape | null }
  [IPC.PENDING_VIDEO_SCRAPE_LIST]: { args: []; result: PendingVideoScrape[] }
  [IPC.PENDING_VIDEO_SCRAPE_CONFIRM]: {
    args: [input: PendingVideoScrapeConfirmInput]
    result: PendingVideoScrapeResolutionResult
  }
  [IPC.PENDING_VIDEO_SCRAPE_DISCARD]: {
    args: [pendingScrapeId: number]
    result: boolean
  }
  [IPC.SCRAPE_BATCH_START]: { args: [scraperName?: string]; result: boolean }
  [IPC.SCRAPE_BATCH_CANCEL]: { args: []; result: boolean }
  [IPC.SCRAPE_VIDEO_BATCH_COUNT]: { args: [filter: VideoBatchScrapeFilter]; result: number }
  [IPC.SCRAPE_VIDEO_BATCH_START]: { args: [request: VideoBatchScrapeRequest]; result: boolean }
  [IPC.SCRAPE_VIDEO_BATCH_CANCEL]: { args: []; result: boolean }
  [IPC.SCRAPE_REMATCH_COUNT]: { args: [scope: VideoRematchScope]; result: number }
  [IPC.SCRAPE_REMATCH_BATCH_START]: {
    args: [request: VideoRematchBatchRequest]
    result: boolean
  }
  [IPC.SCRAPE_REMATCH_BATCH_CANCEL]: { args: []; result: boolean }
  [IPC.BATCH_SCRAPE_STATE]: { args: []; result: BatchScrapeState }
  [IPC.BATCH_SCRAPE_PAUSE]: { args: [expectedJobId?: string]; result: boolean }
  [IPC.BATCH_SCRAPE_RESUME]: { args: [expectedJobId?: string]; result: boolean }
  [IPC.BATCH_SCRAPE_DISCARD]: { args: [expectedJobId?: string]; result: boolean }
  [IPC.AVATAR_AUTO_CROP_BATCH_BEGIN]: { args: []; result: string }
  [IPC.AVATAR_AUTO_CROP_BATCH_TARGETS]: { args: [token: string, afterId: number]; result: ActressAvatarCropTargetPage }
  [IPC.AVATAR_AUTO_CROP_BATCH_END]: { args: [token: string]; result: boolean }
  [IPC.SCRAPER_LIST]: { args: []; result: string[] }
  [IPC.SCRAPER_PLUGIN_DETAILS]: { args: []; result: ScraperPluginDescriptor[] }
  [IPC.PLUGIN_IMPORT]: { args: []; result: ScraperPluginDescriptor | null }
  [IPC.SCRAPER_PLUGIN_EXPORT]: { args: [name: string]; result: string | null }
  [IPC.SCRAPER_PLUGIN_PACKAGE]: { args: [name: string]; result: ScraperPluginPackage }
  [IPC.SCRAPER_PLUGIN_UPDATE]: {
    args: [name: string, input: ScraperPluginUpdateInput]
    result: ScraperPluginDescriptor
  }
  [IPC.SCRAPER_PLUGIN_DELETE]: { args: [name: string]; result: boolean }
  [IPC.SCRAPER_SERVICE_CONFIG_GET]: {
    args: [serviceId: ScraperServiceId]
    result: ScraperServicePublicConfig
  }
  [IPC.SCRAPER_SERVICE_CONFIG_SAVE]: {
    args: [serviceId: ScraperServiceId, input: ScraperServiceConfigInput]
    result: ScraperServicePublicConfig
  }
  [IPC.SCRAPER_SERVICE_CONFIG_TEST]: {
    args: [serviceId: ScraperServiceId, input: ScraperServiceConfigInput]
    result: ScraperServiceConnectionResult
  }
  [IPC.SCRAPER_SERVICE_CONFIG_CLEAR]: {
    args: [serviceId: ScraperServiceId]
    result: boolean
  }
  [IPC.SCRAPER_COMPOSITE_CREATE]: {
    args: [input: CompositeScraperInput]
    result: ScraperPluginDescriptor
  }
  [IPC.SCRAPER_COMPOSITE_UPDATE]: {
    args: [name: string, input: CompositeScraperInput]
    result: ScraperPluginDescriptor
  }
  [IPC.SCRAPER_COMPOSITE_DELETE]: { args: [name: string]; result: boolean }
  [IPC.ACTRESS_SCRAPER_LIST]: { args: []; result: string[] }
  [IPC.ACTRESS_SCRAPER_PLUGIN_DETAILS]: { args: []; result: ScraperPluginDescriptor[] }
  [IPC.ACTRESS_SCRAPER_PLUGIN_EXPORT]: { args: [name: string]; result: string | null }
  [IPC.ACTRESS_SCRAPER_PLUGIN_PACKAGE]: { args: [name: string]; result: ScraperPluginPackage }
  [IPC.ACTRESS_SCRAPER_PLUGIN_UPDATE]: {
    args: [name: string, input: ScraperPluginUpdateInput]
    result: ScraperPluginDescriptor
  }
  [IPC.ACTRESS_SCRAPER_PLUGIN_DELETE]: { args: [name: string]; result: boolean }
  [IPC.ACTRESS_SCRAPER_COMPOSITE_CREATE]: {
    args: [input: CompositeScraperInput]
    result: ScraperPluginDescriptor
  }
  [IPC.ACTRESS_SCRAPER_COMPOSITE_UPDATE]: {
    args: [name: string, input: CompositeScraperInput]
    result: ScraperPluginDescriptor
  }
  [IPC.ACTRESS_SCRAPER_COMPOSITE_DELETE]: { args: [name: string]; result: boolean }
  [IPC.ACTRESS_SCRAPE_ONE]: {
    args: [
      actressId: number,
      scraperName?: string,
      fields?: ActressScrapeField[],
      mode?: ActressScrapeUpdateMode,
      queryName?: string,
      useAliases?: boolean,
      autoCropAvatar?: boolean
    ]
    result: ActressScrapeDisposition
  }
  [IPC.ACTRESS_SCRAPE_BATCH_COUNT]: { args: [filter: ActressBatchScrapeFilter]; result: number }
  [IPC.ACTRESS_SCRAPE_BATCH_START]: {
    args: [request?: ActressBatchScrapeRequest | string]
    result: boolean
  }
  [IPC.ACTRESS_SCRAPE_BATCH_CANCEL]: { args: []; result: boolean }
  [IPC.ACTRESS_AVATAR_AUTO_CROP_RESULT]: {
    args: [response: ActressAvatarAutoCropResponse]
    result: boolean
  }
}

export interface ScrapeIpcEventContract {
  [IPC.SCRAPE_BATCH_PROGRESS]: BatchProgress
  [IPC.SCRAPE_VIDEO_BATCH_PROGRESS]: BatchProgress
  [IPC.SCRAPE_REMATCH_BATCH_PROGRESS]: BatchProgress
  [IPC.ACTRESS_SCRAPE_BATCH_PROGRESS]: BatchProgress
  [IPC.ACTRESS_AVATAR_AUTO_CROP_REQUEST]: ActressAvatarAutoCropRequest
}

export type ScrapeIpcChannel = IpcContractChannel<ScrapeIpcContract>
export type ScrapeIpcArgs<Channel extends ScrapeIpcChannel> =
  IpcContractArgs<ScrapeIpcContract, Channel>
export type ScrapeIpcResult<Channel extends ScrapeIpcChannel> =
  IpcContractResult<ScrapeIpcContract, Channel>
export type ScrapeIpcEventChannel = IpcEventChannel<ScrapeIpcEventContract>
export type ScrapeIpcEvent<Channel extends ScrapeIpcEventChannel> =
  IpcEventPayload<ScrapeIpcEventContract, Channel>
