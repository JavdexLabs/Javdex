import { normalizeAppearance, type DesktopAppearance } from './desktop/appearance'
import { DEFAULT_AVATAR_FACE_RATIO, DEFAULT_AVATAR_FACE_SCALE_PRESET, type AvatarFaceScalePreset } from './avatarFaceScale'
import { DEFAULT_AVATAR_CENTERING_MODE, type AvatarCenteringMode } from './avatarCentering'
import type {
  CompositeScraperDefinition,
  ScraperPluginDelaySettings,
  ScraperPluginPreLoginSettings
} from './scraperPluginTypes'
import type { LibraryScanSummary } from './libraryTypes'
import { DEFAULT_MODEL_CONTEXT_TOKENS } from './modelManagementTypes'
import { networkProxyRoute, networkProxySettings, type NetworkProxySettings } from './networkProxy'
import {
  DEFAULT_SCRAPER_SERVICE_CONFIGS,
  type ScraperServiceConfigs
} from './scraperServiceTypes'
import {
  DEFAULT_NFO_EXPORT_PREFERENCES,
  type NfoExportPreferences
} from './nfoExportTypes'

export { normalizeTheme, type ThemeId } from './desktop/appearance'

export const COVER_DISPLAY_MODES = ['portrait', 'landscape'] as const

export type CoverDisplayMode = (typeof COVER_DISPLAY_MODES)[number]

export function normalizeCoverDisplayMode(value: unknown): CoverDisplayMode {
  return value === 'landscape' ? 'landscape' : 'portrait'
}

export const COVER_SIZE_PRESETS = ['sm', 'md', 'lg', 'xl'] as const

export type CoverSizePreset = (typeof COVER_SIZE_PRESETS)[number]

export function normalizeCoverSizePreset(value: unknown): CoverSizePreset {
  return COVER_SIZE_PRESETS.includes(value as CoverSizePreset) ? (value as CoverSizePreset) : 'md'
}

export const LIST_LOAD_MODES = ['scroll', 'paged'] as const

export type ListLoadMode = (typeof LIST_LOAD_MODES)[number]

export function normalizeListLoadMode(value: unknown): ListLoadMode {
  return value === 'paged' ? 'paged' : 'scroll'
}

export const LIST_PAGE_SIZES = [20, 50, 100, 200] as const

export type ListPageSize = (typeof LIST_PAGE_SIZES)[number]

export function normalizeListPageSize(value: unknown): ListPageSize {
  const parsed = typeof value === 'number' ? value : Number(value)
  return LIST_PAGE_SIZES.includes(parsed as ListPageSize) ? (parsed as ListPageSize) : 100
}

export const PRIVACY_MODE_SCOPES = [
  'covers',
  'videoSamples',
  'actressGallery',
  'actressDefaultAvatar',
  'imagePreview',
  'mediaEditors',
  'globalBackground'
] as const

export type PrivacyModeScope = (typeof PRIVACY_MODE_SCOPES)[number]

export const AUTO_SCAN_INTERVAL_MINUTES = [15, 30, 60, 180, 360, 1440] as const

export type AutoScanIntervalMinutes = (typeof AUTO_SCAN_INTERVAL_MINUTES)[number]

export function normalizeAutoScanIntervalMinutes(value: unknown): AutoScanIntervalMinutes {
  const parsed = typeof value === 'number' ? value : Number(value)
  return AUTO_SCAN_INTERVAL_MINUTES.includes(parsed as AutoScanIntervalMinutes)
    ? (parsed as AutoScanIntervalMinutes)
    : 60
}

export function normalizePrivacyModeScopes(value: unknown): PrivacyModeScope[] {
  if (!Array.isArray(value)) return [...PRIVACY_MODE_SCOPES]
  const validScopes = new Set<unknown>(PRIVACY_MODE_SCOPES)
  return Array.from(
    new Set(value.filter((scope): scope is PrivacyModeScope => validScopes.has(scope)))
  )
}

// Keep the existing resource preference key so upgrades preserve explicit choices.
export const DEFAULT_VIDEO_BADGES = {
  showVideoUnscrapedBadge: true,
  showVideoScrapeIssues: true,
  showVideoEditionBadges: true,
  showVideoNoteCount: true,
  showVideoQualityBadge: true,
  showVideoVrBadge: true,
  showVideoVersionCount: false,
  showVideoResourceTypeBadges: false
}

export type VideoBadgeSettings = typeof DEFAULT_VIDEO_BADGES

export function normalizeVideoBadges(settings: Partial<VideoBadgeSettings>): VideoBadgeSettings {
  const result = { ...DEFAULT_VIDEO_BADGES }
  for (const key of Object.keys(result) as (keyof VideoBadgeSettings)[]) {
    const value = settings[key]
    if (typeof value === 'boolean') result[key] = value
  }
  return result
}

export interface AppSettings extends DesktopAppearance, VideoBadgeSettings {
  /** Hide the main window on close; explicit application quit still exits. */
  closeToTray: boolean
  /** Folders to scan for media files. */
  libraryPaths: string[]
  /** Internal queue: roots whose local resource records are removed after the next successful scan. */
  pendingLibraryPathCleanups: string[]
  /** Opt-in destructive cleanup run only after a safe full library scan. */
  autoDeleteResourceLessVideos: boolean
  /** Run a full library scan in the background when the configured interval is due. */
  autoScanEnabled: boolean
  /** Minimum elapsed minutes between automatic full-library scans. */
  autoScanIntervalMinutes: AutoScanIntervalMinutes
  /** Most recent scan audit record. */
  lastLibraryScanSummary: LibraryScanSummary | null
  /** Persisted snapshot of files whose code was not recognized by the latest safe scan. */
  unrecognizedFiles: string[]
  /** Completion time of the safe scan that produced the actionable snapshot. */
  unrecognizedFilesScanFinishedAt: string | null
  /** Minimum local file duration (minutes) required for scan import; 0 disables the filter. */
  minScanImportDurationMinutes: number
  /** Automatically attach scanned resources when their normalized code has one clear owner. */
  autoMergeSameCodeResources: boolean
  /** Optional HTTP/HTTPS proxy for scraping, e.g. http://127.0.0.1:7890 */
  proxyUrl: string
  /** When false, scrape requests use a direct connection even if proxyUrl is set. */
  proxyUrlEnabled: boolean
  /** Optional HTTP/HTTPS proxy for LLM API requests. */
  llmProxyUrl: string
  /** When false, LLM requests use a direct connection even if llmProxyUrl is set. */
  llmProxyUrlEnabled: boolean
  networkProxy?: NetworkProxySettings
  /** Default video metadata scraper plugin name. */
  defaultScraper: string
  /** Default actress profile scraper plugin name. */
  defaultActressScraper: string
  /** Min/max delay (ms) between batch scrape tasks to avoid anti-crawling. */
  batchDelayMinMs: number
  batchDelayMaxMs: number
  /** Apply display-only anti-peep protection to selected UI surfaces and interactions. */
  privacyModeEnabled: boolean
  /** UI surfaces and interactions protected while anti-peep mode is enabled. */
  privacyModeScopes: PrivacyModeScope[]
  /** Default face size used by local smart avatar composition. */
  avatarFaceRatio: number
  /** @deprecated Retained to migrate settings written before the continuous face-ratio control. */
  avatarFaceScalePreset: AvatarFaceScalePreset
  /** Default anchor used by local smart avatar composition. */
  avatarCenteringMode: AvatarCenteringMode
  /** Keep detected hair crown and chin inside the avatar crop. */
  avatarPreserveFullHead: boolean
  /** Display-only: use first local sample as video detail background when no poster is set. */
  videoDetailUseFirstSampleBackground: boolean
  /** Display-only: use first local gallery photo as actress detail background when no poster is set. */
  actressDetailUseFirstGalleryBackground: boolean
  /** Media-library video cards use portrait posters or landscape covers. */
  coverDisplayMode: CoverDisplayMode
  /** Preset card/cover width across library, search, actress, and related-video grids. */
  coverSizePreset: CoverSizePreset
  /** Browse grids continuously by scrolling or by explicit pagination. */
  listLoadMode: ListLoadMode
  /** Number of items displayed per page when listLoadMode is 'paged'. */
  listPageSize: ListPageSize
  /** Encrypt cover/avatar files on disk as .enc blobs. */
  assetEncryption: boolean
  /** Custom folder for cover/avatar storage; empty uses default userData/media_assets. */
  mediaAssetsPath: string
  /** Per scraper random interval ranges used by batch scraping. */
  scraperPluginDelays: ScraperPluginDelaySettings
  /** Per plugin: open the site homepage and wait for login before scraping. */
  scraperPluginPreLogin: ScraperPluginPreLoginSettings
  /** Non-secret configuration for trusted scraper services. */
  scraperServiceConfigs: ScraperServiceConfigs
  /** Field-level virtual scraper definitions. */
  compositeScrapers: {
    video: CompositeScraperDefinition[]
    actress: CompositeScraperDefinition[]
  }
  /** Default LLM provider id for agent and verification flows. */
  defaultLlmProviderId: string
  /** Default model id under {@link defaultLlmProviderId}. */
  defaultLlmModelId: string
  /** Non-secret per-provider protocol and optional base URL overrides. */
  llmProviderConfigs: Record<string, import('./llmProviders').LlmProviderUserConfig>
  /** User-defined LLM providers. */
  customLlmProviders: import('./llmProviders').CustomLlmProviderDefinition[]
  /** User-added models keyed by provider id. */
  llmCustomModels: import('./llmProviders').LlmCustomModelDefinition[]
  /** Max Pi model turns per plugin-development operation; 0 means unlimited. */
  pluginDevAgentMaxTurns: number
  /** Max estimated input context tokens for plugin development agent. */
  pluginDevAgentMaxContextTokens: number
  /** Remembered foreground NFO export selections; collision policy is intentionally one-shot. */
  nfoExportPreferences: NfoExportPreferences
}

export interface SettingsRecoveryNotice {
  backupFileName: string
  message: string
}

export interface LlmSecretStorageState {
  protection: 'secure' | 'degraded' | 'unavailable'
  backend: string
  migrationError?: string
}

type LegacyLlmSettingsKey =
  | 'defaultLlmProviderId'
  | 'defaultLlmModelId'
  | 'llmProviderConfigs'
  | 'customLlmProviders'
  | 'llmCustomModels'
  | 'pluginDevAgentMaxTurns'
  | 'pluginDevAgentMaxContextTokens'

export type LegacyMediaLibrarySettingsKey =
  | 'libraryPaths'
  | 'pendingLibraryPathCleanups'
  | 'autoDeleteResourceLessVideos'
  | 'autoScanEnabled'
  | 'autoScanIntervalMinutes'
  | 'lastLibraryScanSummary'
  | 'unrecognizedFiles'
  | 'unrecognizedFilesScanFinishedAt'
  | 'minScanImportDurationMinutes'
  | 'autoMergeSameCodeResources'

export type SettingsSnapshot = Omit<AppSettings, LegacyLlmSettingsKey> & {
  mediaAssetsResolvedPath: string
  recoveryNotice: SettingsRecoveryNotice | null
  llmSecretStorage: LlmSecretStorageState
}

export type RendererSettingsPatch = Partial<
  Omit<
    AppSettings,
    | 'assetEncryption'
    | 'lastLibraryScanSummary'
    | 'unrecognizedFiles'
    | 'unrecognizedFilesScanFinishedAt'
    | 'llmProviderConfigs'
    | 'defaultLlmProviderId'
    | 'defaultLlmModelId'
    | 'customLlmProviders'
    | 'llmCustomModels'
    | 'pluginDevAgentMaxTurns'
    | 'pluginDevAgentMaxContextTokens'
    | 'mediaAssetsPath'
    | 'pendingLibraryPathCleanups'
    | 'scraperServiceConfigs'
    | 'nfoExportPreferences'
    | LegacyMediaLibrarySettingsKey
  >
>

export function normalizeMinScanImportDurationMinutes(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : NaN
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_SETTINGS.minScanImportDurationMinutes
  return Math.min(600, Math.round(parsed))
}

export function normalizePluginDevAgentMaxTurns(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : 0
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.min(500, Math.round(parsed))
}

export function normalizePluginDevAgentMaxContextTokens(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : DEFAULT_MODEL_CONTEXT_TOKENS
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MODEL_CONTEXT_TOKENS
  return Math.min(512000, Math.max(8000, Math.round(parsed)))
}

export const DEFAULT_SETTINGS: AppSettings = {
  closeToTray: false,
  libraryPaths: [],
  pendingLibraryPathCleanups: [],
  autoDeleteResourceLessVideos: false,
  autoScanEnabled: false,
  autoScanIntervalMinutes: 60,
  lastLibraryScanSummary: null,
  unrecognizedFiles: [],
  unrecognizedFilesScanFinishedAt: null,
  minScanImportDurationMinutes: 30,
  autoMergeSameCodeResources: true,
  proxyUrl: '',
  proxyUrlEnabled: false,
  llmProxyUrl: '',
  llmProxyUrlEnabled: false,
  defaultScraper: 'JavDB',
  defaultActressScraper: 'Xslist',
  batchDelayMinMs: 3000,
  batchDelayMaxMs: 5000,
  ...normalizeAppearance({}),
  privacyModeEnabled: false,
  privacyModeScopes: [...PRIVACY_MODE_SCOPES],
  avatarFaceRatio: DEFAULT_AVATAR_FACE_RATIO,
  avatarFaceScalePreset: DEFAULT_AVATAR_FACE_SCALE_PRESET,
  avatarCenteringMode: DEFAULT_AVATAR_CENTERING_MODE,
  avatarPreserveFullHead: false,
  videoDetailUseFirstSampleBackground: false,
  actressDetailUseFirstGalleryBackground: true,
  ...DEFAULT_VIDEO_BADGES,
  coverDisplayMode: 'portrait',
  coverSizePreset: 'md',
  listLoadMode: 'scroll',
  listPageSize: 100,
  assetEncryption: false,
  mediaAssetsPath: '',
  scraperPluginDelays: {
    video: {},
    actress: {}
  },
  scraperPluginPreLogin: {
    video: {},
    actress: {}
  },
  scraperServiceConfigs: {
    metatube: { ...DEFAULT_SCRAPER_SERVICE_CONFIGS.metatube }
  },
  compositeScrapers: {
    video: [],
    actress: []
  },
  defaultLlmProviderId: '',
  defaultLlmModelId: '',
  llmProviderConfigs: {},
  customLlmProviders: [],
  llmCustomModels: [],
  pluginDevAgentMaxTurns: 0,
  pluginDevAgentMaxContextTokens: DEFAULT_MODEL_CONTEXT_TOKENS,
  nfoExportPreferences: { ...DEFAULT_NFO_EXPORT_PREFERENCES }
}

export function resolveScrapeProxyUrl(
  settings: Pick<AppSettings, 'networkProxy' | 'proxyUrl' | 'proxyUrlEnabled'>
): string {
  const route = networkProxyRoute(networkProxySettings(settings), 'scrape')
  if (route.mode === 'manual') return route.url
  return route.mode === 'direct' ? 'direct://' : ''
}
