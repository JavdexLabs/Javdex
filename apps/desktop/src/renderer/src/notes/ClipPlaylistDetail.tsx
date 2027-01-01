import ExportNotes from './ExportNotes'
import { useNoteMotion } from './NoteMotion'
import Modal from '../components/Modal'
import { clipModes, useClipHistory } from './clipHistory'
import type { ClipQueueMode } from '@shared/desktop/playback'
import { useQuery } from '@tanstack/react-query'
import { mediaLibraryKeys } from '../query/queryKeys'
import AppliedFilterBar from '../components/AppliedFilterBar'
import Button from '../components/Button'
import FilterTrigger from '../components/FilterTrigger'
import SelectControl from '../components/SelectControl'
import { filters, noteFilters, noteSorts, ruleSearch } from './noteFilters'
import NoteFilterDialog from './NoteFilterDialog'
import noteStyles from './NotesPage.module.css'
import { playlistRef } from './ClipPlaylistPicker'
import { useClipArrangement } from './useClipArrangement'
import { useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { LayoutGrid, List, Play, RefreshCw, Shuffle, StepForward } from 'lucide-react'
import { formatNoteTime, noteTimes } from '@shared/videoNoteTime'
import type { VideoNote } from '@shared/videoNotes'
import { api } from '../api'
import DetailActionBar from '../components/DetailActionBar'
import ClipPlaylistDialog, { type PlaylistEdit } from './ClipPlaylistDialog'
import { ROUTE_PATH } from '../listView/routePaths'
import EmptyState from '../components/EmptyState'
import IconButton from '../components/IconButton'
import ListPage from '../components/ListPage'
import ListSurface from '../components/ListSurface'
import ListToolbar from '../components/ListToolbar'
import PageHeader from '../components/PageHeader'
import ClipPlaylistCover from './ClipPlaylistCover'
import { useTheme } from '../components/ThemeProvider'
import { useToast } from '../components/Toast'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { LIST_PARAM as P, patchSearchParams } from '../listView/listQueryParams'
import { useScrollContainerMemory } from '../hooks/useScrollContainerMemory'
import { useClipPlaylists } from './noteQueries'
import { useNotePage, useNoteRefresh } from './noteQueries'
import { usePlayNotes } from './NotePlayback'
import NoteEditorModal from './NoteEditorModal'
import NotePager, { notePageSize as limit } from './NotePager'
import NoteThumbnail from './NoteThumbnail'
import styles from './ClipPlaylists.module.css'

export default function ClipPlaylistDetail() {
  const { clipId } = useParams()
  const { session } = useDesktopSession()
  return clipId && session.catalogId && <Detail key={clipId} playlistId={clipId} catalogId={session.catalogId} />
}

function Detail({ playlistId, catalogId }: { playlistId: string; catalogId: string }) {
  const { privacyMode } = useTheme()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const [exporting, setExporting] = useState(false)
  const [dialog, setDialog] = useState<PlaylistEdit>()
  const [editing, edit] = useState<VideoNote>()
  const history = useClipHistory(catalogId, playlistId)
  const [removed, setRemoved] = useState(false)
  const [busy, setBusy] = useState(false)
  const play = usePlayNotes()
  const toast = useToast()
  const search = params.get(P.q) ?? ''
  const offset = Math.max(0, Math.trunc(Number(params.get(P.noteOffset))) || 0)
  const patch = (changes: Record<string, string | null>) => setParams(prev => patchSearchParams(prev, changes), { replace: true })
  const lists = useClipPlaylists()
  const item = lists.data?.find(row => row.id === playlistId)
  const [filterOpen, setFilterOpen] = useState(false)
  const filterButton = useRef<HTMLButtonElement>(null)
  const refresh = useNoteRefresh()
  const libraries = useQuery({ queryKey: mediaLibraryKeys.activeList(), queryFn: () => api.mediaLibraries.list() })
  const setFilter = (key: string, value: string | null) => patch({ [key]: value, [P.noteOffset]: null })
  const reset = () => patch(Object.fromEntries([...filters, P.noteOffset].map(key => [key, null])))
  const { query: criteria, chips, grid } = noteFilters(params, setFilter, libraries.data)
  delete criteria.kind
  if (!params.has(P.sort)) delete criteria.sort
  const query = { playlistId, search, ...criteria }
  const filtered = !!search || !!chips.length
  const arrange = useClipArrangement(catalogId, item, JSON.stringify(query), filtered || !!criteria.sort)
  const page = useNotePage(catalogId, { ...query, limit, offset })
  const total = page.data?.total ?? 0
  const { ref } = useScrollContainerMemory('clips:' + catalogId + ':' + JSON.stringify([query, grid, offset]))
  async function pin(source: { frame: string } | { noteId: string; screenshotId: string }) {
    if (!item || busy) return
    setBusy(true)
    try {
      const cover = 'frame' in source ? await api.notes.stageClipCover(catalogId, source) : source
      await api.notes.changePlaylist(catalogId, { action: 'edit', name: item.name, playlist: playlistRef(item), cover })
      refresh()
      toast.show('已设为清单封面', 'success')
    } catch (error) { toast.show((error as Error).message, 'error') }
    finally { setBusy(false) }
  }
  async function saveOrder() {
    if (!item || filtered || item.rule || !criteria.sort) return
    setBusy(true)
    try {
      const ids = (await api.notes.queue(query)).map(entry => entry.id)
      await api.notes.changePlaylist(catalogId, { action: 'reorder', playlist: playlistRef(item), ids })
      refresh()
      setFilter(P.sort, null)
    } catch (error) {
      toast.show((error as Error).message, 'error')
    } finally { setBusy(false) }
  }
  async function start(startId?: string, queueMode = history.mode) {
    setBusy(true)
    try {
      const notes = await api.notes.queue(query)
      if (startId && startId === history.noteId && !notes.some(note => note.id === startId)) {
        setRemoved(true)
        return
      }
      if (!notes.length) throw new Error('没有可播放的片段')
      await play({ catalogId, mode: 'queue', playlistId, notes, startId, queueMode })
    } catch (error) {
      toast.show((error as Error).message, 'error')
    } finally { setBusy(false) }
  }
  if (!item) return <EmptyState title={lists.isLoading ? '正在读取清单…' : lists.error?.message ?? '清单已删除'} />
  return <ListPage>
    <PageHeader>
      <div className={styles.header}>
        <ClipPlaylistCover item={item} catalogId={catalogId} />
        <div className={styles.info}>
          <h2 className={styles.heading}>{item.name}</h2>
          <div>{item.rule && '智能清单 · '}{item.total} 段 · {formatNoteTime(item.durationMs)}
            {item.unavailable > 0 && ` · ${item.unavailable} 段需处理`}</div>
          {item.description && <div title={item.description}>{item.description}</div>}
        </div>
        <SelectControl aria-label="清单播放模式" className={noteStyles.sort} value={history.mode}
          onChange={event => history.setMode(event.target.value as ClipQueueMode)}>
          {Object.entries(clipModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SelectControl>
        <DetailActionBar variant="inline" ariaLabel="片段清单操作" primary={{
          label: filtered ? '播放结果 · ' + total : '全部播放', icon: <Play size={14} aria-hidden />,
          disabled: busy || !total, onClick: () => void start()
        }} actions={[
          ...(history.noteId ? [{ key: 'resume', label: '继续播放', icon: <StepForward size={16} />, disabled: busy,
            onClick: () => void start(history.noteId) }] : []),
          { key: 'shuffle', label: '随机播放', icon: <Shuffle size={16} />, disabled: busy || !total,
            onClick: () => void start(undefined, 'shuffle') }
        ]} menuItems={[
          { key: 'restart', label: '从头播放', disabled: busy || !total, onClick: () => void start(undefined, 'sequential') },
          { key: 'export', label: '导出此清单', disabled: item.invalidRule, onClick: () => setExporting(true) },
          { key: 'edit', label: '编辑清单', onClick: () => setDialog({ action: 'edit', item }) },
          { key: 'copy', label: '复制清单', disabled: item.invalidRule, onClick: () => setDialog({ action: 'copy', item }) },
          { key: 'snapshot', label: '另存为手动清单', hidden: !item.rule, disabled: item.invalidRule,
            onClick: () => setDialog({ action: 'copy', item, snapshot: true }) },
          { key: 'rule', label: '修改筛选条件', hidden: !item.rule,
            onClick: () => navigate({ pathname: ROUTE_PATH.notes, search: ruleSearch(item) }) },
          { key: 'delete', label: '删除清单', danger: true, onClick: () => setDialog({ action: 'delete', item }) }
        ]} />
      </div>
      <ListToolbar selection={arrange.toolbar} search={{ value: search, placeholder: '搜索标题、影片或正文…', ariaLabel: '搜索清单内片段',
        onChange: value => patch({ [P.q]: value || null, [P.noteOffset]: null }) }}
        filter={<FilterTrigger ref={filterButton} open={filterOpen} active={!!chips.length} onClick={() => setFilterOpen(true)} />}
        controls={<>
          <SelectControl className={noteStyles.sort} aria-label="清单内排序" value={criteria.sort ?? 'default'}
            onChange={event => setFilter(P.sort, event.target.value === 'default' ? null : event.target.value)}>
            <option value="default">{item.rule ? '清单排序' : '手动顺序'}</option>
            {Object.entries(noteSorts).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </SelectControl>
          {!item.rule && criteria.sort && <Button size="sm" disabled={filtered || busy || !total}
            title={filtered ? '请先清除搜索和筛选条件' : '覆盖整份清单的手动顺序'} onClick={() => void saveOrder()}>保存当前顺序</Button>}
          <IconButton label={grid ? '片段列表' : '片段网格'} icon={grid ? <List size={15} /> : <LayoutGrid size={15} />}
            onClick={() => patch({ [P.noteView]: grid ? null : 'grid' })} />
        </>}
        actions={<IconButton label="刷新清单" icon={<RefreshCw size={15} />}
          onClick={() => { void lists.refetch(); void page.refetch() }} />} />
      <AppliedFilterBar items={chips} onClear={reset} />
    </PageHeader>
    {filterOpen && <NoteFilterDialog rangesOnly params={params} setFilter={setFilter} anchorRef={filterButton}
      close={() => setFilterOpen(false)} reset={reset} total={page.data?.total} libraries={libraries.data ?? []} />}
    {removed && <Modal title="无法继续播放" confirmText="从头播放" confirmDisabled={!total}
      onCancel={() => setRemoved(false)} onConfirm={() => { setRemoved(false); void start(undefined, 'sequential') }}>
      上次播放的片段已不在当前结果中。可以从头播放，也可以取消后另选片段。
    </Modal>}
    {arrange.modal}
    <ListSurface variant="scroll" scrollRef={ref}>
      {item.invalidRule ? <EmptyState title="筛选条件已失效" description="原标签或媒体库已删除，请到笔记中心重新选择。" /> :
        page.error ? <EmptyState title="读取片段失败" description={page.error.message} /> :
          !total ? <EmptyState title={page.isLoading ? '正在读取片段…' : filtered ? '没有匹配的片段' : '暂无片段'} /> :
            <div className={grid ? styles.grid : undefined}>
              {page.data?.items.map((note, index) => {
                const title = note.title || note.videoTitle || note.code || noteTimes(note)
                const source = [note.videoTitle || note.code, note.versionLabel, note.partNumber && 'CD' + note.partNumber]
                  .filter(Boolean).join(' · ')
                const reason = note.deletedAt ? '笔记已删除' : note.endMs == null ? '需要补充终点' :
                  note.status === 'missing' ? '来源缺失' : note.status === 'review' ? '位置待确认' :
                    note.status === 'detached' ? '失去关联' : ''
                return <div data-motion-row="" className={styles.row} key={note.id} {...arrange.dropTarget(note.id)}>
                  {arrange.handles(note.id, title, offset + index)}
                  <span className={styles.number}>{offset + index + 1}</span>
                  {!privacyMode.privacyModeEnabled && <div className={styles.thumb}>
                    <NoteThumbnail catalogId={catalogId} note={note} pin={note.deletedAt ? undefined : {
                      label: '设为清单封面 ' + title, save: source => void pin(source)
                    }} />
                  </div>}
                  <div className={styles.info}>
                    <button className={styles.title} disabled={!note.videoId || !!note.deletedAt} onClick={() => edit(note)}>{title}</button>
                    <div className={styles.clipSource} data-grid={grid || undefined}>
                      {source && <span title={source}>{source}</span>}
                      <span>{noteTimes(note)}</span>
                    </div>
                    {note.tags.length > 0 && <div className={styles.tags}>{note.tags.map(tag => '#' + tag).join('  ')}</div>}
                  </div>
                  {reason ? <span>{reason}</span> : <ClipDuration note={note} catalogId={catalogId} />}
                  <IconButton label={'从这里连播 ' + title} disabled={busy || !!reason}
                    icon={<Play size={15} />} onClick={() => void start(note.id)} />
                </div>
              })}
            </div>}
    </ListSurface>
    {page.data && <NotePager total={total} offset={offset}
      move={value => patch({ [P.noteOffset]: value ? String(value) : null })} />}
    {exporting && <ExportNotes catalogId={catalogId} selection={{ playlists: [playlistRef(item)] }} close={() => setExporting(false)} />}
    {dialog && <ClipPlaylistDialog catalogId={catalogId} edit={dialog} close={result => {
      setDialog(undefined)
      if (result && dialog.action === 'delete') {
        const keep = new URLSearchParams()
        for (const key of [P.clipView, P.clipSearch]) if (params.has(key)) keep.set(key, params.get(key)!)
        navigate({ pathname: ROUTE_PATH.clipPlaylists, search: keep.toString() }, { replace: true })
      }
    }} />}
    {editing?.videoId && <NoteEditorModal note={editing} catalogId={catalogId} videoId={editing.videoId} onCancel={() => edit(undefined)} />}
  </ListPage>
}

function ClipDuration({ note, catalogId }: { note: VideoNote; catalogId: string }) {
  const motion = useNoteMotion(catalogId, note)
  return <>
    <span {...motion.hover}>{formatNoteTime(note.endMs! - note.startMs!)}</span>
    {motion.button}
    {motion.overlay}
  </>
}
