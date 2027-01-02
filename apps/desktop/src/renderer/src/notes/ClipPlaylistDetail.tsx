import ExportNotes from './ExportNotes'
import NoteList from './NoteList'
import { navigateToVideoDetail } from '../listView/listNavigation'
import Modal from '../components/Modal'
import { useClipHistory } from './clipHistory'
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
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { LayoutGrid, List, Play, RefreshCw, StepForward } from 'lucide-react'
import { formatNoteTime } from '@shared/videoNoteTime'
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
import { useToast } from '../components/Toast'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { LIST_PARAM as P, patchSearchParams } from '../listView/listQueryParams'
import { useScrollContainerMemory } from '../hooks/useScrollContainerMemory'
import { useClipPlaylists } from './noteQueries'
import { useNotePage, useNoteRefresh } from './noteQueries'
import { usePlayNotes } from './NotePlayback'
import NotePager, { notePageSize as limit } from './NotePager'
import styles from './ClipPlaylists.module.css'

export default function ClipPlaylistDetail() {
  const { clipId } = useParams()
  const { session } = useDesktopSession()
  return clipId && session.catalogId && <Detail key={clipId} playlistId={clipId} catalogId={session.catalogId} />
}

function Detail({ playlistId, catalogId }: { playlistId: string; catalogId: string }) {
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const [exporting, setExporting] = useState(false)
  const [dialog, setDialog] = useState<PlaylistEdit>()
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
  delete criteria.hasScreenshots
  if (!params.has(P.sort)) delete criteria.sort
  const query = { playlistId, search, ...criteria }
  const filtered = !!search || !!chips.length
  const arrange = useClipArrangement(catalogId, item, JSON.stringify(query), filtered || !!criteria.sort)
  const page = useNotePage(catalogId, { ...query, limit, offset })
  const total = page.data?.total ?? 0
  const { ref } = useScrollContainerMemory('clips:' + catalogId + ':' + JSON.stringify([query, grid, offset]))
  async function pin(source: { frame: string }) {
    if (!item || busy) return
    setBusy(true)
    try {
      const cover = await api.notes.stageClipCover(catalogId, source)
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
  async function start(startId?: string) {
    setBusy(true)
    try {
      const notes = await api.notes.queue(query)
      if (startId && startId === history.noteId && !notes.some(note => note.id === startId)) {
        setRemoved(true)
        return
      }
      if (!notes.length) throw new Error('没有可播放的片段')
      await play({ catalogId, mode: 'queue', playlistId, notes, startId, queueMode: history.mode })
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
        <DetailActionBar variant="inline" ariaLabel="片段清单操作" primary={{
          label: filtered ? '播放结果 · ' + total : '全部播放', icon: <Play size={14} aria-hidden />,
          disabled: busy || !total, onClick: () => void start()
        }} actions={[
          ...(history.noteId ? [{ key: 'resume', label: '继续播放', icon: <StepForward size={16} />, disabled: busy,
            onClick: () => void start(history.noteId) }] : []),
        ]} menuItems={[
          { key: 'restart', label: '从头播放', disabled: busy || !total, onClick: () => void start() },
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
      onCancel={() => setRemoved(false)} onConfirm={() => { setRemoved(false); void start() }}>
      上次播放的片段已不在当前结果中。可以从头播放，也可以取消后另选片段。
    </Modal>}
    {arrange.modal}
    <ListSurface variant="scroll" scrollRef={ref}>
      {item.invalidRule ? <EmptyState title="筛选条件已失效" description="原标签或媒体库已删除，请到片段页重新选择。" /> :
        page.error ? <EmptyState title="读取片段失败" description={page.error.message} /> :
          !total ? <EmptyState title={page.isLoading ? '正在读取片段…' : filtered ? '没有匹配的片段' : '暂无片段'} /> :
            <NoteList catalogId={catalogId} items={page.data?.items ?? []} grid={grid}
              onFilm={note => note.videoId && navigateToVideoDetail(navigate, location, note.videoId, { libraryId: note.libraryId ?? undefined })}
              center={{ mixed: false, updated: criteria.sort === 'updated', start: note => { if (!busy) void start(note.id) },
                pin: source => void pin(source), dropTarget: arrange.dropTarget,
                leading: (note, title, index) => <>
                  {arrange.handles(note.id, title, offset + index)}
                  <span className={styles.number}>{offset + index + 1}</span>
                </> }} />}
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
  </ListPage>
}
