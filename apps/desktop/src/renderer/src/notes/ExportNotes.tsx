import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { parseNoteTime } from '@shared/videoNoteTime'
import type { VideoResourceDetail } from '@shared/videoTypes'
import { EditForm, EditFormField } from '../components/FormPrimitives'
import SelectControl from '../components/SelectControl'
import TextInput from '../components/TextInput'
import { useDebounce } from '../hooks/useDebounce'
import type { ClipPlaylist } from '@shared/clipPlaylists'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import styles from './ClipPlaylists.module.css'
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { NoteExportSelection } from '@shared/videoNoteTransfer'
import { api } from '../api'
import Button from '../components/Button'
import Modal from '../components/Modal'
import { useToast } from '../components/Toast'
import { formatFileSize } from '../components/videoResourcePresentation'

export default function ExportNotes({ catalogId, selection, children, close, playlistMode }: {
  catalogId: string; selection?: NoteExportSelection; children?: ReactNode; playlistMode?: boolean; close(): void
}) {
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const preview = useQuery({
    queryKey: ['videoNotes', 'export', catalogId, selection],
    queryFn: () => api.notes.previewExport(catalogId, selection!),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, enabled: !!selection
  })
  const info = preview.data
  const disabled = !info || preview.isFetching || busy
  async function exportFile(format: 'md' | 'zip') {
    if (!selection || !info || disabled) return
    setBusy(true)
    try {
      const count = await api.notes.export(catalogId, selection, format, info.token)
      toast.show(`已导出 ${count} 条笔记` + (info.playlists ? ` · ${info.playlists} 份清单` : ''), 'success', 'video-note-file')
      close()
    } catch (error) {
      toast.show((error as Error).message, 'error')
      void preview.refetch()
    } finally { setBusy(false) }
  }
  const lists = playlistMode || (selection && 'playlists' in selection)
  return <Modal title="导出笔记" onCancel={close} busy={busy} showClose actions={<>
    {!lists && <Button disabled={disabled} onClick={() => exportFile('md')}>导出 Markdown</Button>}
    <Button variant="primary" disabled={disabled} onClick={() => exportFile('zip')}>导出 ZIP</Button>
  </>}>
    {children}
    {preview.error ? <p role="alert">{preview.error.message}</p> : info ?
      <p>{info.playlists > 0 && `${info.playlists} 份清单 · `}{info.notes} 条笔记 · {info.images} 张截图原图 · 约 {formatFileSize(info.bytes)}</p> :
      preview.isFetching && <p>正在统计导出内容…</p>}
    <p>导出文件未加密，不含视频。{lists ? '智能清单将按当前结果保存为手动清单。' : 'ZIP 可以重新导入，Markdown 和图片目录便于阅读。'}</p>
  </Modal>
}

export function ExportClipLists({ catalogId, items, close }: { catalogId: string; items: ClipPlaylist[]; close(): void }) {
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const playlists = items.filter(item => selected[item.id]).map(({ id, revision }) => ({ id, revision }))
  return <ExportNotes playlistMode catalogId={catalogId} selection={playlists.length ? { playlists } : undefined} close={close}>
    选择要打包的清单。多份清单中的同一条笔记只会导出一次。
    {items.map(item => <label className={styles.row} key={item.id}>
      <Checkbox aria-label={item.name} checked={!!selected[item.id]} disabled={item.invalidRule}
        onChange={event => setSelected({ ...selected, [item.id]: event.target.checked })} />
      <span className={styles.info}>{item.name}</span>
      <span>{item.invalidRule ? '条件已失效' : (item.rule ? '智能 · ' : '') + item.total + ' 段'}</span>
    </label>)}
  </ExportNotes>
}

export function ExportFilmNotes({ catalogId, videoId, resources, close }: {
  catalogId: string; videoId: number; resources: VideoResourceDetail[]; close(): void
}) {
  const [resourceId, choose] = useState<number>()
  const [start, setStart] = useState('00:00')
  const [end, setEnd] = useState('')
  const startMs = parseNoteTime(start)
  const endMs = parseNoteTime(end)
  const bounded = !!resourceId && !!(start.trim() || end.trim())
  const invalid = bounded && ((!!start.trim() && startMs == null) ||
    (!!end.trim() && (endMs == null || endMs <= (startMs ?? 0))))
  const query = resourceId ? { videoId, resourceId, sort: 'position' as const } : { videoId }
  const range = bounded ? { startMs: startMs ?? 0, endMs: endMs ?? Number.MAX_SAFE_INTEGER } : undefined
  const key = resourceId ? start + '/' + end : ''
  const typed = useDebounce(key, 240)
  return <ExportNotes catalogId={catalogId} selection={invalid || key !== typed ? undefined : { query, range }} close={close}>
    <EditForm>
      <EditFormField label="导出范围">
        <SelectControl aria-label="导出范围" value={resourceId ?? ''} onChange={e => choose(Number(e.target.value) || undefined)}>
          <option value="">整部影片 · 影片笔记与全部版本的片段笔记</option>
          {groupPlayback(resources).flatMap((version, index) => version.map(row =>
            <option key={row.id} value={row.id}>
              {[playbackTitle(version, index), row.part_number && 'CD' + row.part_number, row.quality].filter(Boolean).join(' · ')}
            </option>))}
        </SelectControl>
      </EditFormField>
      {resourceId && <>
        <EditFormField label="起点">
          <TextInput aria-label="起点" value={start} placeholder="00:00" onChange={e => setStart(e.target.value)} />
        </EditFormField>
        <EditFormField label="终点">
          <TextInput aria-label="终点" value={end} placeholder="留空至盘尾" onChange={e => setEnd(e.target.value)} />
        </EditFormField>
        {invalid ? <span role="alert">请检查时间格式，终点需晚于起点。</span> :
          <span>导出与此范围相交的完整笔记，不裁剪原时间段。终点处的时间点不计入。</span>}
      </>}
    </EditForm>
  </ExportNotes>
}
