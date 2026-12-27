import SettingsFeedback from './SettingsFeedback'
import SettingsActionLabel from './SettingsActionLabel'
import Checkbox from '../../../../../../../packages/ui/src/Checkbox'
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { FileOutput, OctagonX } from 'lucide-react'
import type {
  NfoExportCollisionPolicy,
  NfoExportOptions,
  NfoExportPlanPreview,
  NfoExportPreferences,
  NfoExportProgressEvent,
  NfoExportReport,
  NfoExportStateEvent
} from '@shared/nfoExportTypes'
import { api } from '../../api'
import Button from '../Button'
import disclosureRow from '../DisclosureRow.module.css'
import SelectControl from '../SelectControl'
import { AppFormField } from '../FormPrimitives'
import { UI_ICON_SM } from '../iconDefaults'
import { shouldBlockNfoExportShortcut } from '@shared/nfoExportForegroundGuard'
import Modal from '../Modal'
import DialogProgress, { ProgressFile } from '../DialogProgress'
import { SettingsCard, SettingsDisclosure, SettingsStatusPill } from './SettingsPrimitives'
import styles from './NfoExportPanel.module.css'

export interface ExportModalState {
  taskId: string
  progress: NfoExportProgressEvent | null
  report: NfoExportReport | null
  terminating: boolean
  error?: string
}

export default function NfoExportPanel({
  disabled,
  onBlockingChange
}: {
  disabled: boolean
  onBlockingChange: (blocking: boolean) => void
}): JSX.Element {
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [preferenceError, setPreferenceError] = useState<string | null>(null)
  const preferenceQueue = useRef(Promise.resolve())
  const preferenceRevision = useRef(0)
  const [options, setOptions] = useState<NfoExportOptions | null>(null)
  const [draft, setDraft] = useState<NfoExportPreferences | null>(null)
  const [collisionPolicy, setCollisionPolicy] = useState<NfoExportCollisionPolicy>('skip')
  const [preview, setPreview] = useState<NfoExportPlanPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [previewChanged, setPreviewChanged] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [modal, setModal] = useState<ExportModalState | null>(null)
  const blocking = modal != null
  const previewRef = useRef<NfoExportPlanPreview | null>(null)
  const runningRef = useRef(false)
  const mountedRef = useRef(true)
  const taskIdRef = useRef<string | null>(null)
  const previewButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    let disposed = false
    setError(null)
    void api.nfoExport.getOptions().then((value) => {
      if (disposed) return
      setOptions(value)
      setDraft(value.preferences)
    }, (reason: unknown) => {
      if (!disposed) setError((reason as Error).message)
    })
    return () => { disposed = true }
  }, [loadAttempt])

  useEffect(() => {
    previewRef.current = preview
  }, [preview])

  useEffect(() => {
    const offProgress = api.nfoExport.onProgress((event) => {
      taskIdRef.current = event.taskId
      setModal((current) => current && (current.taskId === 'pending' || current.taskId === event.taskId)
        ? { ...current, taskId: event.taskId, progress: event }
        : current)
    })
    const offState = api.nfoExport.onState((event: NfoExportStateEvent) => {
      if (event.state !== 'finished') return
      runningRef.current = false
      taskIdRef.current = null
      setModal((current) => current && (current.taskId === 'pending' || current.taskId === event.taskId)
        ? { ...current, taskId: event.taskId, report: event.report, terminating: false, error: undefined }
        : current)
    })
    return () => { offProgress(); offState() }
  }, [])

  useEffect(() => () => {
    if (runningRef.current && taskIdRef.current) {
      void api.nfoExport.terminate(taskIdRef.current).catch(() => undefined)
    } else if (!runningRef.current && previewRef.current) {
      void api.nfoExport.discardPlan(previewRef.current.planId).catch(() => undefined)
    }
  }, [])

  useEffect(() => {
    onBlockingChange(blocking)
    if (!blocking || typeof document === 'undefined') return
    window.addEventListener('beforeunload', preventNfoExportUnload)
    return () => {
      window.removeEventListener('beforeunload', preventNfoExportUnload)
      onBlockingChange(false)
    }
  }, [blocking, onBlockingChange])

  const invalidatePreview = (): void => {
    if (preview) {
      void api.nfoExport.discardPlan(preview.planId).catch(() => undefined)
      setPreview(null)
      setPreviewChanged(true)
    }
  }

  const updateDraft = (patch: Partial<NfoExportPreferences>): void => {
    if (!draft) return
    const next = { ...draft, ...patch }
    invalidatePreview()
    setDraft(next)
    setError(null)
    const revision = ++preferenceRevision.current
    preferenceQueue.current = preferenceQueue.current.catch(() => {}).then(async () => {
      try {
        await api.nfoExport.updatePreferences(next)
        if (revision === preferenceRevision.current) setPreferenceError(null)
      } catch (reason) {
        if (revision === preferenceRevision.current) setPreferenceError(`未记住下次默认选项：${(reason as Error).message}。当前选择仍可用于本次预览。`)
      }
    })
  }

  const generatePlan = async (): Promise<void> => {
    if (!draft || draft.libraryIds.length === 0) {
      setError('请选择至少一个媒体库。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (preview) await api.nfoExport.discardPlan(preview.planId)
      const next = await api.nfoExport.plan({ ...draft, collisionPolicy })
      if (!mountedRef.current) {
        await api.nfoExport.discardPlan(next.planId).catch(() => undefined)
        return
      }
      setPreview(next)
      setPreviewChanged(false)
    } catch (reason) {
      setPreview(null)
      setError((reason as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const start = async (): Promise<void> => {
    if (!preview) return
    setBusy(true)
    setError(null)
    runningRef.current = true
    setModal({ taskId: 'pending', progress: null, report: null, terminating: false })
    try {
      const result = await api.nfoExport.start(preview.planId)
      taskIdRef.current = result.taskId
      if (!mountedRef.current) {
        await api.nfoExport.terminate(result.taskId).catch(() => undefined)
        return
      }
      setModal((current) => current
        ? { ...current, taskId: result.taskId }
        : { taskId: result.taskId, progress: null, report: null, terminating: false })
    } catch (reason) {
      runningRef.current = false
      taskIdRef.current = null
      setModal(null)
      setError((reason as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const terminate = async (): Promise<void> => {
    if (!modal || modal.report) return
    setModal({ ...modal, terminating: true, error: undefined })
    try {
      await api.nfoExport.terminate(modal.taskId)
    } catch (reason) {
      setModal((current) => current && !current.report
        ? { ...current, terminating: false, error: `未能停止任务：${(reason as Error).message}。请重试。` }
        : current)
    }
  }

  const closeReport = (): void => {
    if (!modal?.report) return
    setModal(null)
    setPreview(null)
    taskIdRef.current = null
    setCollisionPolicy('skip')
  }

  const runnableCount = preview
    ? preview.summary.createCount + preview.summary.replaceCount
    : 0
  const selectedProfile = options?.profiles.find((profile) => profile.id === draft?.profileId)
  const selectedExtras = [draft?.includeSamples ? '样张备份' : '', draft?.includeActorAvatars ? '演员头像' : ''].filter(Boolean)
  const unverifiedAvatars = draft?.includeActorAvatars
    && draft.profileId !== 'portable-v1' && draft.profileId !== 'emby-kodi-conservative'

  return (
    <>
      <SettingsCard
        className={styles.root}
        title="导出影片资料（NFO）"
        hint="将影片资料、自定义标签和所选图片保存到视频旁。更新已有 NFO 时请选择「覆盖同名文件」并重新预览。"
        actions={<SettingsStatusPill status={preview ? 'info' : 'muted'}>{preview ? '已预览' : previewChanged ? '待重新预览' : '待预览'}</SettingsStatusPill>}
      >
        {!options || !draft ? (
          <div>
            <p className={error ? styles.error : styles.muted} role={error ? 'alert' : undefined}>{error || '正在读取媒体库与兼容格式…'}</p>
            {error ? <Button size="sm" onClick={() => setLoadAttempt((value) => value + 1)}>重新读取</Button> : null}
          </div>
        ) : (
          <div className={styles.form} aria-busy={busy}>
            <p className={styles.muted}>一次性导出，不自动同步。</p>
            {preferenceError ? <p className={styles.error} role="status">{preferenceError}</p> : null}
            <fieldset className={styles.fieldset} disabled={disabled || busy}>
              <legend className={styles.fieldLabel}>媒体库</legend>
              <div className={styles.libraryGrid}>
                {options.libraries.length === 0 ? <span className={styles.muted}>暂无可用媒体库</span> : null}
                {options.libraries.map((library) => (
                  <label key={library.id} className={styles.checkRow}>
                    <Checkbox
                      checked={draft.libraryIds.includes(library.id)}
                      onChange={(event) => updateDraft({
                        libraryIds: event.target.checked
                          ? [...draft.libraryIds, library.id]
                          : draft.libraryIds.filter((id) => id !== library.id)
                      })}
                    />
                    <span>{library.name}</span>
                  </label>
                ))}
              </div>
              {draft.libraryIds.length === 0 ? <p className={styles.muted}>先选择要导出的媒体库。</p> : null}
            </fieldset>

            <div className={styles.optionGrid}>
              <AppFormField label="目标软件" hint={selectedProfile?.warning || (draft.profileId === 'portable-v1' ? '不确定时可先选通用 / Kodi，具体支持范围见导出说明。' : selectedProfile?.description)}>
                <SelectControl
                  aria-label="目标软件"
                  value={draft.profileId}
                  disabled={disabled || busy}
                  onChange={(event) => updateDraft({ profileId: event.target.value as NfoExportPreferences['profileId'] })}
                >
                  {options.profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
                </SelectControl>
              </AppFormField>
              <AppFormField label="已有文件" hint={collisionPolicy === 'replace' ? '仅覆盖预览中列出的同名文件，请先核对数量与明细。' : '保留视频旁已有的资料和图片，只补充缺少的文件。'}>
                <SelectControl
                  aria-label="已有文件"
                  value={collisionPolicy}
                  disabled={disabled || busy}
                  onChange={(event) => {
                    invalidatePreview()
                    setCollisionPolicy(event.target.value as NfoExportCollisionPolicy)
                  }}
                >
                  <option value="skip">保留已有文件（推荐）</option>
                  <option value="replace">覆盖同名文件</option>
                </SelectControl>
              </AppFormField>
            </div>

            <fieldset className={styles.fieldset} disabled={disabled || busy}>
              <legend className={styles.fieldLabel}>导出内容</legend>
              <p className={styles.requiredContent}>影片资料（NFO）始终导出<span className={styles.muted}> · 包含演员名单</span></p>
              <div className={styles.toggles}>
                {([
                  ['includeCover', '影片封面'],
                  ['includeFanart', '详情背景']
                ] as const).map(([key, label]) => (
                  <label key={key} className={styles.checkRow}>
                    <Checkbox
                      checked={draft[key]}
                      onChange={(event) => updateDraft({ [key]: event.target.checked })}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <SettingsDisclosure title={<>更多图片<span className={styles.disclosureHint}> · {selectedExtras.length ? `已选${selectedExtras.join('、')}` : '可选附件'}</span></>}>
              <fieldset className={styles.extraOptions} aria-label="更多图片" disabled={disabled || busy}>
                {([
                  ['includeSamples', '样张备份', '供 Javdex 备份、迁移和回读，不作为播放器画廊。'],
                  ['includeActorAvatars', '演员头像', '供 Javdex 回读及 Kodi / Emby 本地头像使用。']
                ] as const).map(([key, label, hint]) => (
                  <label key={key} className={styles.checkRow}>
                    <Checkbox checked={draft[key]} onChange={(event) => updateDraft({ [key]: event.target.checked })} />
                    <span>{label}<small className={styles.optionHint}>{hint}</small></span>
                  </label>
                ))}
              </fieldset>
            </SettingsDisclosure>
            {unverifiedAvatars ? <p className={styles.muted}>当前目标软件的本地演员头像兼容性尚未验证；头像仍可供 Javdex 回读。</p> : null}
            <SettingsDisclosure title="导出说明与文件示例">
              <div className={styles.helpContent}>
                <p>{selectedProfile?.description}</p>
                <p>封面：横版保留原图，并从右侧裁剪 2:3 竖版海报；竖版只导出海报。详情背景使用已有背景图片。</p>
                <p>样张单独保存到 javdex-samples；头像保存到 .actors。不同播放器支持的字段和图片可能不同。</p>
                <p>文件示例（以 JPG 图片为例，实际名称见预览）：</p>
                <ul>
                  <li>影片资料：ABC-001.nfo</li>
                  <li>竖版海报：{draft.profileId === 'infuse-current' ? 'ABC-001.jpg' : 'ABC-001-poster.jpg'}；横版原图：ABC-001-landscape.jpg</li>
                  <li>详情背景：ABC-001-fanart.jpg</li>
                  <li>样张备份：javdex-samples/ABC-001-001.jpg；演员头像：.actors/演员名.jpg</li>
                </ul>
                <p>文件保存在本地视频或 STRM 文件旁；没有这些本地文件的资源会跳过。源视频不会被移动或修改。</p>
              </div>
            </SettingsDisclosure>

            {preview ? <PlanPreview key={preview.planId} preview={preview} /> : null}

            <footer className={styles.footer}>
              <SettingsFeedback error={Boolean(error)} detail={error} message={error || (previewChanged ? '设置已更改，请重新预览。' : preview ? runnableCount > 0 ? '核对预览后开始导出。' : '调整选项后可重新预览。' : '先预览文件和数量，再开始导出。')} />
              <div className={styles.actions}>
                <Button ref={previewButtonRef} className={styles.actionButton} variant={preview ? 'default' : 'primary'} size="sm" disabled={disabled || busy || draft.libraryIds.length === 0} onClick={() => void generatePlan()}>
                  <FileOutput {...UI_ICON_SM} aria-hidden />
                  <SettingsActionLabel reserve="正在预览…">{busy && !modal ? '正在预览…' : preview ? '重新预览' : '预览导出'}</SettingsActionLabel>
                </Button>
                {preview ? (
                  <Button className={styles.actionButton} variant="primary" size="sm" disabled={disabled || busy || runnableCount === 0} onClick={() => void start()}>
                    {runnableCount > 0 ? `导出 ${runnableCount} 个文件` : '暂无可导出文件'}
                  </Button>
                ) : null}
              </div>
            </footer>
          </div>
        )}
      </SettingsCard>
      {modal && typeof document !== 'undefined'
        ? createPortal(
            <ExportProgressModal modal={modal} fileCount={preview?.summary.fileCount} onTerminate={terminate} onClose={closeReport} returnFocusRef={previewButtonRef} />,
            document.body
          )
        : null}
    </>
  )
}

export function preventNfoExportUnload(event: BeforeUnloadEvent): void {
  event.preventDefault()
  event.returnValue = ''
}

const fileKindLabels = {
  nfo: 'NFO', cover: '竖版海报', landscape: '横版封面', fanart: '详情背景', sample: '样张备份', 'actor-avatar': '演员头像'
} satisfies Record<NfoExportPlanPreview['files'][number]['kind'], string>

const actionLabels = {
  create: '新建', replace: '覆盖', 'skip-existing': '跳过已有', conflict: '冲突', unavailable: '不可用'
} satisfies Record<NfoExportPlanPreview['files'][number]['action'], string>

const dispositionLabels = {
  written: '已写入', 'skipped-existing': '已跳过', 'stale-plan': '预览已过期',
  conflict: '冲突', failed: '失败', cancelled: '已取消', unavailable: '不可用'
} satisfies Record<NfoExportReport['items'][number]['disposition'], string>

/** Keep large export lists unmounted until opened, and render at most one page. */
function ExportDetails({ title, count, report = false, children }: {
  title: string
  count: number
  report?: boolean
  children: (start: number, end: number) => ReactNode
}): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(0)
  const pageSize = 50
  const start = page * pageSize
  const end = Math.min(start + pageSize, count)
  const scrollRef = useRef<HTMLDivElement>(null)
  const changePage = (next: number): void => {
    setPage(next)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }
  const rows = (report || open) && (
    <>
      <div ref={scrollRef} className={styles.fileTable} role="region" aria-label={title} tabIndex={0}>
        {children(start, end)}
      </div>
      {count > pageSize && (
        <div className={styles.pagination}>
          <span aria-live="polite">{start + 1}–{end} / {count} 条</span>
          <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => changePage(page - 1)}>上一页</Button>
          <Button size="sm" variant="ghost" disabled={end >= count} onClick={() => changePage(page + 1)}>下一页</Button>
        </div>
      )}
    </>
  )
  if (report) return count ? <div className={styles.reportRows}>{rows}</div> : null
  return (
    <details className={styles.fileList} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={`${disclosureRow.trigger} ${styles.fileSummary}`}>{title}</summary>
      {rows}
    </details>
  )
}

export function PlanPreview({ preview }: { preview: NfoExportPlanPreview }): JSX.Element {
  const summary = preview.summary
  const writableCount = summary.createCount + summary.replaceCount
  const writingKinds = new Map<NfoExportPlanPreview['files'][number]['kind'], number>()
  for (const file of preview.files) {
    if (file.action === 'create' || file.action === 'replace') {
      writingKinds.set(file.kind, (writingKinds.get(file.kind) || 0) + 1)
    }
  }
  const allPreserved = summary.skipCount > 0 && summary.skipCount === summary.fileCount
    && summary.skippedNoAnchorCount === 0
  return (
    <section className={styles.preview} aria-label="NFO 导出计划预览">
      <div className={styles.previewHeading}>
        <strong className={styles.previewTotal}>{summary.videoCount} 部影片 · {writableCount > 0 ? `将写入 ${writableCount} 个文件` : allPreserved ? '无需写入' : '暂无可写入文件'}</strong>
        {writableCount > 0 ? <span className={styles.muted}>约 {formatBytes(summary.estimatedBytes)}</span> : null}
      </div>
      <div className={styles.summaryStats}>
        {[
          ['新建', summary.createCount],
          ['覆盖', summary.replaceCount], ['保留已有', summary.skipCount]
        ].filter(([, value]) => Number(value) > 0).map(([label, value]) => (
          <span key={label}>{label} <strong>{value}</strong></span>
        ))}
      </div>
      {writableCount > 0 ? (
        <p className={styles.muted} aria-label="本次写入组成">本次写入：{Array.from(writingKinds, ([kind, count]) => `${kind === 'nfo' ? '影片资料' : fileKindLabels[kind]} ${count}`).join(' · ')}</p>
      ) : (
        <p className={styles.muted}>{allPreserved
          ? '已有文件已保留。如需更新资料或海报，请选择“覆盖同名文件”后重新预览。'
          : '请查看下方提示，确认资源有本地文件且所需资料可用。'}</p>
      )}
      <p className={styles.muted}>位置：各影片的本地视频或 STRM 文件所在文件夹。</p>
      {summary.conflictCount > 0 || summary.unavailableCount > 0 || summary.skippedNoAnchorCount > 0 ? (
        <div className={styles.summaryStats}>
          {summary.conflictCount > 0 ? <span className={styles.warning}>冲突 {summary.conflictCount} 个文件</span> : null}
          {summary.unavailableCount > 0 ? <span className={styles.warning}>不可用 {summary.unavailableCount} 个文件</span> : null}
          {summary.skippedNoAnchorCount > 0 ? <span>无本地视频或 STRM 文件，跳过 {summary.skippedNoAnchorCount} 个资源</span> : null}
        </div>
      ) : null}
      {preview.warnings.length > 0 ? (
        <ExportDetails title={`导出提示 · ${preview.warnings.length} 条`} count={preview.warnings.length}>
          {(start, end) => (
            <ul className={styles.warningList}>
              {preview.warnings.slice(start, end).map((warning, index) => <li key={start + index}>{warning}</li>)}
            </ul>
          )}
        </ExportDetails>
      ) : null}
      <ExportDetails title={`文件明细 · ${preview.files.length} 个`} count={preview.files.length}>
        {(start, end) => <>
          <p className={styles.detailCaption}>{summary.resourceCount} 个资源 · 共 {summary.fileCount} 个文件（含保留及无法写入的文件）</p>
          {preview.files.slice(start, end).map((file) => (
          <div key={file.id} className={styles.fileRow}>
            <span className={styles.fileName}>{file.displayName}{file.warning ? ` — ${file.warning}` : ''}</span>
            <span className={styles.fileMeta}>{fileKindLabels[file.kind]}</span>
            <strong className={styles.fileDisposition} data-action={file.action}>{actionLabels[file.action]}</strong>
          </div>
          ))}
        </>}
      </ExportDetails>
    </section>
  )
}

export function ExportProgressModal({
  modal,
  onTerminate,
  onClose,
  returnFocusRef,
  fileCount
}: {
  modal: ExportModalState
  fileCount?: number
  onTerminate: () => Promise<void>
  onClose: () => void
  returnFocusRef?: RefObject<HTMLElement | null>
}): JSX.Element {
  const progress = modal.progress
  const report = modal.report
  const reportTitle = report
    ? report.terminated ? '已停止导出'
      : report.writtenCount === 0 ? '未写入文件'
        : report.failedCount > 0 ? '部分导出完成' : '导出完成'
    : '正在导出影片资料'
  const percent = progress?.total ? Math.round((progress.completed / progress.total) * 100) : 0
  const hint = !report ? '导出期间请保持应用打开，其它操作暂时锁定。'
    : report.terminated ? '已写入的文件保留，其余文件未继续写入。'
      : report.failedCount > 0 ? '部分文件未能写入，请查看下方原因。'
        : report.writtenCount === 0 ? '没有新增或覆盖文件，请查看逐项结果。'
          : '影片资料和所选图片已保存到对应文件夹。'
  // The plan is known at launch. Keep the heading and actions stationary across phases.
  const longReport = (fileCount ?? report?.items.length ?? 0) > 4
  return (
    <Modal
      title={reportTitle}
      hint={hint}
      size="lg"
      layout={longReport ? 'picker' : 'compact-form'}
      bodyClassName={styles.taskBody}
      returnFocusRef={returnFocusRef}
      blockShortcut={shouldBlockNfoExportShortcut}
      dismissible={false}
      onCancel={onClose}
      actions={report ? (
        <Button variant="primary" onClick={onClose}>完成</Button>
      ) : (
        <Button variant="danger" disabled={modal.terminating || modal.taskId === 'pending'} onClick={() => void onTerminate()}>
          <OctagonX {...UI_ICON_SM} aria-hidden />
          <SettingsActionLabel reserve="正在停止…">{modal.terminating ? '正在停止…' : modal.error ? '重试停止' : '停止导出'}</SettingsActionLabel>
        </Button>
      )}
    >
      {report ? (
        <>
          <div className={styles.reportSummary}>
            <span>写入 <strong>{report.writtenCount}</strong></span>
            <span>跳过 / 未执行 <strong>{report.skippedCount}</strong></span>
            <span>未能写入 <strong>{report.failedCount}</strong></span>
          </div>
          <ExportDetails title={`逐项结果 · ${report.items.length} 个`} count={report.items.length} report>
            {(start, end) => report.items.slice(start, end).map((item) => (
              <div key={item.id} className={styles.fileRow}>
                <span className={styles.fileName}>{item.displayName}{item.message ? ` — ${item.message}` : ''}</span>
                <span className={styles.fileMeta}>{fileKindLabels[item.kind]}</span>
                <strong className={styles.fileDisposition} data-action={item.disposition}>{dispositionLabels[item.disposition]}</strong>
              </div>
            ))}
          </ExportDetails>
          {report.writtenCount > 0 ? <p className={styles.muted}>可前往目标软件刷新本地资料或图片，让导出内容生效。</p> : null}
        </>
      ) : (
        <>
          <DialogProgress label="影片资料导出进度" current={progress?.completed ?? 0} total={progress?.total ?? 0}>
            <ProgressFile name={progress?.current?.displayName || '准备写入…'} />
            <strong>{progress?.completed || 0} / {progress?.total || 0} · {percent}%</strong>
          </DialogProgress>
          <SettingsFeedback message={modal.error || (modal.terminating ? '正在停止导出…' : '可停止导出，已写入的文件会保留。')} error={Boolean(modal.error)} detail={modal.error} />
        </>
      )}
    </Modal>
  )
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`
  return `${(value / 1024 / 1024).toFixed(1)} MiB`
}
