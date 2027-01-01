import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { ListStart } from 'lucide-react'
import type { FilmQueueSource } from '@shared/desktop/filmQueue'
import { useFilmCommand, usePlayNext } from '../filmQueue/useFilmCommand'
import { UI_ICON_SM } from './iconDefaults'
import { notifyPlaylistImportCompleted } from './playlistImport/events'
import { filmSourcesChanged } from '../query/filmSourceChanges'
import { expectedPlaylistVersion } from '@shared/protocol/versions'
import type { PlaylistBrowseItem } from '@shared/playlistTypes'
import { useDebounce } from '../hooks/useDebounce'
import { usePlaylistBrowsePage } from '../hooks/usePlaylistBrowsePage'
import { useToast } from './Toast'
import Modal from './Modal'
import EmptyState from './EmptyState'
import Button from './Button'
import ContinuousGrid from './ContinuousGrid'
import PlaylistPickerRow from './PlaylistPickerRow'
import TextInput from './TextInput'
import styles from './PlaylistVideoPicker.module.css'

export default function PlaylistVideoPicker({ videoIds, single, subtitle, onCancel, onChanged, source, libraryId, queueCatalogId }: {
  videoIds: number[];single?: boolean;subtitle: string;onCancel:()=>void;onChanged?:()=>void
  source?: FilmQueueSource; libraryId?: number; queueCatalogId?: string
}): JSX.Element {
  const command = useFilmCommand()
  const playNext = usePlayNext()
  const toast = useToast()
  const [query,setQuery] = useState('')
  const [offset,setOffset] = useState(0)
  const [busyId,setBusyId] = useState<number|'create'|'next'|null>(null)
  const [saveNotice, setSaveNotice] = useState('')
  const gate = useRef(false), active = useRef(true)
  const session=useMemo(()=>({videoIds}),[videoIds])
  const current=useRef(session)
  current.current=session
  useEffect(()=>{ active.current=true;return()=>{ active.current=false } },[])
  const search = useDebounce(query.trim(),250)
  const ready = search === query.trim()
  const page = usePlaylistBrowsePage({search,offset,limit:60,videoId:single ? videoIds[0] : undefined,
    ...(queueCatalogId && { kind: 'custom' as const }), locale:Intl.DateTimeFormat().resolvedOptions().locale})
  const canCreate = ready && !page.loading && !page.error && Boolean(page.data) && Boolean(query.trim()) && !page.data?.hasExactName
  async function change(id: number|'create', remove = false, observed?: PlaylistBrowseItem): Promise<void> {
    if (gate.current || !ready || page.loading || page.error || (id==='create' && !canCreate)) return
    gate.current=true;setBusyId(id)
    try {
      if (queueCatalogId) {
        setSaveNotice('')
        const destination = id === 'create' ? { name: query.trim() }
          : { playlistId: id, ...expectedPlaylistVersion(observed!).P! }
        const result = await api.filmQueue.save({ catalogId: queueCatalogId, destination,
          ...(videoIds.length ? { videoIds } : {}) })
        notifyPlaylistImportCompleted(result.playlistId)
        if (!active.current || current.current !== session) return
        if (result.incomplete) {
          setSaveNotice(`保存中断，已确认新增 ${result.added} 部。请核对清单后再次追加，已有影片会跳过。`)
          await page.reload()
          return
        }
        toast.show(result.added ? `已保存 ${result.added} 部影片` : '所选影片已在该清单中', 'success')
        onChanged?.()
        return
      }
      const target = id === 'create' ? await api.playlists.create({name:query.trim()}) : id
      let changed=0,failed=0
      let expected = observed ? expectedPlaylistVersion(observed) : undefined
      for(const [index, video] of videoIds.entries()) {
        try {
          if(await (remove ? api.playlists.removeVideo(target,video,expected) : api.playlists.addVideo(target,video,expected))) changed++
          if (index < videoIds.length - 1) {
            const latest = await api.playlists.metadata(target)
            if (!latest) throw new Error('清单不存在')
            expected = expectedPlaylistVersion(latest)
          }
        } catch { failed += videoIds.length - index; break }
      }
      if (changed) filmSourcesChanged()
      if (!active.current || current.current!==session) return
      const message = failed ? `${id==='create' ? '清单已创建，' : ''}已加入 ${changed} 部，${failed} 部失败`
        : remove ? changed ? '已从清单移出' : '影片不在该清单中'
          : id==='create' ? `清单已创建，已加入 ${changed} 部影片`
            : changed ? `已加入 ${changed} 部影片` : '所选影片已在该清单中'
      toast.show(message,failed ? 'error' : changed || id==='create' ? 'success' : 'info')
      if (id==='create') { setQuery('');setOffset(0) }
      else await page.reload()
      if(active.current && current.current===session) onChanged?.()
    } catch (error) {
      if (!active.current || current.current !== session) return
      const message = error instanceof Error ? error.message : String(error)
      if (queueCatalogId) {
        setSaveNotice(message)
        await page.reload()
      } else toast.show(message, 'error')
    }
    finally { gate.current=false;if(active.current)setBusyId(null) }
  }
  const disabled = busyId !== null
  async function schedule() {
    if (gate.current) return
    gate.current = true
    setBusyId('next')
    try {
      const ok = source
        ? await command({ action: 'schedule', selection: { source, selection: videoIds } })
        : await playNext(videoIds[0], libraryId)
      if (ok && active.current && current.current === session) (onChanged ?? onCancel)()
    } finally {
      gate.current = false
      if (active.current) setBusyId(null)
    }
  }
  return <Modal title={queueCatalogId ? '保存为清单' : single ? '加入播放清单' : '批量加入播放清单'} subtitle={subtitle} size="md"
    bodyOverflow="hidden" layout="picker" hideActions
    onCancel={onCancel} closeDisabled={disabled}>
    <div className={styles.panel}>
      {saveNotice && <div className={styles.notice} role="alert">{saveNotice}</div>}
      {(single || source) && <Button variant="ghost" className={styles.next} busy={busyId === 'next'}
        disabled={disabled} onClick={schedule}><ListStart {...UI_ICON_SM} aria-hidden />下一部播放</Button>}
      <div className={styles.toolbar}>
        <TextInput className={styles.search} value={query} maxLength={500} disabled={disabled} autoFocus
          aria-label="搜索或输入新清单名称" placeholder="搜索或输入新清单名称"
          onChange={event=>{setQuery(event.target.value);setOffset(0)}}
          onKeyDown={event=>{if(event.key==='Enter' && canCreate){event.preventDefault();void change('create')}}}/>
        <Button variant="primary" size="sm" className={styles.createButton} busy={busyId === 'create'} disabled={!canCreate || disabled} title={page.data?.hasExactName ? '已有同名清单，请直接加入' : undefined} onClick={()=>void change('create')}>
          {queueCatalogId ? '新建并保存' : '创建并加入'}
        </Button>
      </div>
      {page.loading ? <EmptyState variant="modal" loading/> : page.error && !page.total ? <EmptyState variant="modal" title="清单读取失败" description={page.error}><Button onClick={()=>void page.reload()}>重试</Button></EmptyState>
        : !page.total ? <EmptyState variant="modal" title={search ? '没有匹配的清单' : '暂无播放清单'}/>
          : <ContinuousGrid contained fill window={page.window} scope={`playlist-pick:${search}`} label="清单候选" itemHeight={86} gap={8} itemKey={item=>item.id} renderItem={item=>(
            <PlaylistPickerRow key={item.id} item={item} action={
              <Button size="sm" busy={busyId === item.id} disabled={disabled} className={single && item.contains_video ? styles.removeButton : ''} onClick={()=>void change(item.id,single && item.contains_video,item)}>
                {queueCatalogId ? '追加' : single && item.contains_video ? '移出' : '加入'}
              </Button>
            } />
          )} />}

    </div>
  </Modal>
}
