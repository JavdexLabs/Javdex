import { usePlayNotes } from './NotePlayback'
import { useClipHistory } from './clipHistory'
import ExportNotes from './ExportNotes'
import NoteDrafts, { useNoteDrafts } from './NoteDrafts'
import ClipPlaylistDialog from './ClipPlaylistDialog'
import { useClipPlaylists } from './noteQueries'
import { clipPlaylistPath } from '../listView/playlistRoutes'
import { useNoteWindow } from './useNoteWindow'
import NoteActions from './NoteActions'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import { useNoteSelection } from './NoteSelection'
import { useQuery } from '@tanstack/react-query'
import { mediaLibraryKeys } from '../query/queryKeys'
import { api } from '../api'
import { useToast } from '../components/Toast'
import FilterTrigger from '../components/FilterTrigger'
import NoteFilterDialog from './NoteFilterDialog'
import { ArrowLeft, ArrowDown, ArrowUp, LayoutGrid, List, ListPlus, NotebookPen } from 'lucide-react'
import EmptyState from '../components/EmptyState'
import AppliedFilterBar from '../components/AppliedFilterBar'
import { SegmentedActions, SegmentedAction } from '../components/SegmentedActions'
import SelectControl from '../components/SelectControl'
import { filterParam, filters, noteFilters, noteSorts, preferenceParams } from './noteFilters'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import type { VideoNote } from '@shared/videoNotes'
import ListDetailShell from '../components/ListDetailShell'
import ListPage from '../components/ListPage'
import PageHeader from '../components/PageHeader'
import ListToolbar, { ListContext } from '../components/ListToolbar'
import Button from '../components/Button'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { useListSurfaceRefetch } from '../hooks/useListSurfaceRefetch'
import { getListScroll } from '../listView/listViewMemory'
import { useScrollContainerMemory } from '../hooks/useScrollContainerMemory'
import { ROUTE_MATCH, ROUTE_PATH } from '../listView/routePaths'
import { LIST_PARAM as P, patchSearchParams } from '../listView/listQueryParams'
import { navigateToVideoDetail } from '../listView/listNavigation'
import { useNotePage } from './noteQueries'
import NoteList from './NoteList'
import styles from './NotesPage.module.css'

const issues = [['', '全部问题'], ['detached', '失去关联'], ['missing', '来源缺失'], ['review', '位置待确认']] as const

export function NotesShell() {
  const { session, catalogReadsEnabled } = useDesktopSession()
  if (!session.catalogId || !catalogReadsEnabled) return null
  return <ListDetailShell detailMatchPath={ROUTE_MATCH.notesVideoOpen} detailMatchEnd={false}
    list={<NotesPage key={session.catalogId} catalogId={session.catalogId} />} />
}

export default function NotesPage({ catalogId }: { catalogId: string }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [url, setParams] = useSearchParams()
  const key = 'video-note-preferences:' + catalogId
  const [initial, setInitial] = useState(() => {
    if (location.search) return ''
    try { return preferenceParams(new URLSearchParams(localStorage.getItem(key) ?? '')) }
    catch { return '' }
  })
  const params = new URLSearchParams(initial || url)
  const section = params.get(P.noteSection)
  const attention = section === 'attention' || section === 'detached'
  const managing = attention
  if (!managing) {
    params.set(P.noteKind, 'range')
    params.delete(P.noteShots)
  }
  const previous = useRef<{ params: URLSearchParams; top: number }>()
  const editingRule = params.get(P.editingRule)
  const revision = Number(params.get(P.ruleRevision))
  const lists = useClipPlaylists(undefined, !!editingRule)
  const playlist = lists.data?.find(item => item.id === editingRule && item.rule)
  const [exporting, setExporting] = useState<'current' | 'clips' | 'all'>()
  const [draftsOpen, showDrafts] = useState(false)
  const [manual, setManual] = useState<string[]>()
  const [pending, setPending] = useState<'reading' | 'starting'>()
  const request = useRef<number | string>(0)
  const playback = usePlayNotes()
  const history = useClipHistory(catalogId, 'temporary')
  const [saveRule, setSaveRule] = useState(false)
  const preferred = preferenceParams(params)
  useEffect(() => {
    if (initial) { setParams(initial, { replace: true }); setInitial('') }
    if (editingRule || managing) return
    try { localStorage.setItem(key, preferred) } catch { /* Library access is independent of local storage. */ }
  }, [initial, key, preferred, setParams, editingRule, managing])

  function change(patch: Record<string, string | null | undefined>, keepPage = false) {
    setParams(prev => patchSearchParams(prev, {
      [P.q]: value.trim(), ...patch, ...(!keepPage || value.trim() !== search ? { [P.noteOffset]: null } : {})
    }), { replace: true })
  }
  function setFilter(field: string, next: string | null) {
    change({ [field]: next }, field === P.noteView)
  }
  function reset() {
    change(Object.fromEntries(filters.filter(field => field !== P.noteKind && !(attention && field === P.status))
      .map(field => [field, null])))
  }
  function manage(next: 'attention') {
    previous.current = {
      params: patchSearchParams(params, { [P.q]: value.trim(), ...(value.trim() !== search ? { [P.noteOffset]: null } : {}) }),
      top: ref.current?.scrollTop ?? 0
    }
    setParams({ [P.noteSection]: next }, { replace: true })
  }
  const search = params.get(P.q) ?? ''
  const [draft, setDraft] = useState<{ key: string; text: string }>()
  const value = draft?.key === location.key ? draft.text : search
  const [filterOpen, setFilterOpen] = useState(false)
  const filterButton = useRef<HTMLButtonElement>(null)
  const toast = useToast()
  const includeArchived = params.get(P.noteHidden) === '1'
  const libraries = useQuery({ queryKey: includeArchived ? mediaLibraryKeys.fullList() : mediaLibraryKeys.activeList(),
    queryFn: () => api.mediaLibraries.list({ includeArchived }) })
  const { query: criteria, chips: applied } = noteFilters(params, setFilter, libraries.data)
  criteria.section = managing ? section : 'active'
  const grid = (params.get(P.noteView) ?? (criteria.kind === 'range' ? 'grid' : 'list')) === 'grid'
  const chips = attention ? applied.filter(item => item.key !== P.status) : applied
  const issue = section === 'detached' ? 'detached' : criteria.status ?? ''
  const rule = { ...criteria, search }
  delete rule.section
  delete rule.kind
  delete rule.hasScreenshots
  const size = params.get(P.noteSize) || 'medium'
  const listKey = JSON.stringify([catalogId, search, criteria])
  useEffect(() => {
    setPending(undefined)
    return () => { request.current = 0 }
  }, [listKey])
  async function readClips(save = false) {
    const id = request.current = crypto.randomUUID()
    setPending('reading')
    try {
      const notes = await api.notes.queue(rule)
      if (id !== request.current) return
      if (!notes.length || notes.length !== total) throw new Error('片段结果已变化，请刷新重试')
      if (save) setManual(notes.map(item => item.id))
      else {
        setPending('starting')
        await playback({ catalogId, mode: 'queue', notes, queueMode: history.mode })
      }
    } catch (cause) {
      if (request.current === id) toast.show((cause as Error).message, 'error')
    } finally {
      if (request.current === id) setPending(undefined)
    }
  }
  const { ref } = useScrollContainerMemory('notes:' + listKey)
  const query = useNoteWindow(catalogId, { ...criteria, search, global: !managing }, ref, grid, size, getListScroll('notes:' + listKey)?.scrollTop ?? 0)
  const selection = useNoteSelection(catalogId, listKey, query.offset, attention, false, managing ? undefined : rule)
  const total = query.data?.total ?? 0
  const attentionCount = useNotePage(catalogId, { section: 'attention', limit: 1 }).data?.total
  const drafts = useNoteDrafts(catalogId).data?.rows.length
  const unit = managing ? '条笔记' : '个片段'
  useLayoutEffect(() => {
    if (managing || !previous.current || !query.data || !ref.current) return
    ref.current.scrollTop = previous.current.top
    previous.current = undefined
  }, [managing, query.data, ref])
  const detail = location.pathname !== ROUTE_PATH.notes
  useListSurfaceRefetch(detail, () => { void query.refetch() })

  useEffect(() => {
    if (detail || value.trim() === search) return
    const timer = setTimeout(() => setParams(prev => patchSearchParams(prev,
      { [P.q]: value.trim() || null, [P.noteOffset]: null }), { replace: true }), 250)
    return () => clearTimeout(timer)
  }, [detail, search, value, setParams])

  function openFilm(note: VideoNote) {
    if (note.videoId) navigateToVideoDetail(navigate, location, note.videoId, { libraryId: note.libraryId ?? undefined })
  }
  return <ListPage>
    <PageHeader role="group" aria-label="笔记工具栏">
      <ListToolbar actions={!managing && (pending === 'reading' ?
        <Button size="sm" onClick={() => { request.current = 0; setPending(undefined) }}>取消读取</Button> :
        <Button size="sm" disabled={!!pending || !total || search !== value.trim()} onClick={() => void readClips()}>
          {search || chips.length ? '播放结果' : '全部播放'}
        </Button>)} selection={managing && selection.toolbar} filter={<FilterTrigger ref={filterButton} open={filterOpen} active={!!chips.length}
        onClick={() => { toast.dismissSuccess('video-note-file'); setFilterOpen(true) }} />} controls={<>
        <SelectControl className={styles.sort} aria-label="笔记排序" value={criteria.sort ?? 'created'} onChange={e => setFilter(P.sort, e.target.value)}>
          {Object.entries(noteSorts).filter(([key]) => key !== 'duration' || criteria.kind === 'range' || criteria.sort === 'duration').map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SelectControl>
        <SegmentedActions aria-label="笔记视图">
          <SegmentedAction aria-label="紧凑列表" title="紧凑列表" aria-pressed={!grid} onClick={() => setFilter(P.noteView, 'list')}><List size={15} /></SegmentedAction>
          <SegmentedAction aria-label="缩略图网格" title="缩略图网格" aria-pressed={grid} onClick={() => setFilter(P.noteView, 'grid')}><LayoutGrid size={15} /></SegmentedAction>
        </SegmentedActions>
        <Button size="sm" variant="ghost" aria-label={criteria.direction === 'asc' ? '升序' : '降序'}
          onClick={() => setFilter(P.dir, criteria.direction === 'asc' ? 'desc' : 'asc')}>
          {criteria.direction === 'asc' ? <ArrowUp size={15} /> : <ArrowDown size={15} />}
        </Button>
        {grid && <SelectControl className={styles.size} aria-label="片段尺寸" value={size} onChange={e => setFilter(P.noteSize, e.target.value)}>
          <option value="small">小</option><option value="medium">中</option><option value="large">大</option><option value="xlarge">特大</option>
        </SelectControl>}
        {!editingRule && <NoteActions catalogId={catalogId} attention={!!attentionCount} items={[
          ...managing ? [] : [
            ...total && !pending && search === value.trim() ? [{ label: '保存为手动清单', run: () => void readClips(true) }] : [],
            { label: '保存为智能清单', run: () => setSaveRule(true) },
            { label: '查找全部笔记', separate: true, run: () => navigate(ROUTE_PATH.search + '?category=notes') },
            { separate: true, label: '未完成草稿' + (drafts ? ' · ' + drafts : ''), run: () => showDrafts(true) },
            { label: '需要处理' + (attentionCount ? ' · ' + attentionCount : ''), run: () => manage('attention') }
          ],
          { label: '导出笔记', run: () => setExporting('current') }
        ]} />}
      </>} search={{ ariaLabel: '搜索笔记', placeholder: managing ? '搜索笔记…' : '搜索片段、备注、标签、片名或番号…', value,
        onChange: text => setDraft({ key: location.key, text }) }} resultCount={`${total} ${unit}`} />
      <ListContext disabled={managing && !!selection.toolbar}>
        <div className={styles.sections}>
          {managing ? <>
            <Button size="sm" variant="ghost" onClick={() => setParams(previous.current?.params ?? {}, { replace: true })}>
              <ArrowLeft size={14} />返回片段
            </Button>
            <strong>需要处理</strong>
            <SegmentedControl aria-label="问题类型" variant="subtle">
              {issues.map(([key, label]) => <SegmentedOption key={key} selected={issue === key} onClick={() => change({
                [P.noteSection]: key === 'detached' ? 'detached' : 'attention',
                [P.status]: key === 'detached' ? null : key
              })}>{label}</SegmentedOption>)}
            </SegmentedControl>
          </> : editingRule ? <>
            <Button size="sm" variant="ghost" onClick={() => navigate(clipPlaylistPath(editingRule))}>
              <ArrowLeft size={14} />返回清单{playlist ? ' · ' + playlist.name : ''}
            </Button>
            <Button size="sm" variant="ghost" disabled={search !== value.trim() || !playlist} onClick={() => setSaveRule(true)}>
              <ListPlus size={15} />更新智能清单
            </Button>
          </> : null}
        </div>
        <AppliedFilterBar items={chips} onClear={reset} />
      </ListContext>
    </PageHeader>
    {exporting && <ExportNotes catalogId={catalogId} selection={{ query: exporting === 'all' ? { section: 'all' }
      : exporting === 'clips' ? { kind: 'range' } : { ...criteria, search, global: !managing } }} close={() => setExporting(undefined)}>
      <SelectControl aria-label="导出范围" value={exporting} onChange={event => setExporting(event.target.value as typeof exporting)}>
        <option value="current">当前筛选结果</option><option value="clips">全部片段</option><option value="all">全部视频笔记</option>
      </SelectControl>
    </ExportNotes>}
    {manual && <ClipPlaylistDialog catalogId={catalogId} ids={manual} close={saved => {
      setManual(undefined)
      if (saved) toast.show('已保存手动清单', 'success')
    }} />}
    {draftsOpen && <NoteDrafts catalogId={catalogId} close={() => showDrafts(false)} />}
    {saveRule && <ClipPlaylistDialog catalogId={catalogId} rule={rule}
      edit={playlist ? { item: { ...playlist, revision }, action: 'edit' } : undefined} close={result => {
        setSaveRule(false)
        if (result && playlist) navigate(clipPlaylistPath(playlist.id), { replace: true })
        else if (result) toast.show('已保存智能清单', 'success')
      }} />}
    {selection.modal}
    {filterOpen && <NoteFilterDialog rangesOnly={!managing} params={params} setFilter={setFilter} anchorRef={filterButton}
      close={() => setFilterOpen(false)} reset={reset} total={query.data?.total} libraries={libraries.data ?? []} />}
    <div ref={ref} className={styles.scroll} data-size={size} onScroll={query.onScroll}>
      {query.error && <div role="alert">{query.error.message}<Button onClick={() => query.refetch()}>重试</Button></div>}
      {query.isLoading && <EmptyState variant="fill" loading description="正在读取笔记…" />}
      {query.data && !total && <EmptyState variant="fill" icon={<NotebookPen size={28} aria-hidden />}
        title={search || chips.length ? '没有匹配的笔记' : section === 'attention' ? '没有需要处理的笔记' : section === 'detached' ? '没有失去关联的笔记'
            : '还没有片段'}
        description={search || chips.length ? '试试其他关键词或调整筛选条件。'
          : criteria.section === 'active' ? '播放影片时按 I 标记起点，按 O 标记终点，即可保存片段。' : undefined}>
        {(search || chips.length > 0) && <Button onClick={() => change({ ...Object.fromEntries(filters.map(key => [key, null])), [P.q]: null })}>清空筛选</Button>}
      </EmptyState>}
      <div style={query.spacing}>{query.data && <NoteList catalogId={catalogId} items={query.data.items} grid={grid} grouped={managing && criteria.sort === 'video'}
        attention={section === 'attention'} selection={selection} onFilm={openFilm}
        center={{ mixed: !criteria.kind, updated: criteria.sort === 'updated',
          filterTag: managing ? undefined : tag => setFilter(P.tags, filterParam(new Set([...(criteria.tags ?? []), tag]))) }} />}</div>
    </div>
    {!managing && selection.toolbar && <footer className={styles.selection}>{selection.toolbar}</footer>}
  </ListPage>
}
