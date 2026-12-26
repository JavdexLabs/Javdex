import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { PlaybackTarget } from '@shared/desktop/playback'
import type { SubtitlePreparation, SubtitleTaskCommand, SubtitleTasksSnapshot } from '@shared/desktop/subtitleTasks'
import { Captions, Info } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useSubtitleInspection } from './useSubtitleInspection'
import { api } from '../api'
import Button from '../components/Button'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import Modal from '../components/Modal'
import SelectControl from '../components/SelectControl'
import EmptyState from '../components/EmptyState'
import ScrollViewport from '../components/ScrollViewport'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import { playbackTime } from './playbackTime'
import SubtitleTaskRow from './SubtitleTaskRow'
import SubtitleTaskBulkActions from './SubtitleTaskBulkActions'
import OnlineSubtitlePanel from './OnlineSubtitlePanel'
import SubtitleFilesPanel from './SubtitleFilesPanel'
import styles from './SubtitleTasks.module.css'
import { matchesSubtitleFilter, type SubtitleTaskFilter } from '../tasks/taskCenterState'
import { settingsPath } from '../settings/settingsRoutes'

const filters: Array<{ value: SubtitleTaskFilter; label: string; accessible: string }> = [
  { value: 'active', label: '进行中 / 暂停', accessible: '进行中与已暂停' },
  { value: 'attention', label: '需处理', accessible: '需要处理' }, { value: 'finished', label: '已完成', accessible: '已完成' }
]

type Props =
  | { target?: PlaybackTarget; startOnline?: boolean; onClose(): void; onOpenLocalModels?: () => void; onOpenSources?: () => void; filter?: never; onFilterChange?: never }
  | { target?: never; startOnline?: never; onClose?: never; onOpenLocalModels?: never; onOpenSources?: never; filter: SubtitleTaskFilter; onFilterChange(filter: SubtitleTaskFilter): void }

export default function SubtitleTasksDialog({ target, startOnline, onClose, onOpenLocalModels, onOpenSources, filter, onFilterChange }: Props): JSX.Element {
  const inspection = useSubtitleInspection()
  const countId = useId()
  const [snapshot, setSnapshot] = useState<SubtitleTasksSnapshot>({ tasks: [], error: null })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [prepared, setPrepared] = useState<SubtitlePreparation | null>(null)
  const [visitedOnline, setVisitedOnline] = useState(Boolean(target && startOnline))
  const [removedFile, setRemovedFile] = useState<{ name: string }>()
  const [filesRevision, setFilesRevision] = useState(0)
  const [view, setView] = useState<'files' | 'online' | 'generate'>(visitedOnline ? 'online' : 'files')
  const [audioIndex, setAudio] = useState(0)
  const [output, setOutput] = useState<'bilingual' | 'japanese'>('bilingual')
  const [replaceRevision, setReplaceRevision] = useState<string>()
  const [busy, setBusy] = useState(false), [preparing, setPreparing] = useState(!!target)
  const [error, setError] = useState<string | null>(null)
  const [commandError, setCommandError] = useState<{ id?: string; filter?: SubtitleTaskFilter; message: string } | null>(null)
  const mounted = useRef(true), sequence = useRef(0), locked = useRef(false)
  useEffect(() => {
    mounted.current = true
    let fetching = false
    const load = async (): Promise<void> => {
      if (fetching || locked.current) return
      fetching = true
      const request = sequence.current
      try { const value = await api.playback.subtitleTasks(target); if (mounted.current && request === sequence.current) { setSnapshot(value); setLoadError(null) } }
      catch (cause) { if (mounted.current && request === sequence.current) setLoadError(cause instanceof Error ? cause.message : '读取任务失败') }
      finally { fetching = false; if (mounted.current) setLoading(false) }
    }
    void load(); const timer = setInterval(() => void load(), 2000)
    return () => { mounted.current = false; clearInterval(timer) }
  }, [target])
  const prepare = useCallback(async (): Promise<void> => {
    if (!target) return
    setPreparing(true); setPrepared(null); setError(null); setReplaceRevision(undefined)
    try {
      const value = await inspection.run(id => api.playback.prepareSubtitles(target, id))
      if (!value) return
      if (mounted.current) { setPrepared(value); setAudio(value.audio[0]?.index ?? 0) }
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : '无法检查影片音轨，请检查模型运行环境') }
    if (mounted.current) setPreparing(false)
  }, [target, inspection])
  useEffect(() => {
    if (view === 'generate') void prepare()
    return inspection.cancel
  }, [prepare, view, inspection])
  async function execute(command: SubtitleTaskCommand): Promise<boolean> {
    if (locked.current) return false
    locked.current = true; sequence.current++; setBusy(true); setError(null); setCommandError(null)
    try {
      const value = await api.playback.subtitleTaskCommand(command)
      if (target) {
        try {
          const scoped = await api.playback.subtitleTasks(target)
          if (mounted.current) { setSnapshot(scoped); setLoadError(null) }
        } catch (cause) {
          if (mounted.current) setLoadError(cause instanceof Error ? cause.message : '读取任务失败')
        }
      } else if (mounted.current) { setSnapshot(value); setLoadError(null) }
      return true
    } catch (cause) {
      if (mounted.current) {
        const message = cause instanceof Error ? cause.message : '字幕任务操作失败'
        if (command.action === 'enqueue') setError(message)
        else setCommandError({ id: command.action === 'bulk' ? undefined : command.id, filter, message })
      }
      return false
    }
    finally { locked.current = false; if (mounted.current) setBusy(false) }
  }
  const sourceTasks = snapshot.tasks
  const tasks = filter ? sourceTasks.filter(job => matchesSubtitleFilter(job, filter)) : sourceTasks
  const visibleError = commandError?.filter === filter ? commandError : null
  const listAlert = visibleError && !tasks.some(job => job.id === visibleError.id)
    ? <p className={styles.loadError} role="alert">{visibleError.message}</p> : null
  const emptyDescription = sourceTasks.length > 0 ? '可切换其他分类查看任务。'
    : target ? '生成后可在这里查看进度和保存结果。'
      : '在影片资源的「字幕管理」中，可以新建字幕生成任务。'
  const taskList = <>
    {(loadError || snapshot.error) && <p className={styles.loadError} role="alert">{loadError || snapshot.error}</p>}
    <div className={styles.list} aria-label="字幕任务列表">
      {tasks.length > 0 && <div className={styles.columns} data-sticky={filter ? true : undefined} aria-hidden="true"><span>影片</span><span>生成进度</span><span>状态</span><span>操作</span></div>}
      {loading && <EmptyState variant="compact" loading title="正在读取字幕任务…" />}
      {!loading && !loadError && !snapshot.error && !tasks.length && <EmptyState variant="compact" icon={<Captions size={24} />} title={sourceTasks.length ? '没有符合筛选条件的字幕任务' : '暂无字幕任务'}
        description={emptyDescription} />}
      {tasks.map(job => <SubtitleTaskRow key={job.id} job={job} busy={busy} error={visibleError?.id === job.id ? visibleError.message : undefined} execute={execute} />)}
    </div>
    <p className={styles.footnote}><Info size={13} /><span>字幕默认保存到影片目录。关闭播放器后继续生成；退出应用会暂停，下次可手动继续。</span></p>
  </>
  if (filter) return <div className={`${styles.root} ${styles.workspace}`}>
    <div className={styles.toolbar}>
      <SegmentedControl variant="subtle" aria-label="筛选字幕任务">
        {filters.map(item => <SegmentedOption key={item.value} selected={filter === item.value} aria-label={item.accessible}
          aria-describedby={`${countId}-${item.value}`} onClick={() => onFilterChange(item.value)}>
          {item.label}<span id={`${countId}-${item.value}`} className={styles.filterCount}>{loading ? '—' : sourceTasks.filter(job => matchesSubtitleFilter(job, item.value)).length}</span>
        </SegmentedOption>)}
      </SegmentedControl>
      <SubtitleTaskBulkActions key={filter} filter={filter} tasks={tasks} disabled={busy || loading || !!loadError || !!snapshot.error} execute={execute} />
    </div>
    {listAlert}
    <ScrollViewport key={filter} variant="scroll" className={styles.viewport} role="region" aria-label="字幕任务内容">{taskList}</ScrollViewport>
  </div>
  const existing = prepared?.existingFiles[output]
  const replacing = !!existing?.revision && existing.revision === replaceRevision
  const content =
    <div className={view === 'online' ? styles.root + ' ' + styles.online : styles.root}>
      {target && <div className={styles.managementTabs}>
        <SegmentedControl variant="subtle" aria-label="字幕管理分类">
          <SegmentedOption selected={view === 'files'} onClick={() => setView('files')}>字幕文件</SegmentedOption>
          <SegmentedOption selected={view === 'online'} onClick={() => { setVisitedOnline(true); setView('online') }}>在线搜索</SegmentedOption>
          <SegmentedOption selected={view === 'generate'} onClick={() => setView('generate')}>AI 生成</SegmentedOption>
        </SegmentedControl>
      </div>}
      {target && visitedOnline && <OnlineSubtitlePanel target={target} active={view === 'online'}
        removedFile={removedFile} onSaved={() => setFilesRevision(n => n + 1)} onGenerate={() => setView('generate')}
        onSettings={onOpenSources} onClose={onClose} />}
      {view === 'online' ? null : target && view === 'files' ? <SubtitleFilesPanel key={`${target.libraryId}:${target.videoId}:${target.resourceId}`} target={target}
        revision={filesRevision} onRemoved={name => setRemovedFile({ name })} /> : <>
      {target && <section className={styles.preparation} aria-label="生成字幕">
        <div className={styles.preparationHead}>
          <p role="status">{preparing ? '正在检查影片' : prepared?.duration != null ? `时长 ${playbackTime(prepared.duration)}` : '暂无法生成字幕'}</p>
          <Button size="sm" disabled={preparing || busy} onClick={() => void prepare()}>刷新字幕与音轨</Button>
        </div>
        {prepared && <>
          {prepared.error && <div className={styles.preparationError}>
            <p className={styles.error} role="alert">{prepared.error}</p>
            {prepared.requiresModelSetup && (onOpenLocalModels
              ? <Button size="sm" onClick={onOpenLocalModels}>前往本地模型</Button>
              : <Link to={settingsPath('models', 'local')} draggable={false} onClick={onClose}>前往本地模型</Link>)}
          </div>}
          <div className={styles.fields}>
          {prepared.audio.length > 1 && <label className={styles.field}>识别音轨<SelectControl value={audioIndex} disabled={busy || preparing} onChange={event => setAudio(Number(event.target.value))}>
            {prepared.audio.map(audio => <option key={audio.index} value={audio.index}>{audio.label}</option>)}
          </SelectControl></label>}
          <label className={styles.field}>生成内容<SelectControl value={output} disabled={busy} onChange={event => { setOutput(event.target.value as typeof output); setReplaceRevision(undefined) }}>
            <option value="bilingual">日中双语</option><option value="japanese">仅日语</option>
          </SelectControl></label></div>
          {existing && (existing.revision ? <label className={styles.overwrite}>
            <Checkbox checked={replacing} disabled={busy || preparing} onChange={e => setReplaceRevision(e.target.checked ? existing.revision! : undefined)} />
            覆盖并重新生成 {existing.name}
          </label> : <p className={styles.note}>{existing.name} 不是可替换的普通文件</p>)}
          <div className={styles.createAction}><Button size="sm" variant="primary" disabled={busy || preparing || prepared.duration == null || !prepared.audio.length || (!!existing && !replacing)}
            onClick={() => void execute({ action: 'enqueue', target, audioIndex, output, streamRevision: prepared?.streamRevision, replaceRevision: replacing ? replaceRevision : undefined }).then(ok => { if (ok) setReplaceRevision(undefined) })}>生成 AI 字幕</Button></div>
        </>}
      </section>}
      {error && <p className={styles.loadError} role="alert">{error}</p>}
      {listAlert}
      {taskList}
      </>}
    </div>
  return <Modal title={target ? '字幕管理' : '字幕任务'} size="lg" layout="form" onCancel={onClose} hideActions>{content}</Modal>
}
