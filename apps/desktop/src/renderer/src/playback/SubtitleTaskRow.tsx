import { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Captions, Check, ChevronDown, ChevronUp, CircleAlert, Ellipsis, Pause, Play } from 'lucide-react'
import type { SubtitleTaskCommand, SubtitleTaskStatus, SubtitleTaskView } from '@shared/desktop/subtitleTasks'
import Button from '../components/Button'
import ConfirmModal from '../components/ConfirmModal'
import IconButton from '../components/IconButton'
import FloatingLayer from '../components/FloatingLayer'
import { DetailMenuItem, DetailMenuSeparator } from '../components/DetailMenu'
import { subtitleCoverage, subtitleNeedsAttention, subtitleProgress } from '../tasks/taskCenterState'
import { playbackTime } from './playbackTime'
import styles from './SubtitleTasks.module.css'

type ConflictResolution = Extract<SubtitleTaskCommand, { action: 'resolve-conflict' }>
type TaskAction = Exclude<Extract<SubtitleTaskCommand, { id: string }>, ConflictResolution>['action']

const labels: Record<SubtitleTaskStatus, string> = {
  queued: '排队中', running: '生成中', paused: '已暂停', failed: '需处理', saving: '保存中',
  'awaiting-save': '待保存', partial: '有缺段', completed: '已保存'
}

function taskName(job: SubtitleTaskView): string {
  const title = job.title.trim()
  if (title && title !== '影片播放') return title
  return job.outputName?.replace(/\.(?:zh-ja|ja)\.ai\.(?:ass|srt)$/i, '').replace(/\.(?:ass|srt)$/i, '') || `影片资源 ${job.target.resourceId}`
}

function progressLabel(job: SubtitleTaskView): string {
  if (job.status === 'completed') return '生成完成'
  if (job.status === 'queued') return '等待执行'
  if (job.audioWarning || job.recovery) return job.output === 'bilingual' ? '双语覆盖' : '字幕覆盖'
  return '生成进度'
}

function progressHint(job: SubtitleTaskView): string {
  if (job.skippedExisting) return '已保留原字幕'
  if (job.status === 'completed' || job.status === 'partial') return job.outputName ? '字幕文件已保存' : '可另存本次结果'
  if (job.recovery) {
    const { checked, total, pending, repairing } = job.recovery
    return repairing ? `正在补齐 · 剩余 ${pending} 段` : `已处理 ${checked}/${total} 段 · 待补 ${pending} 段`
  }
  return job.output === 'bilingual' ? `已译 ${playbackTime(job.translatedSeconds)}` : `已识别 ${playbackTime(job.recognizedSeconds)}`
}

export default function SubtitleTaskRow({ job, busy, error, execute }: {
  job: SubtitleTaskView; busy: boolean; error?: string
  execute(command: SubtitleTaskCommand): Promise<boolean>
}): JSX.Element {
  const name = taskName(job), detailId = useId(), menuId = useId()
  const [expanded, setExpanded] = useState(false), [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState<'remove' | 'delete-output' | null>(null)
  const [resolution, setResolution] = useState<ConflictResolution | null>(null)
  const conflict = job.status === 'awaiting-save' ? job.saveConflict : undefined
  const menuButton = useRef<HTMLButtonElement>(null), firstMenuItem = useRef<HTMLButtonElement>(null)
  const attention = subtitleNeedsAttention(job)
  const accepted = job.status === 'completed' && !!job.audioWarning
  const feedback = error || job.error || (!accepted && job.audioWarning)
  const statusTone = attention ? 'warning' : job.status === 'completed' ? 'success' : ['running', 'saving'].includes(job.status) ? 'accent' : 'neutral'
  const progress = subtitleProgress(job)
  const saved = job.status === 'completed' || job.status === 'partial'
  const canExport = saved || job.status === 'awaiting-save'
  const replaced = saved && !job.outputName && !job.skippedExisting
  const coverage = accepted ? subtitleCoverage(job) : null
  const canRemove = job.status !== 'saving'
  const primary = job.status === 'partial' ? { action: 'resume', label: '补齐', icon: <Play size={14} /> }
    : ['paused', 'failed'].includes(job.status) ? { action: 'resume', label: '继续', icon: <Play size={14} /> }
    : ['queued', 'running'].includes(job.status) ? { action: 'pause', label: '暂停', icon: <Pause size={14} /> }
      : job.status === 'awaiting-save' && !conflict ? { action: 'retry-save', label: '重试保存', icon: null }
        : null
  const command = (action: TaskAction): void => {
    setMenu(false)
    void execute({ action, id: job.id })
  }
  const requestRemoval = (action: 'remove' | 'delete-output'): void => { setMenu(false); setConfirm(action) }
  const requestResolution = (decision: ConflictResolution['decision']): void => {
    if (conflict) setResolution({ action: 'resolve-conflict', id: job.id, decision, revision: conflict.revision })
  }
  return <section className={styles.row} aria-label={name} data-status={job.status}>
    <div className={styles.rowMain}>
      <div className={styles.identity}>
        <span className={styles.fileIcon}><Captions size={20} /></span>
        <div className={styles.identityText}>
          <h2 className={styles.name} title={name}>{name}</h2>
          <p className={styles.meta}>{job.output === 'bilingual' ? '日中双语' : '日语'}<span>·</span>音轨 {job.audioIndex + 1}<span>·</span>{playbackTime(job.duration)}</p>
        </div>
      </div>
      <div className={styles.progressColumn}>
        <div className={styles.progressLabel}><span>{progressLabel(job)}</span><span>{progress == null ? '—' : `${progress}%`}</span></div>
        {progress != null && <progress className={styles.progress} max={100} value={progress} aria-label={`${name}生成进度`} />}
        <p className={styles.progressHint}>{progressHint(job)}</p>
      </div>
      <span className={styles.status} data-tone={statusTone}>
        {attention ? <CircleAlert size={13} /> : job.status === 'completed' ? <Check size={13} /> : <span className={styles.dot} />}{job.skippedExisting ? '已跳过' : conflict ? '待确认' : replaced ? '已替换' : accepted ? '已完成' : labels[job.status]}
      </span>
      <div className={styles.actions}>
        {primary ? <Button size="sm" disabled={busy} onClick={() => command(primary.action as 'resume' | 'pause' | 'retry-save')}>{primary.icon}{primary.label}</Button>
          : <Button size="sm" variant="ghost" aria-expanded={expanded} aria-controls={detailId} onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '详情'}</Button>}
        <IconButton size="sm" icon={<Ellipsis size={17} />} label={`${name}更多操作`} ref={menuButton} disabled={busy}
          aria-haspopup="menu" aria-expanded={menu} aria-controls={menu ? menuId : undefined} onClick={() => setMenu(!menu)} />
        <FloatingLayer open={menu} anchorRef={menuButton} initialFocusRef={firstMenuItem} side="bottom" align="end" id={menuId} onClose={() => setMenu(false)}>
          <div className={styles.menu} role="menu" aria-label={`${name}操作`} onKeyDown={event => {
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault()
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
              items[next]?.focus()
            }
            if (event.key === 'Tab') setMenu(false)
          }}>
            <DetailMenuItem ref={firstMenuItem} onClick={() => { setMenu(false); setExpanded(!expanded) }}>{expanded ? '收起详情' : '查看详情'}</DetailMenuItem>
            {job.audioWarning && job.status !== 'partial' && <DetailMenuItem disabled={busy} onClick={() => command('resume')}>重试缺失片段</DetailMenuItem>}
            {canExport && <><DetailMenuItem disabled={busy} onClick={() => command('save-as')}>另存／替换</DetailMenuItem><DetailMenuItem disabled={busy} onClick={() => command('export-srt')}>导出 SRT</DetailMenuItem></>}
            {canRemove && <DetailMenuSeparator />}
            {saved && job.outputName && job.canDeleteOutput !== false && <DetailMenuItem danger disabled={busy} onClick={() => requestRemoval('delete-output')}>删除生成字幕</DetailMenuItem>}
            {canRemove && <DetailMenuItem danger disabled={busy} onClick={() => requestRemoval('remove')}>移除任务</DetailMenuItem>}
          </div>
        </FloatingLayer>
      </div>
    </div>
    {conflict && <div className={`${styles.confirm} ${styles.conflict}`} role="group" aria-label="同名字幕处理">
      <div>
        <strong>同名字幕已存在</strong>
        <p className={styles.confirmText}>{conflict.name}</p>
      </div>
      <div className={styles.confirmActions}>
        <Button size="sm" disabled={busy} onClick={() => requestResolution('discard')}>丢弃本次</Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => requestResolution('overwrite')}>覆盖保存</Button>
      </div>
    </div>}
    {resolution && conflict?.revision === resolution.revision && createPortal(
      <ConfirmModal title={resolution.decision === 'overwrite' ? '覆盖已有字幕？' : '丢弃本次生成结果？'}
        confirmText={resolution.decision === 'overwrite' ? '确认覆盖' : '确认丢弃'} cancelText="返回" danger busy={busy}
        onCancel={() => setResolution(null)} onConfirm={() => { void execute(resolution); setResolution(null) }}>
        {resolution.decision === 'overwrite'
          ? `将用本次生成的字幕替换「${conflict.name}」。`
          : `保留「${conflict.name}」，移除本次任务和中间结果。下次需要重新生成。`}
      </ConfirmModal>, document.body)}
    {feedback && <div className={styles.feedback} data-tone={error ? 'danger' : 'warning'} role={error ? 'alert' : undefined}>
      <CircleAlert size={14} /><span className={styles.feedbackText}>{feedback}</span>
      {job.status === 'partial' && <Button size="sm" disabled={busy} onClick={() => command('mark-success')}>标为成功</Button>}
      {!conflict && primary && <Button size="sm" variant="ghost" aria-expanded={expanded} aria-controls={detailId} onClick={() => setExpanded(!expanded)}>{expanded ? '收起详情' : '查看详情'}{expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</Button>}
    </div>}
    {expanded && <div id={detailId} className={styles.details}>
      <dl className={styles.detailGrid}>
        <div><dt>影片</dt><dd>{name}</dd></div>
        <div><dt>输出文件</dt><dd>{conflict?.name ?? job.outputName ?? (job.skippedExisting ? '已保留原字幕' : replaced ? '已由其他任务替换' : '保存后显示文件名')}</dd></div>
        <div><dt>处理进度</dt><dd>识别 {playbackTime(job.recognizedSeconds)}{job.output === 'bilingual' && ` · 翻译 ${playbackTime(job.translatedSeconds)}`} / {playbackTime(job.duration)}</dd></div>
        {coverage != null && <div><dt>实际覆盖率</dt><dd>{coverage}%</dd></div>}
        {job.status === 'queued' && <div><dt>排队说明</dt><dd>等待前面的任务，或等待其他影片播放结束。</dd></div>}
        {job.audioWarning && <div><dt>缺失片段</dt><dd>{job.audioWarning}</dd></div>}
        {!!job.estimatedSegments && <div><dt>时间轴</dt><dd>有 {job.estimatedSegments} 段使用估算时间，字幕可能有偏移。</dd></div>}
        {(error || job.error) && <div><dt>问题详情</dt><dd className={styles.error}>{error || job.error}</dd></div>}
      </dl>
    </div>}
    {confirm && <div className={styles.confirm} role="group" aria-label="确认字幕操作">
      <div><strong>{confirm === 'remove' ? '移除这个任务？' : '删除生成的字幕文件？'}</strong><p className={styles.confirmText}>{confirm === 'remove' ? '移除任务及中间结果，已保存的字幕文件保留。' : `将删除 ${job.outputName ?? name}，生成结果保留，可重新保存。`}</p></div>
      <div className={styles.confirmActions}>
        <Button size="sm" disabled={busy} onClick={() => { setConfirm(null); menuButton.current?.focus() }}>返回</Button>
        <Button size="sm" variant="danger" disabled={busy || (confirm === 'remove' && !canRemove)} onClick={() => { void execute({ action: confirm, id: job.id }).then(ok => { if (ok) setConfirm(null) }) }}>确认{confirm === 'remove' ? '移除' : '删除'}</Button>
      </div>
    </div>}
  </section>
}
