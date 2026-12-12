import TextInput from '../components/TextInput'
import type { Dispatch, SetStateAction, ChangeEvent } from 'react'
import type { NavigateFunction } from 'react-router-dom'
import {
  Archive,
  Clock,
  FolderOpen,
  FolderPlus,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Square,
  Trash2
} from 'lucide-react'
import { AUTO_SCAN_INTERVAL_MINUTES } from '@shared/settingsTypes'
import type {
  LibraryScanMetricKey,
  LibraryScanSummary
} from '@shared/libraryTypes'
import {
  MEDIA_LIBRARY_COLORS,
  mediaLibraryDefaultSorts,
  MEDIA_LIBRARY_ICONS,
  type MediaLibraryConfigValues,
  type MediaLibraryDetail,
  type MediaLibraryRoot
} from '@shared/mediaLibraryTypes'
import Button from '../components/Button'
import { AppFormChoiceGroup, AppFormField, AppFormSection } from '../components/FormPrimitives'
import { UI_ICON_SM } from '../components/iconDefaults'
import { NavIcon } from '../components/NavIcons'
import SelectControl from '../components/SelectControl'
import MediaLibraryProductionField from '../components/MediaLibraryProductionField'
import SettingsSwitchRow from '../components/SettingsSwitchRow'
import SettingsToggleList from '../components/SettingsToggleList'
import LibraryScanAuditPanel from '../components/settings/LibraryScanAuditPanel'
import MediaLibraryScanRunButton from '../components/settings/MediaLibraryScanRunButton'
import {
  SettingsEmptyPanel,
  SettingsDisclosure,
  SettingsNumberStepper,
  SettingsSectionBlock,
  SettingsStatusPill
} from '../components/settings/SettingsPrimitives'
import type { useMediaLibraryScanController } from '../hooks/useMediaLibraryScanController'
import {
  mediaLibraryLifecycleCapabilities,
  type MediaLibraryConfigKey,
  type MediaLibraryIdentityDraft
} from '../mediaLibrarySettingsState'
import { mediaLibraryVideoDetailPath } from '../listView/mediaLibraryRoutes'
import {
  pendingCenterPath,
  type PendingItemKey
} from '../listView/pendingRoutes'
import styles from './MediaLibrarySettingsPage.module.css'
import { api } from '../api'
import { useDesktopSession } from '../desktop/DesktopSessionContext'

const SCAN_TRIGGER_LABEL: Record<LibraryScanSummary['trigger'], string> = {
  manual: '手动',
  startup: '启动后',
  interval: '定时',
  resume: '唤醒后'
}

const SCAN_STATUS_LABEL: Record<LibraryScanSummary['status'], string> = {
  success: '成功',
  completed_with_errors: '完成但有失败项',
  cancelled: '已取消',
  failed: '失败'
}

function formatScanTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('zh-CN', { hour12: false })
}

const ICON_LABELS: Record<(typeof MEDIA_LIBRARY_ICONS)[number], string> = {
  library: '媒体库',
  film: '影片',
  folder: '文件夹',
  'hard-drive': '硬盘',
  cloud: '云端',
  star: '收藏'
}

const COLOR_LABELS: Record<(typeof MEDIA_LIBRARY_COLORS)[number], string> = {
  slate: '中性',
  blue: '蓝色',
  violet: '紫色',
  rose: '玫红',
  amber: '琥珀',
  green: '绿色'
}

const ROOT_STATUS_LABELS: Record<MediaLibraryRoot['state'], string> = {
  active: '启用',
  pending_removal: '待移除',
  disabled: '已停用',
  archived: '已归档'
}

type SaveConfig = (
  keys: readonly MediaLibraryConfigKey[],
  successMessage: string
) => Promise<void>

type UpdateConfigDraft = <Key extends keyof MediaLibraryConfigValues>(
  key: Key,
  value: MediaLibraryConfigValues[Key]
) => void

type UpdateConfigImmediately = <Key extends keyof MediaLibraryConfigValues>(
  key: Key,
  value: MediaLibraryConfigValues[Key]
) => Promise<void>

type ScanController = ReturnType<typeof useMediaLibraryScanController>

export function scanAuditPendingCenterPath(
  libraryId: number,
  target: PendingItemKey
): string {
  return pendingCenterPath({
    type: target.domain,
    item: target,
    ...(target.domain === 'scan' ? { libraryId } : {})
  })
}

function ScanHistorySummary({
  summary,
  revision,
  onRefreshHistory,
  selected,
  onSelect,
  onOpenPending,
  onOpenVideo
}: {
  summary: LibraryScanSummary
  revision: number
  onRefreshHistory: () => Promise<void>
  selected: LibraryScanMetricKey | null
  onSelect: (key: LibraryScanMetricKey | null) => void
  onOpenPending: (target: PendingItemKey) => void
  onOpenVideo: (videoId: number) => void
}): JSX.Element {
  const { capabilities } = useDesktopSession()
  return (
    <div className={styles.scanHistorySummary}>
      <div className={styles.scanHistorySummaryHead}>
        <div>
          <strong>{SCAN_TRIGGER_LABEL[summary.trigger]}扫描</strong>
          <span>
            {formatScanTime(summary.startedAt)} 至 {formatScanTime(summary.finishedAt)}
          </span>
        </div>
        <SettingsStatusPill
          status={
            summary.status === 'failed' ||
            summary.status === 'completed_with_errors'
              ? 'warning'
              : summary.status
          }
        >
          {SCAN_STATUS_LABEL[summary.status]}
        </SettingsStatusPill>
      </div>
      <SettingsDisclosure title={`扫描明细 · ${summary.scannedFiles} 个文件`}
        defaultOpen={summary.status !== 'success' || summary.failedFiles > 0 || summary.pendingScanGroups > 0 || summary.pendingScanResources > 0}>
        <LibraryScanAuditPanel
          summary={summary}
          revision={revision}
          onRefreshHistory={onRefreshHistory}
          selected={selected}
          onSelect={onSelect}
          onOpenPending={onOpenPending}
          onOpenVideo={onOpenVideo}
        />
      </SettingsDisclosure>
      {summary.offlineFolders.length > 0 ? (
        <div className={`${styles.scanHistoryDetail} ${styles.warningDetail}`}>
          <strong>{summary.offlineFolders.length} 个离线目录</strong>
          {summary.offlineFolders.map((folder) => (
            <div className={styles.scanHistoryPathDetail} key={folder}>
              <span className="copyable-text" title={folder}>
                {folder}
              </span>
              <Button
                type="button"
                size="sm"
                onClick={() => void navigator.clipboard.writeText(folder)}
              >
                复制路径
              </Button>
              {capabilities.revealLocalFile.allowed ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() =>
                    void api.scan.revealAuditFile(summary.libraryId, folder)
                  }
                >
                  在文件夹中显示
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {(summary.strmFailures?.length ?? 0) > 0 ||
      (summary.omittedStrmFailures ?? 0) > 0 ? (
        <div className={`${styles.scanHistoryDetail} ${styles.warningDetail}`}>
          <strong>STRM 失败项</strong>
          {summary.strmFailures?.map((failure) => (
            <span
              className="copyable-text"
              key={`${failure.sourcePath}:${failure.code}`}
            >
              {failure.sourcePath} · {failure.message}
            </span>
          ))}
          {(summary.omittedStrmFailures ?? 0) > 0 ? (
            <span>另有 {summary.omittedStrmFailures} 项未显示</span>
          ) : null}
        </div>
      ) : null}
      {summary.errorSummary ? (
        <div className={`${styles.scanHistoryDetail} ${styles.errorDetail}`}>
          <strong>错误摘要</strong>
          <span className="copyable-text">{summary.errorSummary}</span>
        </div>
      ) : null}
    </div>
  )
}

export function OverviewSettingsTab({
  remoteMode,
  productionType,
  identityDraft,
  setIdentityDraft,
  formDisabled,
  saveIdentity
}: {
  remoteMode?: boolean
  productionType?: MediaLibraryIdentityDraft['productionType']
  identityDraft: MediaLibraryIdentityDraft
  setIdentityDraft: Dispatch<SetStateAction<MediaLibraryIdentityDraft | null>>
  formDisabled: boolean
  saveIdentity: () => Promise<void>
}): JSX.Element {
  return (
    <form
      className={styles.sectionStack}
      onSubmit={(event) => {
        event.preventDefault()
        void saveIdentity()
      }}
    >
      <AppFormSection
        title="身份与侧栏显示"
        hint="名称、图标、颜色和排序用于识别当前媒体库，不会改变库内影片数据。"
      >
        <MediaLibraryProductionField remoteMode={remoteMode} draft={identityDraft} current={productionType ?? 'studio'} disabled={formDisabled}
          onChange={patch => setIdentityDraft(old => old && ({...old, ...patch}))} />
        <AppFormField label="媒体库名称">
          <TextInput
            density="workspace" className={styles.textControl}
            value={identityDraft.name}
            maxLength={200}
            disabled={formDisabled}
            onChange={(event) =>
              setIdentityDraft((current) =>
                current ? { ...current, name: event.target.value } : current
              )
            }
          />
        </AppFormField>

        <AppFormField
          label="导航排序"
          hint="数字越小越靠前；相同时按创建顺序排列。"
        >
          <SettingsNumberStepper
            aria-label="导航排序"
            min={0}
            value={identityDraft.position}
            disabled={formDisabled}
            onChange={(value) =>
              setIdentityDraft((current) =>
                current
                  ? { ...current, position: value }
                  : current
              )
            }
          />
        </AppFormField>

        <AppFormChoiceGroup label="图标" disabled={formDisabled} optionCount={MEDIA_LIBRARY_ICONS.length}>
          {MEDIA_LIBRARY_ICONS.map((icon) => (
            <button
              key={icon}
              type="button"
              className={styles.iconChoice}
              aria-label={ICON_LABELS[icon]}
              aria-pressed={identityDraft.icon === icon}
              disabled={formDisabled}
              onClick={() =>
                setIdentityDraft((current) =>
                  current ? { ...current, icon } : current
                )
              }
            >
              <NavIcon name={icon} />
              <span>{ICON_LABELS[icon]}</span>
            </button>
          ))}
        </AppFormChoiceGroup>

        <AppFormChoiceGroup label="标识色" disabled={formDisabled} optionCount={MEDIA_LIBRARY_COLORS.length}>
          {MEDIA_LIBRARY_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              className={styles.colorChoice}
              data-color={color}
              aria-pressed={identityDraft.color === color}
              disabled={formDisabled}
              onClick={() =>
                setIdentityDraft((current) =>
                  current ? { ...current, color } : current
                )
              }
            >
              <span className={styles.colorDot} aria-hidden />
              {COLOR_LABELS[color]}
            </button>
          ))}
        </AppFormChoiceGroup>
      </AppFormSection>

    </form>
  )
}

export function SourcesSettingsTab({
  library,
  formDisabled,
  addRoots,
  requestRootMigration,
  toggleRoot,
  requestRootRemoval,
  cancelRootRemoval,
  remoteMode = false
}: {
  library: MediaLibraryDetail
  formDisabled: boolean
  addRoots: () => Promise<void>
  requestRootMigration: (root: MediaLibraryRoot) => Promise<void>
  toggleRoot: (root: MediaLibraryRoot) => Promise<void>
  requestRootRemoval: (root: MediaLibraryRoot) => Promise<void>
  cancelRootRemoval: (root: MediaLibraryRoot) => Promise<void>
  remoteMode?: boolean
}): JSX.Element {
  return (
    <section className={styles.sourcePanel} aria-label="来源目录">
      <div className={styles.sourcePanelHead}>
        <div className={styles.sourcePanelTitle}>
          <span className={styles.sourcePanelIcon} aria-hidden="true">
            <FolderOpen {...UI_ICON_SM} />
          </span>
          <div>
            <h4>来源目录</h4>
            <p>每个路径只归属于一个媒体库；启用的目录会参与扫描。</p>
          </div>
        </div>
        <Button
          className={styles.sourceAction}
          variant={library.roots.length === 0 && !library.pendingCleanupJobCount ? 'primary' : 'default'}
          size="sm"
          disabled={formDisabled}
          onClick={() => void addRoots()}
        >
          <FolderPlus {...UI_ICON_SM} aria-hidden />
          添加目录
        </Button>
      </div>
      {library.roots.length === 0 ? (
        <SettingsEmptyPanel variant="dashed" className={styles.sourceEmpty}>
          尚未添加来源目录
        </SettingsEmptyPanel>
      ) : (
        <div className={styles.rootList}>
          {library.roots.map((root) => (
            <div className={styles.rootRow} key={root.id}>
              <FolderOpen
                className={styles.rootIcon}
                {...UI_ICON_SM}
                aria-hidden
              />
              <span className={styles.rootCopy}>
                <span
                  className={`${styles.rootPath} copyable-text`}
                  title={root.path}
                >
                  {root.path}
                </span>
                <span className={styles.rootMeta}>
                  <span className={styles.rootState} data-state={root.state}>
                    {ROOT_STATUS_LABELS[root.state]}
                  </span>
                  {root.realPath == null && root.state !== 'archived'
                    ? ' · 当前不可访问'
                    : ''}
                </span>
              </span>
              <span className={styles.rootActions}>
                {root.state === 'active' || root.state === 'disabled' ? (
                  <>
                    {!remoteMode && library.productionType !== 'personal' ? (
                      <Button
                        size="sm"
                        disabled={formDisabled}
                        onClick={() => void requestRootMigration(root)}
                      >
                        迁移
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      disabled={formDisabled}
                      onClick={() => void toggleRoot(root)}
                    >
                      {root.state === 'active' ? '停用' : '启用'}
                    </Button>
                  </>
                ) : null}
                {root.state !== 'pending_removal' &&
                root.state !== 'archived' ? (
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={formDisabled}
                    onClick={() => void requestRootRemoval(root)}
                  >
                    移除
                  </Button>
                ) : null}
                {root.state === 'pending_removal' ? (
                  <Button
                    size="sm"
                    disabled={formDisabled}
                    onClick={() => void cancelRootRemoval(root)}
                  >
                    取消移除（保持停用）
                  </Button>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export function ScanSettingsTab({
  libraryId,
  library,
  scan,
  latestScanSummary,
  selectedScanMetric,
  setSelectedScanMetric,
  configDraft,
  updateConfigImmediately,
  formDisabled,
  navigate
}: {
  libraryId: number
  library: MediaLibraryDetail
  scan: ScanController
  latestScanSummary: LibraryScanSummary | null
  selectedScanMetric: LibraryScanMetricKey | null
  setSelectedScanMetric: Dispatch<SetStateAction<LibraryScanMetricKey | null>>
  configDraft: MediaLibraryConfigValues
  updateConfigImmediately: UpdateConfigImmediately
  formDisabled: boolean
  navigate: NavigateFunction
}): JSX.Element {
  const scanStatus = scan.running
    ? scan.progress
      ? `已扫描 ${scan.progress.scanned} 个文件，新导入 ${scan.progress.imported} 部${scan.progress.currentFile ? ` · ${scan.progress.currentFile}` : ''}`
      : '正在准备目录与资源快照…'
    : scan.error
      ? `扫描失败：${scan.error}`
      : ''

  return (
    <>
      <section
        className={`${styles.scanConsole}${scan.running ? ` ${styles.scanConsoleScanning}` : ''}`}
        aria-label="扫描导入"
      >
        <div className={styles.scanPanelHead}>
          <div className={styles.scanPanelTitle}>
            <span className={styles.scanPanelIcon} aria-hidden="true">
              {scan.running ? (
                <Square {...UI_ICON_SM} />
              ) : (
                <Play {...UI_ICON_SM} />
              )}
            </span>
            <div>
              <h4>扫描导入</h4>
              <p>导入新影片、同步路径变动并清理失效记录。</p>
            </div>
          </div>
        </div>

        <div className={styles.scanCommandRow}>
          <MediaLibraryScanRunButton className={styles.scanAction} scan={scan} library={library} formDisabled={formDisabled} />
          <div className={styles.scanDuration}>
            <span className={styles.scanDurationLabel}>
              <Clock {...UI_ICON_SM} aria-hidden />
              最短时长
            </span>
            <SettingsNumberStepper
              aria-label="最短导入时长（分钟）"
              value={configDraft.minImportDurationMinutes}
              min={0}
              max={600}
              step={1}
              unit="分钟"
              disabled={formDisabled}
              onChange={(value) =>
                void updateConfigImmediately('minImportDurationMinutes', value)
              }
            />
          </div>
        </div>

        <div className={styles.scanMessageRow}>
          <span className={styles.scanNote}>
            {configDraft.minImportDurationMinutes > 0
              ? `自动跳过不足 ${configDraft.minImportDurationMinutes} 分钟的本地视频；STRM 不受时长过滤影响`
              : '未启用本地视频时长过滤；STRM 始终参与扫描'}
          </span>
          {scanStatus ? (
            <span className={styles.scanStatus} role="status" aria-live="polite">
              {scanStatus}
            </span>
          ) : null}
        </div>
        <section
          className={styles.scanHistory}
          aria-labelledby="library-last-scan-title"
        >
          <div className={styles.scanHistoryHead}>
            <h5 id="library-last-scan-title">最近一次扫描</h5>
            <span>只保留最近一次手动或后台扫描的审计摘要。</span>
          </div>
          {scan.latestLoading ? (
            <SettingsEmptyPanel variant="compact">正在加载扫描记录…</SettingsEmptyPanel>
          ) : scan.latestError ? (
            <SettingsEmptyPanel variant="compact">
              <span role="alert">扫描记录加载失败：{scan.latestError}</span>
              <Button size="sm" onClick={() => void scan.refreshLatest()}>重试</Button>
            </SettingsEmptyPanel>
          ) : latestScanSummary ? (
            <ScanHistorySummary
              summary={latestScanSummary}
              revision={scan.latestRevision}
              onRefreshHistory={scan.refreshLatest}
              selected={selectedScanMetric}
              onSelect={setSelectedScanMetric}
              onOpenVideo={(videoId) =>
                navigate(mediaLibraryVideoDetailPath(libraryId, videoId))
              }
              onOpenPending={(target) =>
                navigate(scanAuditPendingCenterPath(libraryId, target))
              }
            />
          ) : (
            <SettingsEmptyPanel variant="compact">尚无扫描记录</SettingsEmptyPanel>
          )}
        </section>
      </section>
      <section className={styles.scanSettingsPanel} aria-label="扫描设置">
        <div className={styles.scanSettingsPanelHead}>
          <div className={styles.scanSettingsPanelTitle}>
            <span className={styles.scanSettingsPanelIcon} aria-hidden="true">
              <SlidersHorizontal {...UI_ICON_SM} />
            </span>
            <div>
              <h4>扫描设置</h4>
              <p>配置资源归属、自动扫描与扫描后的清理策略。</p>
            </div>
          </div>
        </div>
        {library.productionType !== 'personal' && <><SettingsSectionBlock
          className={styles.scanSettingsBlock}
          title="资源归属"
        >
          <SettingsToggleList compact>
            <SettingsSwitchRow
              title="直接用文件名作为番号导入"
              description="下次手动或自动扫描时，用去掉扩展名的完整文件名作为新资源的番号。"
              checked={configDraft.useFilenameAsCode}
              disabled={formDisabled}
              onChange={(value) => void updateConfigImmediately('useFilenameAsCode', value)}
            />
            <SettingsSwitchRow
              title="同番号自动合并资源"
              description="新发现的同番号文件加入现有影片；已有待确认组保留。"
              checked={configDraft.autoMergeSameCodeResources}
              disabled={formDisabled}
              onChange={(value) =>
                void updateConfigImmediately('autoMergeSameCodeResources', value)
              }
            />
          </SettingsToggleList>
        </SettingsSectionBlock></>}
        <SettingsSectionBlock
          className={styles.scanSettingsBlock}
          title="本地元数据"
        >
          <SettingsToggleList compact>
            <SettingsSwitchRow
              title="自动导入本地 NFO"
              description="首次发现资源时读取相邻 NFO；已刮削影片跳过，不持续同步。"
              checked={configDraft.autoImportLocalNfo}
              disabled={formDisabled}
              onChange={(value) =>
                void updateConfigImmediately('autoImportLocalNfo', value)
              }
            />
          </SettingsToggleList>
        </SettingsSectionBlock>
        <SettingsSectionBlock
          className={styles.scanSettingsBlock}
          title="自动扫描"
        >
          <SettingsToggleList compact>
            <SettingsSwitchRow
              title="按固定间隔自动扫描媒体库"
              description="启动、唤醒及运行期间检查间隔；开启后不会立即扫描。"
              checked={configDraft.autoScanEnabled}
              disabled={formDisabled}
              onChange={(value) =>
                void updateConfigImmediately('autoScanEnabled', value)
              }
            />
          </SettingsToggleList>
          <label
            className={`${styles.scanAutoInterval}${configDraft.autoScanEnabled ? '' : ` ${styles.scanAutoIntervalDisabled}`}`}
          >
            <span>
              <strong>扫描间隔</strong>
              <small>以上一次扫描完成时间为起点</small>
            </span>
            <SelectControl
              className={styles.scanIntervalSelect}
              aria-label="自动扫描间隔"
              value={configDraft.autoScanIntervalMinutes}
              disabled={formDisabled || !configDraft.autoScanEnabled}
              onChange={(event) =>
                void updateConfigImmediately(
                  'autoScanIntervalMinutes',
                  Number(event.target.value)
                )
              }
            >
              {AUTO_SCAN_INTERVAL_MINUTES.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {minutes < 60 ? `${minutes} 分钟` : `${minutes / 60} 小时`}
                </option>
              ))}
            </SelectControl>
          </label>
        </SettingsSectionBlock>
        {library.productionType !== 'personal' && <><SettingsSectionBlock
          className={styles.scanSettingsBlock}
          title="扫描后清理"
          hint="只在完整扫描成功且所有目录在线时执行。"
        >
          <SettingsToggleList compact>
            <SettingsSwitchRow
              title="扫描后自动清理无资源成员"
              description="仅移除当前媒体库中的成员关系，不会删除媒体目录中的源文件；仍被任一清单引用的影片会保留，不会被自动清理"
              checked={configDraft.removeResourceLessMemberships}
              disabled={formDisabled}
              onChange={(value) =>
                void updateConfigImmediately('removeResourceLessMemberships', value)
              }
            />
          </SettingsToggleList>
        </SettingsSectionBlock></>}
      </section>
    </>
  )
}

type SourcesSettingsProps = Parameters<typeof SourcesSettingsTab>[0]
type ScanSettingsProps = Parameters<typeof ScanSettingsTab>[0]

export function SourcesAndScanSettingsTab(
  props: SourcesSettingsProps & ScanSettingsProps
): JSX.Element {
  return (
    <div className={styles.importWorkspace}>
      <SourcesSettingsTab {...props} />
      <ScanSettingsTab {...props} />
    </div>
  )
}

export function ScrapingSettingsTab({
  configDraft,
  updateConfigDraft,
  formDisabled,
  defaultScraper,
  scraperOptions,
}: {
  configDraft: MediaLibraryConfigValues
  updateConfigDraft: UpdateConfigDraft
  formDisabled: boolean
  defaultScraper: string | null
  scraperOptions: string[]
  saveConfig?: SaveConfig
}): JSX.Element {
  return (
    <div className={styles.sectionStack}>
      <AppFormSection
        title="默认影片刮削器"
        hint="该选择仅影响当前媒体库发起的默认刮削动作。"
      >
        <AppFormField label="刮削插件">
          <SelectControl
            value={configDraft.defaultVideoScraper ?? ''}
            disabled={formDisabled}
            onChange={(event: ChangeEvent<HTMLSelectElement>) =>
              updateConfigDraft(
                'defaultVideoScraper',
                event.target.value || null
              )
            }
          >
            <option value="">
              跟随全局默认{defaultScraper ? `（${defaultScraper}）` : ''}
            </option>
            {scraperOptions.map((scraper) => (
              <option key={scraper} value={scraper}>
                {scraper}
              </option>
            ))}
          </SelectControl>
        </AppFormField>
      </AppFormSection>

    </div>
  )
}

export function DisplaySettingsTab({
  configDraft,
  updateConfigDraft,
  formDisabled,
  productionType
}: {
  productionType?: MediaLibraryIdentityDraft['productionType']
  configDraft: MediaLibraryConfigValues
  updateConfigDraft: UpdateConfigDraft
  formDisabled: boolean
  saveConfig?: SaveConfig
}): JSX.Element {
  return (
    <div className={styles.sectionStack}>
      <AppFormSection
        title="媒体库列表默认值"
        hint="进入媒体库时使用；在列表中选择其他排序后，以你的选择为准。"
      >
        <div className={styles.fieldGrid}>
          <AppFormField label="默认排序">
            <SelectControl
              value={configDraft.defaultSortBy}
              disabled={formDisabled}
              onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                updateConfigDraft(
                  'defaultSortBy',
                  event.target
                    .value as MediaLibraryConfigValues['defaultSortBy']
                )
              }
            >
              {mediaLibraryDefaultSorts(productionType).map((sort) => (
                <option key={sort} value={sort}>
                  {
                    {
                      add_time: '添加时间',
                      release_date: '发行日期',
                      rating: '评分',
                      code: '番号'
                    }[sort]
                  }
                </option>
              ))}
            </SelectControl>
          </AppFormField>
          <AppFormField label="默认方向">
            <SelectControl
              value={configDraft.defaultSortDir}
              disabled={formDisabled}
              onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                updateConfigDraft(
                  'defaultSortDir',
                  event.target
                    .value as MediaLibraryConfigValues['defaultSortDir']
                )
              }
            >
              <option value="desc">降序</option>
              <option value="asc">升序</option>
            </SelectControl>
          </AppFormField>
        </div>
      </AppFormSection>
      <AppFormSection title="首页发现">
        <SettingsSwitchRow
          title="参与随机推荐和近期添加"
          description="关闭后，当前媒体库不会出现在首页影片发现结果中。"
          checked={configDraft.includeInHomeDiscovery}
          disabled={formDisabled}
          onChange={(value) =>
            updateConfigDraft('includeInHomeDiscovery', value)
          }
        />
      </AppFormSection>

    </div>
  )
}

export function MaintenanceSettingsTab({
  library,
  archived,
  busy,
  requestArchive,
  restoreLibrary,
  openDeleteConfirmation
}: {
  library: MediaLibraryDetail
  archived: boolean
  busy: string | null
  requestArchive: () => void
  restoreLibrary: () => Promise<void>
  openDeleteConfirmation: () => Promise<void>
}): JSX.Element {
  const lifecycle = mediaLibraryLifecycleCapabilities(library)
  return (
    <div className={styles.sectionStack}>
      {library.isDefault ? (
        <div className={styles.protectedNotice}>
          此媒体库受系统保护，不能归档或永久删除。
        </div>
      ) : (
        <>
          <section className={styles.lifecycleRow}>
            <span className={styles.lifecycleCopy}>
              <strong className={styles.lifecycleTitle}>
                {archived ? '恢复媒体库' : '归档媒体库'}
              </strong>
              <span className={styles.lifecycleDescription}>
                {archived
                  ? '恢复后重新校验来源目录，并重新显示在普通导航中。'
                  : '停止扫描并从普通导航中隐藏；归档后仍可恢复。'}
              </span>
            </span>
            <Button
              size="sm"
              variant={archived ? 'primary' : undefined}
              disabled={
                busy !== null ||
                (archived ? !lifecycle.canRestore : !lifecycle.canArchive)
              }
              onClick={() =>
                archived ? void restoreLibrary() : requestArchive()
              }
            >
              {archived ? (
                <RefreshCw {...UI_ICON_SM} aria-hidden />
              ) : (
                <Archive {...UI_ICON_SM} aria-hidden />
              )}
              {archived ? '恢复媒体库' : '归档媒体库'}
            </Button>
          </section>
          {archived ? (
            <section className={`${styles.lifecycleRow} ${styles.dangerRow}`}>
              <span className={styles.lifecycleCopy}>
                <strong className={styles.lifecycleTitle}>永久删除媒体库</strong>
                <span className={styles.lifecycleDescription}>
                  删除媒体库配置与成员关系，无法撤销。
                </span>
              </span>
              <Button
                size="sm"
                variant="danger"
                disabled={!lifecycle.canDelete || busy !== null}
                onClick={() => void openDeleteConfirmation()}
              >
                <Trash2 {...UI_ICON_SM} aria-hidden />
                永久删除
              </Button>
            </section>
          ) : null}
        </>
      )}
    </div>
  )
}
