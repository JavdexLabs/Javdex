import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Brain,
  Bot,
  ChevronRight,
  Clapperboard,
  FolderOpen,
  Globe,
  HardDrive,
  Palette,
  Play,
  SlidersHorizontal,
  SquareTerminal,
  UserRound,
  Video,
  Wifi
} from 'lucide-react'
import type { WebAccessStatus } from '@shared/webTypes'
import type { SettingsSnapshot } from '@shared/settingsTypes'
import type { DesktopPalette } from '@shared/desktop/appearance'
import type { ModelManagementSnapshot } from '@shared/modelManagementTypes'
import { NETWORK_PROXY_ROUTE_LABELS, networkProxySettings } from '@shared/networkProxy'
import type { BatchProgress } from '@shared/batchScrapeTypes'
import { api } from '../../api'
import { useDesktopSession } from '../../desktop/DesktopSessionContext'
import { UI_ICON_SM } from '../iconDefaults'
import { useToast } from '../Toast'
import { useLibraryOverviewStats } from '../../hooks/useLibraryOverviewStats'
import { WEB_ACCESS_LABEL, type SettingsGroup, type SettingsTab } from '../../settings/settingsRoutes'
import {
  batchStatusLabel,
  formatCompactPath,
  webAccessOverviewStatus
} from '../../settings/settingsDisplay'
import IconButton from '../IconButton'
import BatchTaskControls, { type BatchControlHandler } from './BatchTaskControls'
import batchControlStyles from './BatchTaskControls.module.css'
import { ThemeSwatch } from './ThemePreview'
import styles from './SettingsOverviewPanel.module.css'
import Button from '../Button'
import EmptyState from '../EmptyState'
import NoticeBanner, { NoticeBannerActions, NoticeBannerCopy } from '../NoticeBanner'
import SettingsPanel, { SettingsPanelTitle } from './SettingsPanel'

export type SettingsOverviewNotice = {
  tone: 'warning' | 'info'
  title: string
  body: string
  secondaryAction?: () => void
  secondaryActionLabel?: string
  action?: () => void
  actionLabel?: string
  actionPrimary?: boolean
}

export type SettingsOverviewAgentToolId = 'plugin-dev'

type SettingsOverviewAgentTool = {
  id: SettingsOverviewAgentToolId
  title: string
  description: string
  icon: typeof Bot
}

function scrapeActionBlockReason(input: {
  anyBatchActive: boolean
  statsLoading: boolean
  defaultScraper?: string | null
  unscraped?: number
  requireUnscraped?: boolean
  requireDefaultScraper?: boolean
  scopeLabel: string
}): string | null {
  if (input.statsLoading) return '统计加载中，请稍后再试'
  if (input.anyBatchActive) return '已有批量任务在运行，请先完成或终止后再启动'
  if (input.requireDefaultScraper && !input.defaultScraper) {
    return `请先设置默认${input.scopeLabel}刮削插件`
  }
  if (input.requireUnscraped && (input.unscraped ?? 0) <= 0) {
    return `当前没有未刮削的${input.scopeLabel}`
  }
  return null
}

const SETTINGS_OVERVIEW_AGENT_TOOLS: SettingsOverviewAgentTool[] = [
  {
    id: 'plugin-dev',
    title: '刮削插件开发助手',
    description: '用 Agent 编写、调试与验证影片 / 演员刮削插件',
    icon: Bot
  }
]

interface SettingsOverviewPanelProps {
  settings: SettingsSnapshot
  theme: DesktopPalette
  themeLabel: string
  notices: SettingsOverviewNotice[]
  videoPluginCount: number
  actressPluginCount: number
  videoBatch: BatchProgress | null
  actressBatch: BatchProgress | null
  anyBatchActive: boolean
  videoBatchPct: number
  actressPct: number
  actressConflictGroupCount: number
  mediaLibraryCount: number
  mediaLibraryRootCount: number
  mediaLibrariesStatus: 'pending' | 'error' | 'success' | 'unavailable'
  statsRefreshKey?: number
  onNavigate: (group: SettingsGroup, tab?: SettingsTab, hash?: string) => void
  onOpenMediaLibrarySettings: () => void
  onOpenAgentTool: (toolId: SettingsOverviewAgentToolId) => void
  onStartVideoBatchDefault: () => void
  onStartActressBatchDefault: () => void
  onOpenVideoBatchAdvanced: () => void
  onOpenActressBatchAdvanced: () => void
  onOpenVideoBatchDetails: () => void
  onOpenActressBatchDetails: () => void
  onOpenActressConflicts: () => void
  onPauseVideoBatch: BatchControlHandler
  onPauseActressBatch: BatchControlHandler
  onResumeBatch: BatchControlHandler
  onDiscardVideoBatch: BatchControlHandler
  onDiscardActressBatch: BatchControlHandler
  actressBatchRecoverable?: boolean
  actressBatchUnrecoverableReason?: string | null
}

function formatCount(value: number): string {
  return value.toLocaleString('zh-CN')
}

function scrapePercent(part: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((part / total) * 100)
}

export function SettingsStatusCard({
  icon: Icon,
  label,
  value,
  detail,
  attention = false,
  swatch,
  hint,
  onClick
}: {
  icon: typeof FolderOpen
  label: string
  value: string
  detail?: string
  attention?: boolean
  swatch?: ReactNode
  hint?: string
  onClick: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      className={styles.statusCard}
      data-attention={attention || undefined}
      title={hint || [value, detail].filter(Boolean).join(' · ')}
      onClick={onClick}
    >
      <span className={styles.statusCardLabel} data-settings-status-label>
        <Icon {...UI_ICON_SM} aria-hidden />
        {label}
        {attention && <ChevronRight {...UI_ICON_SM} className={styles.statusAction} aria-hidden />}
      </span>
      <strong className={styles.statusCardValue}>{swatch}{value}</strong>
      {detail && <span className={styles.statusCardDetail}>{detail}</span>}
    </button>
  )
}

export function ScrapeCoverageBlock({
  scraped,
  unscraped,
  failed = 0,
  total,
  showUnscraped = false,
  title = '刮削覆盖'
}: {
  scraped: number
  unscraped: number
  failed?: number
  total: number
  showUnscraped?: boolean
  title?: string
}): JSX.Element | null {
  if (total <= 0) return null

  const scrapedPct = scrapePercent(scraped, total)
  const unscrapedPct = scrapePercent(unscraped, total)
  const failedPct = scrapePercent(failed, total)
  const unavailable = Math.max(0, total - scraped - unscraped - failed)
  const summary = [
    `${formatCount(scraped)}/${formatCount(total)} · ${scrapedPct}%`,
    showUnscraped && `未刮削 ${formatCount(unscraped)}`,
    failed > 0 && `失败 ${formatCount(failed)}`,
    unavailable > 0 && `暂不可刮削 ${formatCount(unavailable)}`
  ].filter(Boolean).join(' · ')
  const description = [
    `已刮削 ${scrapedPct}%`,
    `未刮削 ${unscrapedPct}%`,
    failed > 0 && `失败 ${failedPct}%`,
    unavailable > 0 && `暂不可刮削 ${scrapePercent(unavailable, total)}%`
  ].filter(Boolean).join('，')

  return (
    <div className={styles.scrapeCoverage}>
      <div className={styles.scrapeHead}>
        <span>{title}</span>
        <span
          className={styles.scrapeSummary}
          title={unavailable > 0 ? '待确认或缺少番号的影片暂不参与批量刮削' : undefined}
        >
          {summary}
        </span>
      </div>
      <div className={styles.scrapeBar} role="img" aria-label={description}>
        {scraped > 0 && (
          <span
            className={`${styles.scrapeSegment} ${styles.scrapeSegmentScraped}`}
            style={{ flexGrow: scraped }}
          />
        )}
        {unscraped > 0 && (
          <span
            className={`${styles.scrapeSegment} ${styles.scrapeSegmentPending}`}
            style={{ flexGrow: unscraped }}
          />
        )}
        {failed > 0 && (
          <span
            className={`${styles.scrapeSegment} ${styles.scrapeSegmentFailed}`}
            style={{ flexGrow: failed }}
          />
        )}
        {unavailable > 0 && (
          <span className={styles.scrapeSegment} style={{ flexGrow: unavailable }} />
        )}
      </div>
    </div>
  )
}

export function BatchOverviewStatus({
  batch,
  percent,
  scopeLabel,
  idleDetail = '上方可启动未刮削项或高级刮削',
  canResume = true,
  resumeDisabledReason = null,
  showPending = false,
  pendingGroupCount = 0,
  onOpenPending,
  onOpen,
  onPause,
  onResume,
  onDiscard
}: {
  batch: BatchProgress | null
  percent: number
  scopeLabel: string
  idleDetail?: string
  canResume?: boolean
  resumeDisabledReason?: string | null
  showPending?: boolean
  pendingGroupCount?: number
  onOpenPending?: () => void
  onOpen: () => void
  onPause: BatchControlHandler
  onResume: BatchControlHandler
  onDiscard: BatchControlHandler
}): JSX.Element {
  const activeBatch = Boolean(batch && batch.status !== 'idle')
  const batchRunning = batch?.status === 'running'
  const batchPaused = batch?.status === 'paused'
  const batchControllable = batchRunning || batchPaused
  const status = activeBatch
    ? !canResume && batchPaused
      ? '不可恢复'
      : batchStatusLabel(batch?.status)
    : '空闲'
  const safePercent = activeBatch ? Math.max(0, Math.min(percent, 100)) : 0
  const batchCount = activeBatch ? `${batch?.current ?? 0}/${batch?.total ?? 0}` : ''
  const batchDetail = activeBatch
    ? !canResume && batchPaused
      ? resumeDisabledReason || '状态范围无法识别，请终止后重新启动'
      : batch?.currentCode
        ? `当前：${batch.currentCode}`
        : `成功 ${batch?.success ?? 0}${
            showPending ? ` · 待确认 ${pendingGroupCount}` : ''
          } · 失败 ${batch?.failed ?? 0}`
    : idleDetail
  const openLabel = `查看${scopeLabel}批量任务详情`

  return (
    <div className={`${styles.batchInline}${activeBatch ? '' : ` ${styles.batchInlineIdle}`}`}>
      <div className={`${styles.batchHead}${activeBatch ? '' : ` ${styles.batchHeadIdle}`}`}>
        <span className={styles.batchTitle}>
          <span className={styles.batchTitleLabel}>批量任务</span>
          <strong
            className={`${styles.batchTitleStatus}${activeBatch ? '' : ` ${styles.batchTitleStatusIdle}`}`}
          >
            {status}
          </strong>
        </span>
        {batchControllable ? (
          <BatchTaskControls
            scopeLabel={scopeLabel}
            running={batchRunning}
            paused={batchPaused}
            status={batch?.status ?? 'idle'}
            canResume={canResume}
            resumeDisabledReason={resumeDisabledReason}
            variant="icon"
            showDisabled={false}
            onPause={onPause}
            onResume={onResume}
            onDiscard={onDiscard}
          />
        ) : null}
        {activeBatch ? (
          <IconButton
            className={`${batchControlStyles.iconButton} ${batchControlStyles.detailIconButton}`}
            icon={<SquareTerminal {...UI_ICON_SM} />}
            label={openLabel}
            onClick={onOpen}
          />
        ) : null}
      </div>
      <div
        className={`${styles.batchProgress} ${activeBatch ? styles.batchProgressActive : styles.batchProgressIdle}`}
        role="img"
        aria-label={activeBatch ? `批量任务${status}，进度 ${safePercent}%` : '批量任务空闲'}
      >
        <span
          className={`${styles.batchProgressFill}${activeBatch ? '' : ` ${styles.batchProgressFillIdle}`}`}
          style={{ width: `${safePercent}%` }}
        />
      </div>
      <div className={styles.batchMeta}>
        <small
          className={`${styles.batchMetaDetail}${activeBatch ? '' : ` ${styles.batchMetaDetailIdle}`}`}
        >
          {batchDetail}
        </small>
        {activeBatch || (showPending && pendingGroupCount > 0 && onOpenPending) ? (
          <span className={styles.batchMetaActions}>
            {showPending && pendingGroupCount > 0 && onOpenPending ? (
              <Button type="button" variant="ghost" size="sm" onClick={onOpenPending}>
                查看待确认
              </Button>
            ) : null}
            {activeBatch ? (
              <span className={styles.batchCount}>{batchCount}</span>
            ) : null}
          </span>
        ) : null}
      </div>
    </div>
  )
}

export default function SettingsOverviewPanel({
  settings,
  theme,
  themeLabel,
  notices,
  videoPluginCount,
  actressPluginCount,
  videoBatch,
  actressBatch,
  anyBatchActive,
  videoBatchPct,
  actressPct,
  actressConflictGroupCount,
  mediaLibraryCount,
  mediaLibraryRootCount,
  mediaLibrariesStatus,
  statsRefreshKey = 0,
  onNavigate,
  onOpenMediaLibrarySettings,
  onOpenAgentTool,
  onStartVideoBatchDefault,
  onStartActressBatchDefault,
  onOpenVideoBatchAdvanced,
  onOpenActressBatchAdvanced,
  onOpenVideoBatchDetails,
  onOpenActressBatchDetails,
  onOpenActressConflicts,
  onPauseVideoBatch,
  onPauseActressBatch,
  onResumeBatch,
  onDiscardVideoBatch,
  onDiscardActressBatch,
  actressBatchRecoverable = true,
  actressBatchUnrecoverableReason = null
}: SettingsOverviewPanelProps): JSX.Element {
  const toast = useToast()
  const { stats, isLoading: statsLoading } = useLibraryOverviewStats(statsRefreshKey)
  const { catalogReadsEnabled } = useDesktopSession()
  const [modelManagement, setModelManagement] = useState<ModelManagementSnapshot | null>(null)
  const [modelManagementError, setModelManagementError] = useState<string | null>(null)
  const [webAccess, setWebAccess] = useState<WebAccessStatus | null>(null)
  const [webAccessError, setWebAccessError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void api.settings.getModelManagement()
      .then((snapshot) => {
        if (cancelled) return
        setModelManagement(snapshot)
        setModelManagementError(null)
      })
      .catch((error: unknown) => {
        if (!cancelled) setModelManagementError((error as Error).message)
      })
    void api.webAccess
      .status()
      .then((status) => {
        if (cancelled) return
        setWebAccess(status)
        setWebAccessError(null)
      })
      .catch((error: unknown) => {
        if (!cancelled) setWebAccessError((error as Error).message)
      })
    return () => { cancelled = true }
  }, [])

  const defaultModel = modelManagement?.assignments.find(
    (assignment) => assignment.workloadId === 'app-default'
  )?.resolution

  const videoTotal = stats?.videos.total ?? 0
  const personalTotal = stats?.videos.personal ?? 0
  const studioTotal = videoTotal - personalTotal
  const personalOnly = personalTotal > 0 && studioTotal === 0
  const videoEligible = stats?.videos.eligible ?? studioTotal
  const libraryStatus = {
    pending: { value: '读取中…', detail: '正在读取独立媒体库配置' },
    unavailable: { value: '暂不可用', detail: '查看资料库连接' },
    error: { value: '读取失败', detail: '无法读取独立媒体库状态' },
    success: {
      value: `${mediaLibraryCount} 个媒体库`,
      detail: mediaLibraryRootCount > 0
        ? `${mediaLibraryRootCount} 个来源目录${stats ? ` · ${formatCount(videoTotal)} 部影片` : ''}`
        : '添加来源目录'
    }
  }[mediaLibrariesStatus]
  const actressFemaleTotal = stats?.actresses.female ?? 0
  const videoScraped = stats?.videos.scraped ?? 0
  const actressScraped = stats?.actresses.scraped ?? 0
  const videoUnscraped = stats?.videos.unscraped ?? 0
  const actressUnscraped = stats?.actresses.unscraped ?? 0
  const mediaAssetsPath = settings.mediaAssetsResolvedPath ?? settings.mediaAssetsPath
  const usingDefaultMediaPath = !settings.mediaAssetsPath.trim()
  const mediaAssetsPathLabel = useMemo(() => {
    if (usingDefaultMediaPath) {
      return '默认路径'
    }
    if (!mediaAssetsPath) {
      return '自定义路径'
    }
    return formatCompactPath(mediaAssetsPath)
  }, [mediaAssetsPath, usingDefaultMediaPath])

  const proxy = networkProxySettings(settings)
  const proxyOverrides = Object.keys(proxy.overrides).length
  const lanAccess = webAccessOverviewStatus({ status: webAccess, error: webAccessError })

  const videoScraper = videoPluginCount ? settings.defaultScraper : null
  const actressScraper = actressPluginCount ? settings.defaultActressScraper : null
  const videoDefaultBlockReason = scrapeActionBlockReason({
    anyBatchActive,
    statsLoading,
    defaultScraper: videoScraper,
    unscraped: videoUnscraped,
    requireUnscraped: true,
    requireDefaultScraper: true,
    scopeLabel: '影片'
  })
  const videoAdvancedBlockReason = scrapeActionBlockReason({
    anyBatchActive,
    statsLoading,
    scopeLabel: '影片'
  }) ?? (videoEligible === 0 ? '当前没有可批量刮削的影片' : null)
  const actressDefaultBlockReason = scrapeActionBlockReason({
    anyBatchActive,
    statsLoading,
    defaultScraper: actressScraper,
    unscraped: actressUnscraped,
    requireUnscraped: true,
    requireDefaultScraper: true,
    scopeLabel: '演员'
  })
  const actressAdvancedBlockReason = scrapeActionBlockReason({
    anyBatchActive,
    statsLoading,
    scopeLabel: '演员'
  })

  const runOrExplain = (blockReason: string | null, action: () => void): void => {
    if (blockReason) {
      toast.show(blockReason, 'info')
      return
    }
    action()
  }

  return (
    <div className={styles.root}>
      {notices.length > 0 && (
        <div className={styles.noticeList} role="status">
          {notices.map((notice) => (
            <NoticeBanner key={notice.title} tone={notice.tone}>
              <NoticeBannerCopy title={notice.title} body={notice.body} settingsTypography />
              {(notice.secondaryAction && notice.secondaryActionLabel) ||
              (notice.action && notice.actionLabel) ? (
                <NoticeBannerActions>
                  {notice.secondaryAction && notice.secondaryActionLabel ? (
                    <Button
                      type="button"
                      variant="ghost"

                      size="sm"
                      onClick={notice.secondaryAction}
                    >
                      {notice.secondaryActionLabel}
                    </Button>
                  ) : null}
                  {notice.action && notice.actionLabel ? (
                    <Button
                      type="button"

                      size="sm"
                      variant={notice.actionPrimary ? 'primary' : 'default'}
                      onClick={notice.action}
                    >
                      {notice.actionLabel}
                    </Button>
                  ) : null}
                </NoticeBannerActions>
              ) : null}
            </NoticeBanner>
          ))}
        </div>
      )}

      <SettingsPanel aria-label="状态">
        <SettingsPanelTitle standalone>状态</SettingsPanelTitle>
        <div className={styles.statusGrid} data-settings-status-grid>
          <SettingsStatusCard
            icon={FolderOpen}
            label="媒体库"
            {...libraryStatus}
            attention={mediaLibrariesStatus === 'error' || mediaLibrariesStatus === 'unavailable' ||
              (mediaLibrariesStatus === 'success' && mediaLibraryRootCount === 0)}
            onClick={onOpenMediaLibrarySettings}
          />
          <SettingsStatusCard
            icon={Wifi}
            label={WEB_ACCESS_LABEL}
            value={lanAccess.value}
            detail={lanAccess.detail}
            hint={lanAccess.hint}
            attention={lanAccess.attention}
            onClick={() => onNavigate('network', 'web')}
          />
          <SettingsStatusCard
            icon={Clapperboard}
            label="影片刮削"
            value={videoPluginCount ? videoScraper || '未设置' : '暂无插件'}
            detail={videoPluginCount ? `${videoPluginCount} 个插件` : '导入影片插件'}
            attention={!videoScraper}
            onClick={() => onNavigate('plugins', 'video')}
          />
          <SettingsStatusCard
            icon={UserRound}
            label="演员刮削"
            value={actressPluginCount ? actressScraper || '未设置' : '暂无插件'}
            detail={actressPluginCount ? `${actressPluginCount} 个插件` : '导入演员插件'}
            attention={!actressScraper}
            onClick={() => onNavigate('plugins', 'actress')}
          />
          <SettingsStatusCard
            icon={Globe}
            label="网络代理"
            value={NETWORK_PROXY_ROUTE_LABELS[proxy.default.mode]}
            detail={proxyOverrides ? `${proxyOverrides} 项单独设置` : undefined}
            onClick={() => onNavigate('network', 'proxy')}
          />
          <SettingsStatusCard
            icon={Brain}
            label="默认 LLM"
            value={defaultModel?.ready ? '可用' : defaultModel?.modelName ? '未就绪' : '未配置'}
            detail={defaultModel?.ready
              ? [defaultModel.providerName, defaultModel.modelName].filter(Boolean).join(' · ')
              : modelManagementError ?? (defaultModel?.modelName
                ? [defaultModel.modelName, defaultModel.reason].filter(Boolean).join(' · ')
                : '选择默认模型')}
            attention={defaultModel?.ready !== true}
            onClick={() => onNavigate('models', 'usage')}
          />
          <SettingsStatusCard
            icon={Palette}
            label="外观"
            value={themeLabel}
            swatch={<ThemeSwatch theme={theme} className={styles.statusCardThemeSwatch} />}
            onClick={() => onNavigate('appearance', 'theme')}
          />
          <SettingsStatusCard
            icon={HardDrive}
            label="存储"
            value={settings.assetEncryption ? '加密' : '明文'}
            detail={mediaAssetsPathLabel}
            hint={mediaAssetsPath || undefined}
            onClick={() => onNavigate('storage', 'assets')}
          />
        </div>
      </SettingsPanel>

      {catalogReadsEnabled && <div className={styles.mediaGrid} data-settings-media-grid>
        <SettingsPanel className={styles.mediaCard} aria-label="影片刮削概览">
          <div className={styles.mediaHead}>
            <h3 className={styles.mediaTitle}>影片刮削概览</h3>
            {personalTotal > 0 && (
              <span className={styles.mediaEmpty}>
                共 {formatCount(videoTotal)} 部
                {!personalOnly && ` · 个人拍摄 ${formatCount(personalTotal)} 部`}
              </span>
            )}
          </div>

          <ScrapeCoverageBlock
            scraped={videoScraped}
            unscraped={videoUnscraped}
            failed={stats?.videos.failed ?? 0}
            total={studioTotal}
            title={personalTotal > 0 ? '刮削覆盖 · 厂商制作' : '刮削覆盖'}
            showUnscraped
          />

          {videoTotal === 0 && !statsLoading ? (
            <p className={styles.mediaEmpty}>添加路径并扫描后开始积累影片</p>
          ) : null}

          {personalOnly ? (
            <EmptyState
              variant="fill"
              icon={<Video aria-hidden />}
              description="个人拍摄影片无需刮削"
            />
          ) : (
            <div className={styles.mediaAction}>
              <div className={styles.actionRow}>
                <Button
                  type="button"
                  variant={videoScraper ? 'primary' : 'default'}
                  className={styles.actionButton}
                  size="sm"
                  disabled={videoUnscraped === 0}
                  aria-disabled={videoDefaultBlockReason ? true : undefined}
                  title={videoDefaultBlockReason ?? undefined}
                  onClick={() => runOrExplain(videoDefaultBlockReason, onStartVideoBatchDefault)}
                >
                  <Play {...UI_ICON_SM} aria-hidden />
                  刮削未刮削项
                </Button>
                <Button
                  type="button"
                  className={styles.actionButton}
                  size="sm"
                  disabled={videoEligible === 0}
                  aria-disabled={videoAdvancedBlockReason ? true : undefined}
                  title={videoAdvancedBlockReason ?? undefined}
                  onClick={() => runOrExplain(videoAdvancedBlockReason, onOpenVideoBatchAdvanced)}
                >
                  <SlidersHorizontal {...UI_ICON_SM} aria-hidden />
                  高级刮削
                </Button>
              </div>
              <small className={styles.mediaActionHint}>
                {studioTotal > 0 && videoEligible === 0
                  ? '待确认或缺少番号的影片暂不参与批量刮削'
                  : `全局目录 · ${videoScraper || '未设置插件'} · 空字段补齐 · 全字段`}
              </small>
            </div>
          )}

          {(videoEligible > 0 || (videoBatch && videoBatch.status !== 'idle')) && (
            <BatchOverviewStatus
              batch={videoBatch}
              percent={videoBatchPct}
              scopeLabel="影片"
              idleDetail={videoUnscraped === 0 ? '如需更新已有影片资料，可使用高级刮削' : undefined}
              onOpen={onOpenVideoBatchDetails}
              onPause={onPauseVideoBatch}
              onResume={onResumeBatch}
              onDiscard={onDiscardVideoBatch}
            />
          )}
        </SettingsPanel>

        <SettingsPanel className={styles.mediaCard} aria-label="演员刮削概览">
          <div className={styles.mediaHead}>
            <h3 className={styles.mediaTitle}>演员刮削概览</h3>
          </div>

          <ScrapeCoverageBlock
            scraped={actressScraped}
            unscraped={stats?.actresses.unscraped ?? 0}
            failed={stats?.actresses.failed ?? 0}
            total={actressFemaleTotal}
            title="刮削覆盖 · 女优"
          />

          {actressFemaleTotal === 0 && !statsLoading ? (
            <p className={styles.mediaEmpty}>导入影片后会自动建立演员条目</p>
          ) : null}

          <div className={styles.mediaAction}>
            <div className={styles.actionRow}>
              <Button
                type="button"
                variant={actressScraper ? 'primary' : 'default'}
                className={styles.actionButton}
                size="sm"
                aria-disabled={actressDefaultBlockReason ? true : undefined}
                title={actressDefaultBlockReason ?? undefined}
                onClick={() => runOrExplain(actressDefaultBlockReason, onStartActressBatchDefault)}
              >
                <Play {...UI_ICON_SM} aria-hidden />
                刮削未刮削项
              </Button>
              <Button
                type="button"
                className={styles.actionButton}
                size="sm"
                aria-disabled={actressAdvancedBlockReason ? true : undefined}
                title={actressAdvancedBlockReason ?? undefined}
                onClick={() => runOrExplain(actressAdvancedBlockReason, onOpenActressBatchAdvanced)}
              >
                <SlidersHorizontal {...UI_ICON_SM} aria-hidden />
                高级刮削
              </Button>
            </div>
            <small className={styles.mediaActionHint}>
              {actressScraper || '未设置插件'} · 女优未刮削项 · 空字段补齐 · 全字段
            </small>
          </div>

          <BatchOverviewStatus
            batch={actressBatch}
            percent={actressPct}
            scopeLabel="演员"
            canResume={actressBatchRecoverable}
            resumeDisabledReason={actressBatchUnrecoverableReason}
            showPending
            pendingGroupCount={actressConflictGroupCount}
            onOpenPending={onOpenActressConflicts}
            onOpen={onOpenActressBatchDetails}
            onPause={onPauseActressBatch}
            onResume={onResumeBatch}
            onDiscard={onDiscardActressBatch}
          />
        </SettingsPanel>
      </div>}

      <SettingsPanel aria-label="Agent 工具">
        <SettingsPanelTitle standalone>Agent 工具</SettingsPanelTitle>
        <div className={styles.agentToolsGrid}>
          {SETTINGS_OVERVIEW_AGENT_TOOLS.map((tool) => {
            const Icon = tool.icon
            return (
              <button
                key={tool.id}
                type="button"
                className={styles.agentToolCard}
                onClick={() => onOpenAgentTool(tool.id)}
              >
                <span className={styles.agentToolIcon} aria-hidden>
                  <Icon {...UI_ICON_SM} />
                </span>
                <span className={styles.agentToolCopy}>
                  <strong>{tool.title}</strong>
                  <small>{tool.description}</small>
                </span>
              </button>
            )
          })}
        </div>
      </SettingsPanel>
    </div>
  )
}
