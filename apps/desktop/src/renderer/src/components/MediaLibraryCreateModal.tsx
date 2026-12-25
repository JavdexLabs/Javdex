import MediaLibraryProductionField, { PersonalCleanupSwitch, PersonalDiscSwitch, PersonalLibraryOptions } from './MediaLibraryProductionField'
import TextInput from './TextInput'
import RemoteRootPicker from '../pages/RemoteRootPicker'
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { FileText, FolderPlus, ListFilter, SlidersHorizontal, Tags, X, type LucideIcon } from 'lucide-react'
import { DEFAULT_EDITION_RECOGNITION } from '@shared/editionRecognition'
import type { CreateRootSelection } from '@shared/manage/primitives'
import {
  MEDIA_LIBRARY_COLORS,
  mediaLibraryDefaultSorts,
  MEDIA_LIBRARY_ICONS,
  type MediaLibraryDetail
} from '@shared/mediaLibraryTypes'
import { api } from '../api'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { useScraperPluginCatalog } from '../hooks/useScraperPluginCatalog'
import {
  buildCreateMediaLibraryInput,
  createMediaLibraryDraft,
  type CreateMediaLibraryDraft
} from '../mediaLibrarySettingsState'
import Button from './Button'
import { AppFormChoiceGroup, AppFormField, AppFormSection } from './FormPrimitives'
import IconButton from './IconButton'
import { UI_ICON_MD, UI_ICON_SM } from './iconDefaults'
import Modal from './Modal'
import { NavIcon } from './NavIcons'
import SelectControl from './SelectControl'
import EditionRecognitionSettings from './settings/EditionRecognitionSettings'
import SettingsSwitchRow from './SettingsSwitchRow'
import SettingsToggleList from './SettingsToggleList'
import { useToast } from './Toast'
import styles from './MediaLibraryCreateModal.module.css'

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

const CREATE_FORM_ID = 'media-library-create-step-form'
const CREATE_STEPS = ['基本信息', '根目录', '扫描配置', '首次扫描'] as const
type CreateStep = 0 | 1 | 2 | 3
type CreateErrorFocus = 'alert' | 'name' | 'scanInterval' | 'minDuration'

function configSectionTitle(Icon: LucideIcon, title: string): JSX.Element {
  return <span className={styles.configTitle}><Icon {...UI_ICON_MD} />{title}</span>
}

function stepForCreateError(message: string): CreateStep {
  if (/名称/.test(message)) return 0
  if (/目录|路径|来源|挂载|共享/.test(message)) return 1
  if (/扫描|周期|时长|刮削|排序|白名单|厂商标识|版本标记|重复标记|独立标记/.test(message)) return 2
  return 3
}

export default function MediaLibraryCreateModal({
  onCancel,
  onCreated,
  remoteMode = false
}: {
  onCancel: () => void
  onCreated: (library: MediaLibraryDetail, scanAfterCreate: boolean) => void
  remoteMode?: boolean
}): JSX.Element {
  const toast = useToast()
  const { capabilities, catalogReadsEnabled } = useDesktopSession()
  const canCreate = capabilities.editCatalog.allowed && catalogReadsEnabled
  const { scrapers, defaultScraper } = useScraperPluginCatalog('video')
  const [draft, setDraft] = useState<CreateMediaLibraryDraft>(createMediaLibraryDraft)
  const [step, setStep] = useState<CreateStep>(0)
  const [furthestStep, setFurthestStep] = useState<CreateStep>(0)
  const [error, setError] = useState<{
    step: CreateStep
    message: string
    focus: CreateErrorFocus
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const stepHeadingRef = useRef<HTMLHeadingElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  const scanConfigRef = useRef<HTMLDivElement>(null)
  const scanIntervalRef = useRef<HTMLInputElement>(null)
  const minDurationRef = useRef<HTMLInputElement>(null)
  const steps = CREATE_STEPS
  const [remotePickerOpen, setRemotePickerOpen] = useState(false)
  const [remoteRoots, setRemoteRoots] = useState<
    Record<string, { selection: CreateRootSelection; label?: string }>
  >({})

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (error?.step === step) {
        if (error.focus === 'name') nameRef.current?.focus()
        else if (error.focus === 'scanInterval') scanIntervalRef.current?.focus()
        else if (error.focus === 'minDuration') minDurationRef.current?.focus()
        else errorRef.current?.focus()
      } else if (step === 0) {
        nameRef.current?.focus()
      } else {
        stepHeadingRef.current?.focus()
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [error, step])

  const patchDraft = (patch: Partial<CreateMediaLibraryDraft>): void => {
    setError(null)
    setDraft((current) => ({ ...current, ...patch }))
  }

  const patchConfig = <Key extends keyof CreateMediaLibraryDraft['config']>(
    key: Key,
    value: CreateMediaLibraryDraft['config'][Key]
  ): void => {
    setError(null)
    setDraft((current) => ({
      ...current,
      config: { ...current.config, [key]: value }
    }))
  }

  const pickRoots = async (): Promise<void> => {
    if (remoteMode) {
      setRemotePickerOpen(true)
      return
    }
    try {
      const paths = await api.settings.pickFolder()
      if (paths.length === 0) return
      setDraft((current) => ({
        ...current,
        roots: [...new Set([...current.roots, ...paths])]
      }))
      setError(null)
    } catch (error) {
      const message = String((error as Error).message ?? error)
      setError({ step: 1, message, focus: 'alert' })
      toast.show(message, 'error')
    }
  }

  const validateCurrentStep = (): boolean => {
    if (step === 0 && !draft.name.trim()) {
      setError({ step, message: '请输入媒体库名称后再继续。', focus: 'name' })
      return false
    }
    if (step === 2) {
      const interval = draft.config.autoScanIntervalMinutes
      if (!Number.isInteger(interval) || interval < 5 || interval > 10_080) {
        setError({
          step,
          message: '自动扫描周期必须为 5 到 10080 分钟的整数。',
          focus: 'scanInterval'
        })
        return false
      }
      const minDuration = draft.config.minImportDurationMinutes
      if (!Number.isInteger(minDuration) || minDuration < 0 || minDuration > 1_440) {
        setError({
          step,
          message: '导入最小时长必须为 0 到 1440 分钟的整数。',
          focus: 'minDuration'
        })
        return false
      }
      // The tag editor retains rejected input locally until it is corrected or cleared.
      const invalidRule = scanConfigRef.current?.querySelector<HTMLInputElement>('details input[aria-invalid="true"]')
      if (invalidRule) {
        const disclosure = invalidRule.closest('details')
        if (disclosure) disclosure.open = true
        invalidRule.focus()
        return false
      }
    }
    return true
  }

  const goToStep = (nextStep: CreateStep): void => {
    if (busy || nextStep > furthestStep) return
    if (nextStep > step && !validateCurrentStep()) return
    setError(null)
    setStep(nextStep)
  }

  const advance = (): void => {
    if (busy || !validateCurrentStep()) return
    if (step < steps.length - 1) {
      const nextStep = (step + 1) as CreateStep
      setError(null)
      setFurthestStep((current) => Math.max(current, nextStep) as CreateStep)
      setStep(nextStep)
      return
    }
    void createLibrary()
  }

  const createLibrary = async (): Promise<void> => {
    if (busy || !canCreate) return
    setBusy(true)
    try {
      const input = buildCreateMediaLibraryInput(
        draft,
        remoteMode ? draft.roots.map((path) => remoteRoots[path].selection) : undefined
      )
      const library = await api.mediaLibraries.create(input)
      onCreated(library, draft.scanAfterCreate && library.activeRootCount > 0)
    } catch (error) {
      const message = String((error as Error).message ?? error)
      const targetStep = stepForCreateError(message)
      setFurthestStep((current) => Math.max(current, targetStep) as CreateStep)
      setStep(targetStep)
      setError({
        step: targetStep,
        message,
        focus:
          targetStep === 0
            ? 'name'
            : targetStep === 2 && /周期/.test(message)
              ? 'scanInterval'
              : targetStep === 2 && /时长/.test(message)
                ? 'minDuration'
                : 'alert'
      })
      toast.show(message, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Modal
        title="新建媒体库"
        subtitle={`第 ${step + 1} 步，共 ${steps.length} 步`}
        hint={
          remoteMode
            ? '依次设置识别信息、服务端目录与扫描配置；目录和首次扫描均可跳过。'
            : '依次设置识别信息、来源与独立配置；根目录和首次扫描均可跳过。'
        }
        size="lg"
        layout="form"
        bodyClassName={styles.modalBody}
        busy={busy}
        onCancel={onCancel}
        actions={
          <>
            <Button className={styles.cancelButton} disabled={busy} onClick={onCancel}>
              取消
            </Button>
            {step > 0 ? (
              <Button disabled={busy} onClick={() => goToStep((step - 1) as CreateStep)}>
                上一步
              </Button>
            ) : null}
            <Button type="submit" form={CREATE_FORM_ID} variant="primary" busy={busy}
              disabled={busy || (step === steps.length - 1 && !canCreate)}
              title={step === steps.length - 1 && !canCreate ? '资料库恢复写入后即可创建' : undefined}>
              {step === steps.length - 1 ? '创建媒体库' : '下一步'}
            </Button>
          </>
        }
      >
        <div className={styles.body}>
          <nav aria-label="创建媒体库步骤">
            <ol className={styles.stepper}>
              {steps.map((label, index) => {
                const stepIndex = index as CreateStep
                const state =
                  stepIndex === step
                    ? 'current'
                    : stepIndex <= furthestStep
                      ? 'complete'
                      : 'upcoming'
                return (
                  <li className={styles.stepItem} key={label}>
                    <button
                      className={styles.stepButton}
                      type="button"
                      data-state={state}
                      aria-current={state === 'current' ? 'step' : undefined}
                      aria-label={`第 ${index + 1} 步：${label}`}
                      disabled={busy || stepIndex > furthestStep}
                      onClick={() => goToStep(stepIndex)}
                    >
                      <span className={styles.stepNumber} aria-hidden>
                        {index + 1}
                      </span>
                      <span className={styles.stepLabel}>{label}</span>
                    </button>
                  </li>
                )
              })}
            </ol>
          </nav>

          <form
            className={styles.stepPanel}
            id={CREATE_FORM_ID}
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault()
              advance()
            }}
          >
            <header className={styles.stepHeader}>
              <h4 className={styles.stepTitle} ref={stepHeadingRef} tabIndex={-1}>
                {steps[step]}
              </h4>
              <p className={styles.stepHint}>
                {step === 0
                  ? '选择影片的识别方式，并设置侧栏中的名称、图标和颜色。'
                  : step === 1
                    ? '选择此库独占管理的目录；也可以先创建空库。'
                    : step === 2
                      ? '这些选项只作用于当前媒体库。'
                      : '确认摘要，并决定创建完成后是否立即扫描。'}
              </p>
            </header>

            {error?.step === step ? (
              <div
                className={styles.error}
                ref={errorRef}
                role="alert"
                tabIndex={-1}
                id="media-library-create-error"
              >
                {error.message}
              </div>
            ) : null}

            {step === 0 ? (
              <div className={styles.identityFields}>
                <AppFormField label="媒体库名称">
                  <TextInput
                    ref={nameRef}
                    density="workspace" className={styles.control}
                    value={draft.name}
                    maxLength={200}
                    disabled={busy}
                    placeholder="例如：本地影片、NAS 收藏"
                    aria-invalid={Boolean(error?.step === 0) || undefined}
                    aria-describedby={error?.step === 0 ? 'media-library-create-error' : undefined}
                    onChange={(event) => patchDraft({ name: event.target.value })}
                  />
                </AppFormField>
                <MediaLibraryProductionField showOptions={false} draft={draft} disabled={busy} onChange={patch => {
                  const config = !patch.productionType || draft.productionType === patch.productionType ? draft.config
                    : { ...draft.config, minImportDurationMinutes: patch.productionType === 'personal' ? 0 : 30,
                      defaultSortBy: patch.productionType === 'personal' && draft.config.defaultSortBy === 'code'
                        ? 'add_time' as const : draft.config.defaultSortBy }
                  patchDraft({ ...patch, config })
                }} />
                <AppFormChoiceGroup label="媒体库图标" disabled={busy} optionCount={MEDIA_LIBRARY_ICONS.length}>
                  {MEDIA_LIBRARY_ICONS.map((icon) => (
                    <button
                      key={icon}
                      type="button"
                      className={styles.iconChoice}
                      aria-label={ICON_LABELS[icon]}
                      aria-pressed={draft.icon === icon}
                      disabled={busy}
                      onClick={() => patchDraft({ icon })}
                    >
                      <NavIcon name={icon} />
                      <span>{ICON_LABELS[icon]}</span>
                    </button>
                  ))}
                </AppFormChoiceGroup>
                <AppFormChoiceGroup label="标识颜色" disabled={busy} optionCount={MEDIA_LIBRARY_COLORS.length}>
                  {MEDIA_LIBRARY_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={styles.colorChoice}
                      data-color={color}
                      aria-label={`强调色：${COLOR_LABELS[color]}`}
                      aria-pressed={draft.color === color}
                      disabled={busy}
                      onClick={() => patchDraft({ color })}
                    >
                      <span className={styles.colorDot} aria-hidden />
                      {COLOR_LABELS[color]}
                    </button>
                  ))}
                </AppFormChoiceGroup>
              </div>
            ) : null}

            {step === 1 ? (
              <AppFormSection
                title="来源目录（可选）"
                hint={remoteMode
                  ? '可同时选择服务端本地目录和网络目录。确认创建时才会写入目录标识。'
                  : '所选目录会以启用状态加入；同一路径不能属于多个启用媒体库。'}
                actions={
                  <Button size="sm" disabled={busy || (remoteMode && !catalogReadsEnabled)} onClick={() => void pickRoots()}>
                    <FolderPlus {...UI_ICON_SM} aria-hidden />
                    选择目录
                  </Button>
                }
              >
                {draft.roots.length === 0 ? (
                  <div className={styles.emptyRoots}>暂不添加，创建后可在媒体库设置中补充。</div>
                ) : (
                  <div className={styles.rootList} aria-label="已选择的来源目录">
                    {draft.roots.map((path) => (
                      <div className={styles.rootRow} key={path}>
                        <span className={`${styles.rootPath} copyable-text`} title={path}>
                          {path}
                        </span>
                        {remoteMode && remoteRoots[path]?.label && (
                          <span className={styles.storageKind}>{remoteRoots[path].label}</span>
                        )}
                        <IconButton
                          size="sm"
                          label={`移除来源目录 ${path}`}
                          icon={<X {...UI_ICON_SM} />}
                          disabled={busy}
                          onClick={() =>
                            patchDraft({
                              roots: draft.roots.filter((item) => item !== path),
                              scanAfterCreate:
                                draft.roots.length > 1 ? draft.scanAfterCreate : false
                            })
                          }
                        />
                      </div>
                    ))}
                  </div>
                )}
              </AppFormSection>
            ) : null}

            {step === 2 ? (
              <div className={styles.configSections} ref={scanConfigRef}>
                <AppFormSection title={configSectionTitle(SlidersHorizontal, '扫描行为')}>
                  <div className={styles.fieldGrid}>
                    <AppFormField className={styles.rangeField} label="自动扫描周期" hint="5–10080 分钟">
                      <TextInput
                        ref={scanIntervalRef}
                        density="workspace" className={styles.control}
                        type="number"
                        min={5}
                        max={10_080}
                        step={1}
                        value={draft.config.autoScanIntervalMinutes}
                        disabled={busy || !draft.config.autoScanEnabled}
                        aria-invalid={
                          error?.step === 2 && /周期/.test(error.message) ? true : undefined
                        }
                        aria-describedby={
                          error?.step === 2 ? 'media-library-create-error' : undefined
                        }
                        onChange={(event) =>
                          patchConfig('autoScanIntervalMinutes', Number(event.target.value))
                        }
                      />
                    </AppFormField>
                    <AppFormField className={styles.rangeField} label="导入最小时长" hint="0–1440 分钟">
                      <TextInput
                        ref={minDurationRef}
                        density="workspace" className={styles.control}
                        type="number"
                        min={0}
                        max={1_440}
                        step={1}
                        value={draft.config.minImportDurationMinutes}
                        disabled={busy}
                        aria-invalid={
                          error?.step === 2 && /最小时长/.test(error.message) ? true : undefined
                        }
                        aria-describedby={
                          error?.step === 2 ? 'media-library-create-error' : undefined
                        }
                        onChange={(event) =>
                          patchConfig('minImportDurationMinutes', Number(event.target.value))
                        }
                      />
                    </AppFormField>
                  </div>
                  <SettingsToggleList className={styles.scanSwitches}>
                    <SettingsSwitchRow
                      title="自动扫描"
                      description="按周期扫描当前库的启用目录。"
                      checked={draft.config.autoScanEnabled}
                      disabled={busy}
                      onChange={(value) => patchConfig('autoScanEnabled', value)}
                    />
                    {draft.productionType === 'studio' && (
                      <>
                        <SettingsSwitchRow
                          title="同番号自动合并资源"
                          description="扫描到同番号文件时直接加入现有影片成员。"
                          checked={draft.config.autoMergeSameCodeResources}
                          disabled={busy}
                          onChange={(value) => patchConfig('autoMergeSameCodeResources', value)}
                        />
                        <SettingsSwitchRow
                          title="清理无资源成员"
                          description="安全清理后移除当前库内不再拥有资源的影片成员。"
                          checked={draft.config.removeResourceLessMemberships}
                          disabled={busy}
                          onChange={(value) => patchConfig('removeResourceLessMemberships', value)}
                        />
                      </>
                    )}
                  </SettingsToggleList>
                  {draft.productionType === 'personal' && (
                    <>
                      <PersonalLibraryOptions draft={draft} disabled={busy} remoteMode={remoteMode} onChange={patchDraft} />
                      <PersonalDiscSwitch
                        enabled={draft.config.autoDetectPersonalDiscs ?? false}
                        disabled={busy}
                        onChange={(value) => patchConfig('autoDetectPersonalDiscs', value)}
                      />
                      <PersonalCleanupSwitch
                        enabled={draft.config.removeMissingPersonalResources}
                        disabled={busy}
                        onChange={(value) => patchConfig('removeMissingPersonalResources', value)}
                      />
                    </>
                  )}
                </AppFormSection>

                {draft.productionType === 'studio' && (
                  <AppFormSection title={configSectionTitle(Tags, '版本识别')}>
                    <EditionRecognitionSettings
                      mode="create"
                      config={draft.config}
                      disabled={busy}
                      onChangeOriginal={enabled => patchConfig('originalRecognitionEnabled', enabled)}
                      onChangeRules={rules => patchConfig('editionRecognition', rules)}
                      onChangePrefixes={prefixes => patchConfig('uncensoredPrefixes', prefixes)}
                    />
                  </AppFormSection>
                )}

                <AppFormSection
                  title={configSectionTitle(FileText, '本地元数据')}
                  hint="只在资源首次发现时读取；不会持续同步相邻文件。"
                >
                  <SettingsSwitchRow
                    title="自动导入本地 NFO"
                    description={draft.productionType === 'personal'
                      ? '扫描时读取同目录中的影片资料。'
                      : '扫描时读取影片旁的 NFO。已刮削成功的影片会自动跳过。'}
                    checked={draft.config.autoImportLocalNfo}
                    disabled={busy}
                    onChange={(value) => patchConfig('autoImportLocalNfo', value)}
                  />
                </AppFormSection>

                <AppFormSection
                  title={configSectionTitle(ListFilter, draft.productionType === 'personal' ? '列表默认值' : '刮削与列表默认值')}
                  hint="创建后仍可在媒体库设置中调整。"
                >
                  <div className={styles.fieldGrid}>
                    {draft.productionType !== 'personal' && <><AppFormField label="默认影片刮削器">
                      <SelectControl
                        value={draft.config.defaultVideoScraper ?? ''}
                        disabled={busy}
                        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                          patchConfig('defaultVideoScraper', event.target.value || null)
                        }
                      >
                        <option value="">
                          跟随全局默认
                          {defaultScraper ? `（${defaultScraper}）` : ''}
                        </option>
                        {scrapers.map((scraper) => (
                          <option key={scraper} value={scraper}>
                            {scraper}
                          </option>
                        ))}
                      </SelectControl>
                    </AppFormField></>}
                    <AppFormField label="默认排序">
                      <SelectControl
                        value={draft.config.defaultSortBy}
                        disabled={busy}
                        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                          patchConfig(
                            'defaultSortBy',
                            event.target.value as CreateMediaLibraryDraft['config']['defaultSortBy']
                          )
                        }
                      >
                        {mediaLibraryDefaultSorts(draft.productionType).map((sort) => (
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
                        value={draft.config.defaultSortDir}
                        disabled={busy}
                        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                          patchConfig(
                            'defaultSortDir',
                            event.target
                              .value as CreateMediaLibraryDraft['config']['defaultSortDir']
                          )
                        }
                      >
                        <option value="desc">降序</option>
                        <option value="asc">升序</option>
                      </SelectControl>
                    </AppFormField>
                  </div>
                  <SettingsSwitchRow
                    title="参与首页发现"
                    description="加入随机推荐与近期添加。"
                    checked={draft.config.includeInHomeDiscovery}
                    disabled={busy}
                    onChange={(value) => patchConfig('includeInHomeDiscovery', value)}
                  />
                </AppFormSection>
              </div>
            ) : null}

            {step === 3 ? (
              <div className={styles.review}>
                <dl className={styles.summaryGrid}>
                  <div className={styles.summaryItem}>
                    <dt className={styles.summaryLabel}>媒体库</dt>
                    <dd className={styles.summaryValue}>{draft.name.trim()} · {draft.productionType === 'personal' ? '个人拍摄' : '厂商制作'}</dd>
                  </div>
                  <div className={styles.summaryItem}>
                    <dt className={styles.summaryLabel}>来源目录</dt>
                    <dd className={styles.summaryValue}>
                      {draft.roots.length > 0 ? `${draft.roots.length} 个` : '暂不添加'}
                    </dd>
                  </div>
                  <div className={styles.summaryItem}>
                    <dt className={styles.summaryLabel}>自动扫描</dt>
                    <dd className={styles.summaryValue}>
                      {draft.config.autoScanEnabled
                        ? `每 ${draft.config.autoScanIntervalMinutes} 分钟`
                        : '关闭'}
                    </dd>
                  </div>
                  <div className={styles.summaryItem}>
                    <dt className={styles.summaryLabel}>首页发现</dt>
                    <dd className={styles.summaryValue}>
                      {draft.config.includeInHomeDiscovery ? '参与' : '不参与'}
                    </dd>
                  </div>
                  {draft.productionType === 'personal' ? (
                    <>
                      <div className={styles.summaryItem}>
                        <dt className={styles.summaryLabel}>自动补齐封面</dt>
                        <dd className={styles.summaryValue}>{draft.autoPersonalCover ? '开启' : '关闭'}</dd>
                      </div>
                      <div className={styles.summaryItem}>
                        <dt className={styles.summaryLabel}>自动分盘识别</dt>
                        <dd className={styles.summaryValue}>{draft.config.autoDetectPersonalDiscs ? '开启' : '关闭'}</dd>
                      </div>
                      <div className={styles.summaryItem}>
                        <dt className={styles.summaryLabel}>自动移除缺失资源</dt>
                        <dd className={styles.summaryValue}>{draft.config.removeMissingPersonalResources === false ? '关闭' : '开启'}</dd>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className={styles.summaryItem}>
                        <dt className={styles.summaryLabel}>自动判断原片是否有码</dt>
                        <dd className={styles.summaryValue}>{draft.config.originalRecognitionEnabled === false ? '关闭' : '开启'}</dd>
                      </div>
                      <div className={styles.summaryItem}>
                        <dt className={styles.summaryLabel}>自动识别文件版本</dt>
                        <dd className={styles.summaryValue}>
                          {(draft.config.editionRecognition ?? DEFAULT_EDITION_RECOGNITION).enabled ? '开启' : '关闭'}
                        </dd>
                      </div>
                    </>
                  )}
                </dl>
                <SettingsSwitchRow
                  title="创建后立即扫描"
                  description={
                    draft.roots.length > 0
                      ? '创建完成后扫描本次选择的所有目录。'
                      : '当前将创建空媒体库；添加来源目录后再开始扫描。'
                  }
                  checked={draft.scanAfterCreate && draft.roots.length > 0}
                  disabled={busy || draft.roots.length === 0}
                  onChange={(value) => patchDraft({ scanAfterCreate: value })}
                />
                <p className={styles.reviewNote}>
                  创建时会保存媒体库配置并按需写入目录标识，源文件不会被移动或删除。
                </p>
              </div>
            ) : null}
          </form>
        </div>
      </Modal>
      {remotePickerOpen && (
        <RemoteRootPicker
          networkTarget="create"
          busy={busy}
          available={catalogReadsEnabled}
          title="选择服务端来源目录"
          confirmText="选择此目录"
          onCancel={() => setRemotePickerOpen(false)}
          onAdd={(selection, displayPath, label) => {
            setRemoteRoots((current) => ({
              ...current,
              [displayPath]: { selection, label }
            }))
            patchDraft({ roots: [...new Set([...draft.roots, displayPath])] })
            setRemotePickerOpen(false)
          }}
        />
      )}
    </>
  )
}
