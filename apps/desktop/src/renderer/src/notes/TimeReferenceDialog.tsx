import { canPlayBuiltinResource } from '@shared/videoResourceLinks'
import { useQuery } from '@tanstack/react-query'
import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { api } from '../api'
import SelectControl from '../components/SelectControl'
import { FilmPicker } from './NoteFilterDialog'
import { TimeInput } from './VideoNoteEditor'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import { NotePicker } from './NoteTarget'
import type { VideoNote } from '@shared/videoNotes'
import { EditForm, EditFormField } from '../components/FormPrimitives'
import TextInput from '../components/TextInput'
import { useState } from 'react'
import { formatNoteTime, noteTimes, parseNoteTime } from '@shared/videoNoteTime'
import { referenceLabel, sourceLabel, timeMarkup } from '@shared/noteTimeReference'
import Modal from '../components/Modal'
import { useNoteSource, type ReferenceEdit } from './TimeReference'
import styles from './VideoNoteEditor.module.css'

export default function TimeReferenceDialog({ catalogId, videoId, resourceId, positionMs, startMs, endMs, close, insert, initial }: {
  initial?: ReferenceEdit
  catalogId: string; videoId: number; resourceId?: number; positionMs?: number | null
  startMs: number | null; endMs: number | null
  close(): void; insert(markup: string): void
}) {
  const [mode, select] = useState<'position' | 'selection' | 'note' | 'manual'>(initial ? 'manual' : positionMs != null ? 'position' : startMs != null ? 'selection' : 'note')
  const [note, choose] = useState<VideoNote>()
  const [label, change] = useState(initial?.label ?? '')
  const [target, setTarget] = useState(initial?.value.videoId ?? videoId)
  const [resource, setResource] = useState(initial ? initial.sourceLibrary ? initial.value.resourceId : undefined : resourceId)
  const [library, setLibrary] = useState<number | undefined>(initial?.sourceLibrary)
  const [start, setStart] = useState(initial ? formatNoteTime(initial.value.startMs) : startMs == null ? '' : formatNoteTime(startMs))
  const [finish, setEnd] = useState(initial ? initial.value.endMs == null ? '' : formatNoteTime(initial.value.endMs) : endMs == null ? '' : formatNoteTime(endMs))
  const manual = mode === 'manual'
  const detail = useQuery({
    queryKey: ['videos', 'note-reference', catalogId, target, library],
    queryFn: () => api.videos.get(library ? { kind: 'library', libraryId: library } : { kind: 'all' }, target),
    enabled: manual, gcTime: 0, retry: false
  })
  const at = manual ? parseNoteTime(start) : mode === 'selection' ? startMs : mode === 'position' ? positionMs : note?.startMs
  const end = manual ? parseNoteTime(finish) : mode === 'selection' ? endMs : mode === 'position' ? null : note?.endMs ?? null
  const film = manual ? target : mode === 'note' ? note?.videoId ?? videoId : videoId
  const disc = manual ? resource : mode === 'note' ? note?.resourceId ?? undefined : resourceId
  const { data, error } = useNoteSource(catalogId, film, disc)
  const outside = data?.durationMs && at != null && (at >= data.durationMs || end != null && end > data.durationMs)
  const invalid = at == null || end != null && end <= at || Boolean(outside) || manual && !!finish.trim() && end == null
  const time = noteTimes({ startMs: at ?? null, endMs: end })
  const text = data ? referenceLabel(data, time, videoId, resourceId) : ''
  return <Modal title={initial ? '修改时间引用' : '插入时间引用'} size="md" onCancel={close}
    confirmText={initial ? '更新引用' : '插入引用'}
    confirmDisabled={!data || invalid} onConfirm={() => {
      if (!data || at == null) return
      insert(timeMarkup({ videoId: film, resourceId: data.resourceId, key: data.key, startMs: at, endMs: end ?? undefined },
        label.trim() || text))
      close()
    }}>
    <EditForm>
      <SegmentedControl aria-label="时间来源">
        <SegmentedOption selected={mode === 'position'} disabled={positionMs == null} onClick={() => select('position')}>当前时间</SegmentedOption>
        <SegmentedOption selected={mode === 'selection'} disabled={startMs == null} onClick={() => select('selection')}>当前选段</SegmentedOption>
        <SegmentedOption selected={mode === 'note'} onClick={() => { choose(undefined); select('note') }}>已有笔记</SegmentedOption>
        <SegmentedOption selected={manual} onClick={() => select('manual')}>手动指定</SegmentedOption>
      </SegmentedControl>
      {manual && <>
        {initial && !initial.sourceLibrary && !resource &&
          <small className={styles.error}>无法确认原始资源，请重新选择影片和分盘。</small>}
        <FilmPicker choose={value => { setTarget(value.id); setLibrary(value.preferredLibraryId); setResource(undefined) }} />
        {detail.error && <div role="alert">{detail.error.message}</div>}
        {detail.data && <>
          <strong>{[detail.data.code, detail.data.title].filter(Boolean).join(' · ')}</strong>
          {detail.data.libraries.length > 1 && <SelectControl aria-label="引用媒体库" value={library ?? detail.data.activeLibraryId}
            onChange={e => { setLibrary(Number(e.target.value)); setResource(undefined) }}>
            {detail.data.libraries.map(item => <option key={item.libraryId} value={item.libraryId}>{item.name}</option>)}
          </SelectControl>}
          <SelectControl aria-label="引用分盘" value={resource ?? ''} onChange={e => setResource(Number(e.target.value) || undefined)}>
            <option value="">选择播放版本与分盘</option>
            {groupPlayback(detail.data.resources).flatMap((version, index) => version.map(row =>
              <option key={row.id} value={row.id} disabled={!!row.is_missing || !canPlayBuiltinResource(row)}>
                {[playbackTitle(version, index), row.part_number && 'CD' + row.part_number, row.quality,
                  row.is_missing && '缺失'].filter(Boolean).join(' · ')}
              </option>))}
          </SelectControl>
        </>}
        <TimeInput label="引用起点" value={start} change={setStart} />
        <TimeInput label="引用终点" value={finish} change={setEnd} />
        {invalid && <small className={styles.error}>{outside ? '引用时间超出分盘时长' :
          '请输入有效起点，终点可留空或晚于起点。'}</small>}
      </>}
      {mode === 'note' && !note && <NotePicker timed catalogId={catalogId} choose={choose} />}
      {note && mode === 'note' && <strong>{note.title}</strong>}
      {disc && <div className={styles.placeholder}>{data ? sourceLabel(data) + ' · ' + time : error?.message ??
        (data === null ? '无法确认原始资源' : '正在核对来源…')}</div>}
      <EditFormField label="引用文字">
        <TextInput aria-label="引用文字" value={label} placeholder={text} onChange={event => change(event.target.value)} />
      </EditFormField>
    </EditForm>
  </Modal>
}
