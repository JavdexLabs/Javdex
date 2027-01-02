import { useId, useState } from 'react'
import { Bookmark, Clock3, Film, Search, SlidersHorizontal } from 'lucide-react'
import { noteDiscs, useNotePosition, useNoteVideo } from './noteSources'
import { formatNoteTime, noteTimes, parseNoteTime } from '@shared/videoNoteTime'
import { referenceLabel, sourceLabel, timeMarkup, type NoteSource } from '@shared/noteTimeReference'
import Button from '../components/Button'
import { EditForm, EditFormField, EditFormLabelNote } from '../components/FormPrimitives'
import Modal from '../components/Modal'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import SelectControl from '../components/SelectControl'
import TextInput from '../components/TextInput'
import { FilmPicker } from './NoteFilterDialog'
import { NotePicker, type NoteChoice } from './NoteTarget'
import { useNoteSource, type ReferenceEdit } from './TimeReference'
import { TimeInput } from './VideoNoteEditor'
import styles from './TimeReferenceDialog.module.css'

function PlaybackPosition({ source, time }: { source: NoteSource; time: number }) {
  const title = sourceLabel(source)
  const duration = source.durationMs
  return <div className={styles.position}>
    <div className={styles.filmTitle}><Film size={15} aria-hidden /><span title={title}>{title}</span></div>
    <strong>{formatNoteTime(time)}</strong>
    {duration && <div className={styles.timeline} aria-hidden>
      <span>00:00</span>
      <div className={styles.track}><div style={{ width: Math.min(100, time / duration * 100) + '%' }} /></div>
      <span>{formatNoteTime(duration)}</span>
    </div>}
  </div>
}

export default function TimeReferenceDialog({ catalogId, videoId, close, insert, initial }: {
  initial?: ReferenceEdit
  catalogId: string; videoId: number
  close(): void; insert(markup: string): void
}) {
  const labelId = useId()
  const { data: current } = useNotePosition(catalogId, videoId)
  const positionMs = current?.timeMs
  const resourceId = current?.resourceId
  const [selectedMode, select] = useState<'position' | 'note' | 'manual' | 'film' | undefined>(initial ? 'manual' : undefined)
  const mode = selectedMode ?? (current ? 'position' : 'note')
  const [choice, choose] = useState<NoteChoice>({ search: '', offset: 0 })
  const [label, change] = useState(initial?.label ?? '')
  const [target, setTarget] = useState(initial?.value.videoId ?? videoId)
  const [pickedResource, setResource] = useState<number | null | undefined>(initial ? initial.sourceLibrary ? initial.value.resourceId : null : undefined)
  const [pickedLibrary, setLibrary] = useState<number | undefined>(initial?.sourceLibrary)
  const library = pickedLibrary ?? (!initial && target === videoId ? current?.libraryId : undefined)
  const resource = pickedResource === undefined ? resourceId : pickedResource ?? undefined
  const [start, setStart] = useState(initial ? formatNoteTime(initial.value.startMs) : '')
  const [finish, setEnd] = useState(initial?.value.endMs == null ? '' : formatNoteTime(initial.value.endMs))
  const manual = mode === 'manual' || mode === 'film'
  const detail = useNoteVideo(catalogId, target, library, manual)
  const note = choice.selected
  const at = manual ? parseNoteTime(start) : mode === 'position' ? positionMs : note?.startMs
  const end = manual ? parseNoteTime(finish) : mode === 'position' ? null : note?.endMs ?? null
  const film = manual ? target : videoId
  const disc = manual ? resource : mode === 'note' ? note?.resourceId ?? undefined : resourceId
  const { data, error } = useNoteSource(catalogId, film, disc)
  function validationError() {
    if (disc && (error || data === null)) return error?.message ?? '无法确认原始资源，请重新选择。'
    if (manual && start.trim() && at == null) return '请输入有效的起点，例如 02:15。'
    if (manual && finish.trim() && end == null) return '请输入有效的终点，或将终点留空。'
    if (at == null) return
    if (end != null && end <= at) return '终点须晚于起点，也可以留空。'
    if (data?.durationMs && (at >= data.durationMs || end != null && end > data.durationMs)) return '引用时间超出分盘时长'
  }
  const issue = validationError()
  const time = at == null || issue ? '' : noteTimes({ startMs: at, endMs: end })
  const text = data && time ? referenceLabel(data, time, videoId, resourceId) : ''
  const title = detail.data && [detail.data.code, detail.data.title].filter(Boolean).join(' · ')
  const ready = mode !== 'film' && data && !issue && at != null
  function hint() {
    if (mode === 'film') return '选择要引用的影片'
    if (issue) return <span className={styles.error} role="alert" title={issue}>{issue}</span>
    if (mode === 'note' && !note) return '仅显示本片的书签和片段'
    if (!disc) return '请选择播放版本与分盘'
    if (!data) return '正在核对来源…'
    if (at == null) return '请输入引用起点'
    if (mode === 'position') return '点击正文中的引用即可回到这一刻'
    return end == null ? '跳转至 ' + time : '回放片段 · ' + time
  }
  return <Modal title={initial ? '修改时间引用' : '插入时间引用'} size="md" layout="form" className={styles.dialog}
    showClose onCancel={close} actionHint={hint()} confirmText={initial ? '更新引用' : '插入引用'}
    confirmDisabled={!ready} onConfirm={() => {
      if (!ready || !data || at == null) return
      insert(timeMarkup({ videoId: film, resourceId: data.resourceId, key: data.key, startMs: at, endMs: end ?? undefined },
        label.trim() || text))
      close()
    }}>
    <EditForm variant="custom" className={styles.layout}>
      <SegmentedControl aria-label="时间来源" variant="stretch">
        <SegmentedOption selected={mode === 'position'} disabled={!current} onClick={() => select('position')}>
          <Clock3 size={14} aria-hidden />当前时间
        </SegmentedOption>
        <SegmentedOption selected={mode === 'note'} onClick={() => select('note')}>
          <Bookmark size={14} aria-hidden />书签与片段
        </SegmentedOption>
        <SegmentedOption selected={manual} onClick={() => select('manual')}>
          <SlidersHorizontal size={14} aria-hidden />手动指定
        </SegmentedOption>
      </SegmentedControl>
      {mode === 'position' && (data && positionMs != null ? <PlaybackPosition source={data} time={positionMs} /> :
        <div className={styles.empty}>{issue ? '无法读取当前播放位置' : '正在读取播放位置…'}</div>)}
      {mode === 'note' && <NotePicker catalogId={catalogId} videoId={videoId} choice={choice} change={choose} />}
      {mode === 'film' && <div className={styles.manual}>
        <div className={styles.source}>
          <strong>选择影片</strong>
          <Button size="sm" variant="ghost" onClick={() => select('manual')}>返回</Button>
        </div>
        <FilmPicker autoFocus choose={value => {
          setTarget(value.id)
          setLibrary(value.preferredLibraryId)
          setResource(null)
          select('manual')
        }} />
      </div>}
      {mode === 'manual' && <div className={styles.manual}>
        <div className={styles.film}>
          <div className={styles.filmTitle}><Film size={15} aria-hidden />
            <span title={title || undefined}>{title || (detail.isPending ? '正在读取影片…' : '无法读取影片')}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => select('film')}><Search size={14} aria-hidden />更换影片</Button>
        </div>
        {detail.error && <div className={styles.error} role="alert">{detail.error.message}</div>}
        {detail.data && <div className={styles.fields}>
          {detail.data.libraries.length > 1 && <EditFormField label="媒体库">
            <SelectControl aria-label="引用媒体库" value={library ?? detail.data.activeLibraryId}
              onChange={e => { setLibrary(Number(e.target.value)); setResource(null) }}>
              {detail.data.libraries.map(item => <option key={item.libraryId} value={item.libraryId}>{item.name}</option>)}
            </SelectControl>
          </EditFormField>}
          <EditFormField label="播放版本与分盘">
            <SelectControl aria-label="引用分盘" value={resource ?? ''} onChange={e => setResource(Number(e.target.value) || null)}>
              <option value="">选择播放版本与分盘</option>
              {noteDiscs(detail.data.resources).map(row =>
                <option key={row.id} value={row.id} disabled={row.disabled}>{row.label}</option>)}
            </SelectControl>
          </EditFormField>
        </div>}
        <div className={styles.fields}>
          <TimeInput label="引用起点" value={start} change={setStart} />
          <TimeInput label="引用终点" value={finish} change={setEnd} />
        </div>
        <small>{initial && !initial.sourceLibrary && !resource ? '无法确认原始资源，请重新选择影片和分盘。' :
          '只填起点可跳到指定时刻，填写终点可回放片段。'}</small>
      </div>}
      <EditFormField htmlFor={labelId} label="引用文字" labelExtra={<EditFormLabelNote>可选</EditFormLabelNote>}>
        <TextInput id={labelId} aria-label="引用文字" value={label} placeholder={text || '留空使用时间'}
          onChange={event => change(event.target.value)} />
      </EditFormField>
    </EditForm>
  </Modal>
}
