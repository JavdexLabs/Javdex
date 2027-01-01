import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ScopedVideo } from '@shared/catalogTypes'
import type { VideoNote } from '@shared/videoNotes'
import { formatNoteTime, parseNoteTime, noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import Modal from '../components/Modal'
import { EditForm, EditFormField } from '../components/FormPrimitives'
import SelectControl from '../components/SelectControl'
import { noteVersion, useNoteRefresh } from './noteQueries'
import { FilmPicker } from './NoteFilterDialog'
import { TimeInput } from './VideoNoteEditor'

export default function RelinkNote({ catalogId, note, close }: { catalogId: string; note: VideoNote; close(): void }) {
  const [target, setTarget] = useState<ScopedVideo>()
  const [library, setLibrary] = useState<number>()
  const [disc, setDisc] = useState<number>()
  const [start, setStart] = useState(note.startMs === null ? '' : formatNoteTime(note.startMs))
  const [end, setEnd] = useState(note.endMs === null ? '' : formatNoteTime(note.endMs))
  const startMs = parseNoteTime(start)
  const endMs = parseNoteTime(end)
  const clip = note.startMs !== null
  const refresh = useNoteRefresh()
  const detail = useQuery({
    queryKey: ['videos', 'relink', catalogId, target?.id, library],
    queryFn: () => api.videos.get(library ? { kind: 'library', libraryId: library } : { kind: 'all' }, target!.id),
    enabled: !!target && clip, gcTime: 0, retry: false
  })
  const invalid = !target || (clip && (!disc || !detail.data?.resources.some(r => r.id === disc) ||
    startMs === null || (!!end.trim() && (endMs === null || endMs <= startMs))))
  return <Modal title="重新关联" size="md" layout="form" confirmText="确认关联" onCancel={close}
    confirmDisabled={invalid} onConfirm={async () => {
      if (invalid || !target) return
      const relink = { videoId: target.id, ...(clip ? { resourceId: disc, startMs: startMs!,
        ...(endMs === null ? {} : { endMs }) } : {}) }
      await api.notes.update(catalogId, noteVersion(note), { relink })
      refresh()
      close()
    }}>
    <EditForm>
      <span>{[note.videoTitle, note.code, note.versionLabel, note.partNumber && 'CD' + note.partNumber,
        noteTimes(note)].filter(Boolean).join(' · ')}</span>
      <FilmPicker choose={film => { setTarget(film); setLibrary(film.preferredLibraryId); setDisc(undefined) }} />
      {target && <strong>{target.code} {target.title}</strong>}
      {target && clip && <>
        {target.libraries?.length > 1 && <SelectControl aria-label="关联媒体库" value={library ?? ''}
          onChange={e => { setLibrary(Number(e.target.value)); setDisc(undefined) }}>
          {target.libraries.map(lib => <option key={lib.libraryId} value={lib.libraryId}>{lib.name}</option>)}
        </SelectControl>}
        <EditFormField label="选择分盘并核对时间">
          <SelectControl aria-label="关联分盘" value={disc ?? ''} onChange={e => setDisc(Number(e.target.value))}>
            <option value="">选择播放资源</option>
            {groupPlayback(detail.data?.resources ?? []).flatMap((version, index) => version.map(row =>
              <option key={row.id} value={row.id}>
                {[playbackTitle(version, index), row.part_number && 'CD' + row.part_number, row.quality,
                  row.is_missing && '缺失'].filter(Boolean).join(' · ')}
              </option>))}
          </SelectControl>
        </EditFormField>
        {detail.error && <p role="alert">{detail.error.message}</p>}
        <TimeInput label="起点" value={start} change={setStart} />
        <TimeInput label="终点" value={end} change={setEnd} />
      </>}
    </EditForm>
  </Modal>
}
