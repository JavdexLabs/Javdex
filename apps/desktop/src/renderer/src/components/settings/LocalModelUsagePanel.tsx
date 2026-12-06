import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { AudioLines, Circle, Languages, Mic } from 'lucide-react'
import { UI_ICON_SM } from '../iconDefaults'
import { LOCAL_RECOGNITION_MODEL_IDS, LOCAL_TRANSLATION_MODEL_IDS, type LocalModelId, type LocalModelRef, type LocalModelSnapshot, type LocalModelUsage, type LocalModelVariantView, type LocalRecognitionModelId, type LocalTranslationModelId } from '@shared/desktop/localModels'
import Button from '../Button'
import SelectControl from '../SelectControl'
import SettingsFormActions from './SettingsFormActions'
import { SettingsSaveDetailsScope, SettingsSaveDetailsSlot } from './SettingsSaveDetailsScope'
import SettingsFeedback from './SettingsFeedback'
import { useLocalModels } from './useLocalModels'
import { useSettingsDraft } from '../../settings/useSettingsDraft'
import { useSettingsFormGuard } from '../../settings/SettingsLeaveGuard'
import { localModelFilesLocation, preservesModelUsageDraft, settingsPath } from '../../settings/settingsRoutes'
import styles from './ModelUsagePanel.module.css'

function modelStatus(variant: LocalModelVariantView | undefined): string {
  if (variant?.ready) return '已就绪'
  if (variant?.readiness === 'unsupported') return '当前平台不支持运行'
  if (variant?.readiness === 'missing-runtime' || variant?.runtimeReady === false) return '缺运行环境'
  return '缺模型文件'
}

function ModelBinding({ title, state, value, models, disabled, inline = false, stage, onChange }: {
  title: string
  state: LocalModelSnapshot
  value: LocalModelRef
  models: readonly LocalModelId[]
  disabled: boolean
  inline?: boolean
  stage?: 'recognition' | 'translation'
  onChange: (value: LocalModelRef) => void
}): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const family = state.models.find(model => model.id === value.model)
  const variant = family?.variants.find(item => item.id === value.variant)
  const unavailableHaas = !family && value.model === 'haas-ja-v1.0'
  const status = unavailableHaas ? '仅支持 Windows x64' : modelStatus(variant)
  const openFiles = (): void => {
    navigate(localModelFilesLocation(location.search, value.model, value.variant, stage ? 'ai-subtitles' : 'text-translation'))
  }
  const StageIcon = stage === 'recognition' ? Mic : Languages
  const statusLabel = <span className={`${styles.bindingStatusLabel} ${stage ? styles.stageStatusLabel : ''}`} data-ready={variant?.ready === true}>
    {stage ? <Circle className={styles.stageStatusIcon} size={6} fill="currentColor" aria-hidden="true" /> : null}
    {status}
  </span>
  return <div className={stage ? styles.stageBinding : inline ? styles.inlineBinding : styles.binding}
    role={stage ? 'group' : undefined} aria-label={stage ? title : undefined}>
    {stage ? <header className={styles.stageHeader}>
      <h4 className={styles.stageTitle}><StageIcon className={styles.stageTitleIcon} {...UI_ICON_SM} aria-hidden="true" />{title}</h4>
      <div className={styles.stageStatus} role="status">{statusLabel}</div>
    </header> : null}
    <label className={styles.field}>
      <span>{stage ? '模型' : title}</span>
      <SelectControl aria-label={`${title}模型`} value={value.model} disabled={disabled} onChange={event => {
        const model = state.models.find(item => item.id === event.target.value)!
        const recommended = model.variants.find(item => item.recommended)?.id
        onChange({ model: model.id, variant: stage === 'recognition' ? model.selectedVariant : recommended ?? model.selectedVariant })
      }}>
        {unavailableHaas && <option value={value.model} disabled>Haas-ja-v1.0</option>}
        {state.models.filter(model => models.includes(model.id)).map(model => <option key={model.id} value={model.id}>{model.name}{model.obsolete ? '（过时）' : ''}</option>)}
      </SelectControl>
    </label>
    <label className={styles.field}>
      <span>精度与发布者</span>
      <SelectControl aria-label={`${title}精度与发布者`} value={value.variant} disabled={disabled} onChange={event => onChange({ ...value, variant: event.target.value })}>
        {family?.variants.map(item => <option key={item.id} value={item.id}>
          {item.precision} · {item.publisher}{!item.installed ? ' · 未下载' : item.readiness === 'unsupported' ? ' · 当前平台不支持运行' : !item.ready ? ' · 待修复' : ''}
        </option>)}
      </SelectControl>
    </label>
    <div className={stage ? styles.stageActions : `${styles.bindingStatus} ${inline ? styles.inlineBindingStatus : ''}`}
      >
      {!stage && !disabled && !variant?.ready ? statusLabel : null}
      <Button size="sm" disabled={disabled || unavailableHaas} onClick={openFiles}>
        {status === '缺运行环境' ? '查看安装要求' : variant?.installed ? '管理文件' : '前往下载'}
      </Button>
    </div>
  </div>
}

function SubtitleUsage({ state, busy, execute, operationError }: {
  state: LocalModelSnapshot
  busy: boolean
  execute: ReturnType<typeof useLocalModels>['execute']
  operationError: string | null
}): JSX.Element {
  const form = useSettingsDraft({ subtitleRecognition: state.usage.subtitleRecognition, subtitleTranslation: state.usage.subtitleTranslation })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async (): Promise<boolean> => {
    setSaving(true); setError(null)
    try {
      const ok = await execute({ action: 'usage', expectedRevision: state.revision, usage: { ...state.usage, ...form.draft } })
      if (ok) form.accept(form.draft)
      else setError('字幕模型未保存，请检查模型状态后重试。')
      return ok
    } finally { setSaving(false) }
  }
  useSettingsFormGuard({ label: 'AI 字幕模型', dirty: form.dirty, busy: saving, save,
    discard: form.reset, preserveOnNavigate: preservesModelUsageDraft })
  const asrReady = state.models.find(m => m.id === form.draft.subtitleRecognition.model)?.variants.find(v => v.id === form.draft.subtitleRecognition.variant)?.ready === true
  const transReady = state.models.find(m => m.id === form.draft.subtitleTranslation.model)?.variants.find(v => v.id === form.draft.subtitleTranslation.variant)?.ready === true
  const subtitleReady = asrReady && transReady
  return <section id="ai-subtitles" className={`${styles.assignmentCard} ${styles.subtitleCard}`}><SettingsSaveDetailsScope>
    <header className={styles.cardHeader}>
      <div className={styles.cardHeaderMain}>
        <span className={styles.cardIcon}>
          <AudioLines {...UI_ICON_SM} />
        </span>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h3 className={styles.sectionTitle}>AI 字幕</h3>
            <span
              className={`${styles.statusBadge} ${subtitleReady ? styles.statusBadgeReady : styles.statusBadgeWarning}`}
            >
              {subtitleReady ? '已就绪' : !asrReady ? '待准备语音识别' : '待准备字幕翻译'}
            </span>
          </div>
          <p className={styles.sectionHint}>日语识别 → 中文翻译 · 两个阶段均在本机离线运行，保存后用于新任务。</p>
        </div>
      </div>
      <SettingsFormActions placement="header" dirty={form.dirty} saving={saving} disabled={busy}
        conflict={form.conflict} error={error ? operationError ?? error : null} onSave={() => void save()} onCancel={() => { form.reset(); setError(null) }} />
    </header>
    <SettingsSaveDetailsSlot />
    <div className={styles.subtitleGrid}>
      <ModelBinding title="语音识别" stage="recognition" state={state} models={LOCAL_RECOGNITION_MODEL_IDS} value={form.draft.subtitleRecognition}
        disabled={saving} onChange={value => form.setDraft(current => ({ ...current, subtitleRecognition: { ...value, model: value.model as LocalRecognitionModelId } }))} />
      <ModelBinding title="字幕翻译" stage="translation" state={state} models={LOCAL_TRANSLATION_MODEL_IDS} value={form.draft.subtitleTranslation}
        disabled={saving} onChange={value => form.setDraft(current => ({ ...current, subtitleTranslation: { ...value, model: value.model as LocalTranslationModelId } }))} />
    </div>
  </SettingsSaveDetailsScope></section>
}

function TextUsage({ state, busy, execute, operationError, appDefaultReady }: {
  state: LocalModelSnapshot
  busy: boolean
  execute: ReturnType<typeof useLocalModels>['execute']
  operationError: string | null
  appDefaultReady: boolean
}): JSX.Element {
  const form = useSettingsDraft(state.usage.textTranslation)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const local = form.draft.mode === 'local'
  const save = async (): Promise<boolean> => {
    setSaving(true); setError(null)
    try {
      const usage: LocalModelUsage = { ...state.usage, textTranslation: form.draft }
      const ok = await execute({ action: 'usage', expectedRevision: state.revision, usage })
      if (ok) form.accept(form.draft)
      else setError('文本翻译模型未保存，请检查模型状态后重试。')
      return ok
    } finally { setSaving(false) }
  }
  useSettingsFormGuard({ label: '文本翻译模型', dirty: form.dirty, busy: saving, save,
    discard: form.reset, preserveOnNavigate: preservesModelUsageDraft })
  const textLocalReady = state.models.find(m => m.id === form.draft.model)?.variants.find(v => v.id === form.draft.variant)?.ready === true
  const textReady = form.draft.mode === 'app-default' ? appDefaultReady : textLocalReady
  return <section id="text-translation" className={styles.assignmentCard}><SettingsSaveDetailsScope>
    <header className={styles.cardHeader}>
      <div className={styles.cardHeaderMain}>
        <span className={styles.cardIcon}>
          <Languages {...UI_ICON_SM} />
        </span>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h3 className={styles.sectionTitle}>文本翻译</h3>
            <span
              className={`${styles.statusBadge} ${textReady ? styles.statusBadgeReady : styles.statusBadgeWarning}`}
            >
              {textReady ? '已就绪' : form.draft.mode === 'app-default' ? '默认模型未就绪' : '待准备本地模型'}
            </span>
          </div>
          <p className={styles.sectionHint}>影片标题与简介翻译；与字幕翻译分别设置。</p>
        </div>
      </div>
      <SettingsFormActions placement="header" dirty={form.dirty} saving={saving} disabled={busy}
        conflict={form.conflict} error={error ? operationError ?? error : null} onSave={() => void save()} onCancel={() => { form.reset(); setError(null) }} />
    </header>
    <SettingsSaveDetailsSlot />
    <div className={styles.textBinding}>
    <label className={styles.field}>
      <span>模型来源</span>
      <SelectControl aria-label="文本翻译模型来源" value={form.draft.mode} disabled={saving} onChange={event => form.setDraft(current => ({ ...current, mode: event.target.value as typeof current.mode }))}>
        <option value="app-default">继承应用默认模型</option><option value="local">使用本地模型</option>
      </SelectControl>
    </label>
      <ModelBinding title="本地文本" inline state={state} models={LOCAL_TRANSLATION_MODEL_IDS}
        value={form.draft} disabled={!local || saving} onChange={value => form.setDraft(current => ({ ...current, ...value, model: value.model as LocalTranslationModelId }))} />
    </div>
  </SettingsSaveDetailsScope></section>
}

export default function LocalModelUsagePanel({ layoutReady = true, appDefaultReady = false }: { layoutReady?: boolean; appDefaultReady?: boolean }): JSX.Element {
  const { state, busy, execute, error } = useLocalModels()
  const location = useLocation()
  const anchor = useRef<HTMLDivElement>(null)
  const loaded = state !== null
  useEffect(() => {
    if (loaded && layoutReady && location.pathname === settingsPath('models', 'usage') && ['#ai-subtitles', '#text-translation'].includes(location.hash)) {
      const target = anchor.current?.querySelector<HTMLElement>(location.hash)
      const scroller = target?.closest<HTMLElement>('[data-settings-scroll-region]')
      if (target && scroller) scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    }
  }, [location.pathname, location.hash, loaded, layoutReady])
  return <div className={styles.stack} ref={anchor}>
    {state?.configurationError ? <section className={styles.assignmentCard}>
      <header className={styles.cardHeader}>
        <div><h3 className={styles.sectionTitle}>用途配置需要修复</h3><p className={styles.sectionHint}>暂用推荐模型与精度。恢复后可重新选择，已下载文件和保存位置保留。</p></div>
        <Button size="sm" busy={busy} disabled={busy || state.operation !== null} onClick={() => void execute({
          action: 'usage', expectedRevision: state.revision, usage: state.usage
        })}>恢复用途配置</Button>
      </header>
      <SettingsFeedback error message="模型用途配置无法读取" detail={error ?? state.configurationError} />
    </section> : null}
    {state ? <><TextUsage state={state} busy={busy || state.operation !== null} execute={execute} operationError={error} appDefaultReady={appDefaultReady} /><SubtitleUsage state={state} busy={busy || state.operation !== null} execute={execute} operationError={error} /></>
      : <section className={styles.assignmentCard} role="status">{error ?? '正在读取本地模型用途配置…'}</section>}
  </div>
}
