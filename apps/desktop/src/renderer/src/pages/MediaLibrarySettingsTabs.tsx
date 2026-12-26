import TextInput from '../components/TextInput'
import type { Dispatch, SetStateAction, ChangeEvent, ReactNode } from 'react'
import type { NavigateFunction } from 'react-router-dom'
import {
  Archive,
  ArrowRight,
  Clock,
  FolderOpen,
  FolderPlus,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Square,
  Tags,
  Trash2
} from 'lucide-react'
import { AUTO_SCAN_INTERVAL_MINUTES } from '@shared/settingsTypes'
import type { LibraryScanSummary } from '@shared/libraryTypes'
import {
  MEDIA_LIBRARY_COLORS,
  mediaLibraryDefaultSorts,
  MEDIA_LIBRARY_ICONS,
  type MediaLibraryConfigValues,
  type MediaLibraryDetail,
  type MediaLibraryRoot,
  type MediaLibraryRootRemountPreview
} from '@shared/mediaLibraryTypes'
import Button from '../components/Button'
import { AppFormChoiceGroup, AppFormField, AppFormSection } from '../components/FormPrimitives'
import { UI_ICON_SM } from '../components/iconDefaults'
import { NavIcon } from '../components/NavIcons'
import SelectControl from '../components/SelectControl'
import MediaLibraryProductionField, { PersonalCleanupSwitch, PersonalDiscSwitch } from '../components/MediaLibraryProductionField'
import SettingsSwitchRow from '../components/SettingsSwitchRow'
import SettingsToggleList from '../components/SettingsToggleList'
import EditionRecognitionSettings from '../components/settings/EditionRecognitionSettings'
import MediaLibraryScanRunButton from '../components/settings/MediaLibraryScanRunButton'
import {
  SettingsEmptyPanel,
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
import { SCAN_TRIGGER_LABEL, formatScanTime } from '../mediaLibraryScanState'
import { scanTaskDetailPath } from '../tasks/taskCenterRoutes'
import styles from './MediaLibrarySettingsPage.module.css'

const SCAN_STATUS_LABEL: Record<LibraryScanSummary['status'], string> = {
  success: '成功',
  completed_with_errors: '完成但有失败项',
  cancelled: '已取消',
  failed: '失败'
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

function ScanHistorySummary({ summary }: { summary: LibraryScanSummary }): JSX.Element {
  return (
    <div className={styles.scanHistorySummary}>
      <strong>{SCAN_TRIGGER_LABEL[summary.trigger]}扫描</strong>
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
      <span>{summary.scannedFiles.toLocaleString('zh-CN')} 个文件</span>
      {summary.offlineFolders.length > 0 && <span>{summary.offlineFolders.length} 个离线目录</span>}
      <span>{formatScanTime(summary.startedAt)} 至 {formatScanTime(summary.finishedAt)}</span>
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
  productionType: MediaLibraryIdentityDraft['productionType']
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
      <MediaLibraryProductionField
        remoteMode={remoteMode}
        draft={identityDraft}
        current={productionType}
        disabled={formDisabled}
        onChange={(patch) => setIdentityDraft((old) => old && ({ ...old, ...patch }))}
      />
      <AppFormSection
        title="身份与侧栏显示"
        hint="名称、图标、颜色和排序用于识别当前媒体库，不会改变库内影片数据。"
      >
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
  remounts,
  requestNetworkRoot,
  requestRootRemount,
  requestRootMigration,
  toggleRoot,
  requestRootRemoval,
  cancelRootRemoval,
  remoteMode = false
}: {
  library: MediaLibraryDetail
  formDisabled: boolean
  addRoots: () => Promise<void>
  remounts: ReadonlyMap<number, MediaLibraryRootRemountPreview>
  requestNetworkRoot?: (request: import('./NetworkRootDialog').ExistingNetworkRootRequest) => void
  requestRootRemount: (preview: MediaLibraryRootRemountPreview) => void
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
          {library.roots.map((root) => {
            const network = remoteMode ? root.networkStatus : undefined
            const remount = remoteMode ? undefined : remounts.get(root.id)
            const needsConfirmation = remount && (
              remount.resourceCount + remount.pendingScanResourceCount + remount.unrecognizedFileCount > 0
            )
            return (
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
                    <span className={styles.rootState} data-state={remount ? 'remount' : root.state}>
                      {ROOT_STATUS_LABELS[root.state]}{remount && ' · 挂载设备号已变化'}
                    </span>
                    {network && <span className={styles.networkStatus} data-state={network.state}>
                      <strong>
                        {network.storage && [network.storage.protocol, network.storage.version].filter(Boolean).join(' ') + ' · '}
                        {{ registered: '本地 · 已登记', online: '在线', offline: '离线', conflict: '身份冲突', recovering: '恢复核对中', empty: '清理已冻结' }[network.state]}
                      </strong>
                      {' · '}{network.message}
                      <span className={styles.networkTime}>{network.state === 'online' && network.verifiedAt
                        ? ` · 上次复扫 ${new Date(network.verifiedAt).toLocaleString()}`
                        : ` · ${new Date(network.checkedAt).toLocaleTimeString()} 核验`}</span>
                    </span>}
                    {root.realPath == null && root.state !== 'archived'
                      ? ' · 当前不可访问'
                      : ''}
                  </span>
                </span>
                <span className={styles.rootActions}>
                  {root.state === 'active' || root.state === 'disabled' ? (
                    <>
                      {remoteMode && requestNetworkRoot && <Button size="sm" disabled={formDisabled}
                        onClick={() => requestNetworkRoot({ libraryId: library.id, rootId: root.id,
                          action: !network ? 'register' : network.state === 'empty' ? 'confirmEmpty' : 'bind' })}>
                        {!network ? '登记网络迁移' : network.state === 'empty' ? '核对空目录' : network.source ? '存储模式' : '确认网络来源'}
                      </Button>}
                      {!remoteMode && library.productionType !== 'personal' ? (
                        <Button
                          size="sm"
                          disabled={formDisabled}
                          onClick={() => void requestRootMigration(root)}
                        >
                          迁移
                        </Button>
                      ) : null}
                      {(!remount || root.state === 'active') && (
                        <Button size="sm" disabled={formDisabled} onClick={() => void toggleRoot(root)}>
                          {root.state === 'active' ? '停用' : '启用'}
                        </Button>
                      )}
                      {remount && (
                        <Button size="sm" disabled={formDisabled} onClick={() => requestRootRemount(remount)}>
                          重新确认挂载
                        </Button>
                      )}
                    </>
                  ) : null}
                  {!needsConfirmation && root.state !== 'pending_removal' &&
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
            )
          })}
        </div>
      )}
    </section>
  )
}

function ScanSettingsPanel({ title, icon, description, children }: {
  title: string
  icon: ReactNode
  description?: string
  children: ReactNode
}): JSX.Element {
  return (
    <section className={styles.scanSettingsPanel} aria-label={title}>
      <div className={styles.scanSettingsPanelTitle}>
        <span className={styles.scanSettingsPanelIcon} aria-hidden="true">{icon}</span>
        <div>
          <h4>{title}</h4>
          {description && <p>{description}</p>}
        </div>
      </div>
      {children}
    </section>
  )
}

export function ScanSettingsTab({
  libraryId,
  library,
  scan,
  latestScanSummary,
  configDraft,
  updateConfigImmediately,
  formDisabled,
  navigate
}: {
  libraryId: number
  library: MediaLibraryDetail
  scan: ScanController
  latestScanSummary: LibraryScanSummary | null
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
            {!scan.latestLoading && !scan.latestError && latestScanSummary && (
              <Button size="sm" variant="ghost" className={styles.scanDetailsLink} title="在任务中心查看扫描明细"
                onClick={() => navigate(scanTaskDetailPath(libraryId))}>
                查看扫描明细<ArrowRight {...UI_ICON_SM} />
              </Button>
            )}
          </div>
          {scan.latestLoading ? (
            <SettingsEmptyPanel variant="compact">正在加载扫描记录…</SettingsEmptyPanel>
          ) : scan.latestError ? (
            <SettingsEmptyPanel variant="compact">
              <span role="alert">扫描记录加载失败：{scan.latestError}</span>
              <Button size="sm" onClick={() => void scan.refreshLatest()}>重试</Button>
            </SettingsEmptyPanel>
          ) : latestScanSummary ? (
            <ScanHistorySummary summary={latestScanSummary} />
          ) : (
            <SettingsEmptyPanel variant="compact">尚无扫描记录</SettingsEmptyPanel>
          )}
        </section>
      </section>
      <ScanSettingsPanel
        title="扫描设置"
        icon={<SlidersHorizontal {...UI_ICON_SM} />}
        description={library.productionType === 'personal'
          ? '配置分盘识别、自动扫描与清理策略。'
          : '配置资源归属、自动扫描与清理策略。'}
      >
        <SettingsSectionBlock
          className={styles.scanSettingsBlock}
          title="资源归属"
        >
          <SettingsToggleList compact>
            {library.productionType === 'personal' ? (
              <PersonalDiscSwitch
                enabled={configDraft.autoDetectPersonalDiscs ?? true}
                disabled={formDisabled}
                onChange={(value) => void updateConfigImmediately('autoDetectPersonalDiscs', value)}
              />
            ) : (
              <>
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
              </>
            )}
          </SettingsToggleList>
        </SettingsSectionBlock>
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
        <SettingsSectionBlock
          className={styles.scanSettingsBlock}
          title="扫描后清理"
          hint={library.productionType === 'personal' ? undefined : '只在完整扫描成功且所有目录在线时执行。'}
        >
          <SettingsToggleList compact>
            {library.productionType === 'personal' ? (
              <PersonalCleanupSwitch
                enabled={configDraft.removeMissingPersonalResources}
                disabled={formDisabled}
                onChange={(value) => void updateConfigImmediately('removeMissingPersonalResources', value)}
              />
            ) : (
              <SettingsSwitchRow
                title="扫描后自动清理无资源成员"
                description="仅移除当前媒体库中的成员关系，不会删除媒体目录中的源文件。仍被任一清单引用的影片会保留。"
                checked={configDraft.removeResourceLessMemberships}
                disabled={formDisabled}
                onChange={(value) =>
                  void updateConfigImmediately('removeResourceLessMemberships', value)
                }
              />
            )}
          </SettingsToggleList>
        </SettingsSectionBlock>
      </ScanSettingsPanel>
    </>
  )
}

type SourcesSettingsProps = Parameters<typeof SourcesSettingsTab>[0]
type ScanSettingsProps = Parameters<typeof ScanSettingsTab>[0]

export function SourcesAndScanSettingsTab({
  configSaving, ...props
}: SourcesSettingsProps & ScanSettingsProps & { configSaving: boolean }): JSX.Element {
  const { library, configDraft, formDisabled, updateConfigImmediately } = props
  return (
    <div className={styles.importWorkspace}>
      <SourcesSettingsTab {...props} />
      <ScanSettingsTab {...props} />
      {library.productionType !== 'personal' && (
        <ScanSettingsPanel title="版本识别" icon={<Tags {...UI_ICON_SM} />}>
          <EditionRecognitionSettings
            key={library.id}
            config={configDraft}
            disabled={formDisabled}
            saving={configSaving}
            onChangeOriginal={enabled => void updateConfigImmediately('originalRecognitionEnabled', enabled)}
            onChangeRules={rules => void updateConfigImmediately('editionRecognition', rules)}
            onChangePrefixes={prefixes => void updateConfigImmediately('uncensoredPrefixes', prefixes)}
          />
        </ScanSettingsPanel>
      )}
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
  productionType: MediaLibraryIdentityDraft['productionType']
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
