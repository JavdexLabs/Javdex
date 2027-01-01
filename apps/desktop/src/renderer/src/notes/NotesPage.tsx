import ExportNotes from './ExportNotes'
import NoteDrafts from './NoteDrafts'
import ClipPlaylistDialog from './ClipPlaylistDialog'
import { useClipPlaylists } from './noteQueries'
import { clipPlaylistPath } from '../listView/playlistRoutes'
import NotePager, { notePageSize as limit } from './NotePager'
import ImportNotes from './ImportNotes'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import { useNoteSelection } from './NoteSelection'
import { useQuery } from '@tanstack/react-query'
import { mediaLibraryKeys } from '../query/queryKeys'
import { api } from '../api'
import { useToast } from '../components/Toast'
import FilterTrigger from '../components/FilterTrigger'
import NoteFilterDialog from './NoteFilterDialog'
import { LayoutGrid, List, NotebookPen } from 'lucide-react'
import EmptyState from '../components/EmptyState'
import AppliedFilterBar from '../components/AppliedFilterBar'
import { SegmentedActions, SegmentedAction } from '../components/SegmentedActions'
import SelectControl from '../components/SelectControl'
import { filters, hiddenNoteFilters, noteFilters, noteSorts, preferenceParams } from './noteFilters'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import type { VideoNote } from '@shared/videoNotes'
import ListDetailShell from '../components/ListDetailShell'
import ListPage from '../components/ListPage'
import PageHeader from '../components/PageHeader'
import ListToolbar from '../components/ListToolbar'
import Button from '../components/Button'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { useListSurfaceRefetch } from '../hooks/useListSurfaceRefetch'
import { useScrollContainerMemory } from '../hooks/useScrollContainerMemory'
import { ROUTE_MATCH, ROUTE_PATH } from '../listView/routePaths'
import { LIST_PARAM, patchSearchParams } from '../listView/listQueryParams'
import { navigateToVideoDetail } from '../listView/listNavigation'
import { useNotePage } from './noteQueries'
import NoteList from './NoteList'
import styles from './NotesPage.module.css'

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
  const params = initial ? new URLSearchParams(initial) : url
  const editingRule = params.get(LIST_PARAM.editingRule)
  const revision = Number(params.get(LIST_PARAM.ruleRevision))
  const lists = useClipPlaylists(undefined, !!editingRule)
  const playlist = lists.data?.find(item => item.id === editingRule && item.rule)
  const [exporting, setExporting] = useState(false)
  const [draftsOpen, showDrafts] = useState(false)
  const [saveRule, setSaveRule] = useState(false)
  const preferred = preferenceParams(params)
  useEffect(() => {
    if (initial) { setParams(initial, { replace: true }); setInitial('') }
    if (editingRule) return
    try { localStorage.setItem(key, preferred) } catch { /* Library access is independent of local storage. */ }
  }, [initial, key, preferred, setParams, editingRule])

  function setFilter(field: string, next: string | null) {
    const clear = field === LIST_PARAM.noteKind ? hiddenNoteFilters(next) : []
    setParams(prev => patchSearchParams(prev, {
      ...Object.fromEntries(clear.map(key => [key, null])),
      [field]: next, ...(field === LIST_PARAM.noteView ? {} : { [LIST_PARAM.noteOffset]: null })
    }), { replace: true })
  }
  function reset() {
    setParams(prev => patchSearchParams(prev,
      Object.fromEntries([...filters, LIST_PARAM.noteOffset].map(field => [field, null]))), { replace: true })
  }
  const search = params.get(LIST_PARAM.q) ?? ''
  const [draft, setDraft] = useState<{ key: string; text: string }>()
  const value = draft?.key === location.key ? draft.text : search
  const offset = Math.max(0, Math.trunc(Number(params.get(LIST_PARAM.noteOffset))) || 0)
  const [filterOpen, setFilterOpen] = useState(false)
  const filterButton = useRef<HTMLButtonElement>(null)
  const toast = useToast()
  const libraries = useQuery({ queryKey: mediaLibraryKeys.activeList(), queryFn: () => api.mediaLibraries.list() })
  const { query: criteria, grid, chips } = noteFilters(params, setFilter, libraries.data)
  const section = params.get(LIST_PARAM.noteSection)
  criteria.section = section === 'trash' || section === 'detached' || section === 'attention' ? section : 'active'
  const rule = { ...criteria, search }
  delete rule.section
  delete rule.kind
  delete rule.hasScreenshots
  const selection = useNoteSelection(catalogId, JSON.stringify([catalogId, search, criteria]), offset, criteria.section === 'detached' || criteria.section === 'attention')
  const query = useNotePage(catalogId, { ...criteria, search, offset, limit })
  const total = query.data?.total ?? 0
  const { ref } = useScrollContainerMemory('notes:' + catalogId + ':' + JSON.stringify([search, criteria, grid, offset]))
  const detail = location.pathname !== ROUTE_PATH.notes
  useListSurfaceRefetch(detail, () => { void query.refetch() })

  useEffect(() => {
    if (detail || value.trim() === search) return
    const timer = setTimeout(() => setParams(prev => patchSearchParams(prev,
      { [LIST_PARAM.q]: value.trim() || null, [LIST_PARAM.noteOffset]: null }), { replace: true }), 250)
    return () => clearTimeout(timer)
  }, [detail, search, value, setParams])

  function move(next: number) {
    setParams(prev => patchSearchParams(prev, { [LIST_PARAM.noteOffset]: next > 0 ? String(next) : null }), { replace: true })
  }
  function openFilm(note: VideoNote) {
    if (note.videoId) navigateToVideoDetail(navigate, location, note.videoId, { libraryId: note.libraryId ?? undefined })
  }
  return <ListPage>
    <PageHeader role="group" aria-label="笔记工具栏">
      <ListToolbar actions={<ImportNotes catalogId={catalogId} />} selection={selection.toolbar} filter={<FilterTrigger ref={filterButton} open={filterOpen} active={!!chips.length}
        onClick={() => { toast.dismissSuccess('video-note-file'); setFilterOpen(true) }} />} controls={<>
        <SelectControl className={styles.sort} aria-label="笔记排序" value={criteria.sort ?? 'created'} onChange={e => setFilter(LIST_PARAM.sort, e.target.value)}>
          {Object.entries(noteSorts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SelectControl>
        <SegmentedActions aria-label="笔记视图">
          <SegmentedAction aria-label="紧凑列表" title="紧凑列表" aria-pressed={!grid} onClick={() => setFilter(LIST_PARAM.noteView, null)}><List size={15} /></SegmentedAction>
          <SegmentedAction aria-label="缩略图网格" title="缩略图网格" aria-pressed={grid} onClick={() => setFilter(LIST_PARAM.noteView, 'grid')}><LayoutGrid size={15} /></SegmentedAction>
        </SegmentedActions>
      </>} search={{ ariaLabel: '搜索笔记', placeholder: '搜索备注、标题、正文、片名或番号…', value,
        onChange: text => setDraft({ key: location.key, text }) }} resultCount={`${total} 条笔记`} />
      <div className={styles.sections}>
        <SegmentedControl aria-label="笔记分类" variant="subtle">
          {([['active', '全部笔记'], ['attention', '需要处理'], ['detached', '失去关联'], ['trash', '回收站']] as const).map(([key, label]) =>
            <SegmentedOption key={key} selected={criteria.section === key}
              onClick={() => setFilter(LIST_PARAM.noteSection, key === 'active' ? null : key)}>{label}</SegmentedOption>)}
        </SegmentedControl>
        {criteria.section === 'active' && !criteria.hasScreenshots && (!criteria.kind || criteria.kind === 'range') && <Button size="sm" variant="ghost"
          disabled={search !== value.trim() || (!!editingRule && !playlist)}
          onClick={() => setSaveRule(true)}>{editingRule ? '更新智能清单' : '保存为智能清单'}</Button>}
        {editingRule && <Button size="sm" variant="ghost" onClick={() => navigate(clipPlaylistPath(editingRule))}>
          返回清单{playlist ? ' · ' + playlist.name : ''}
        </Button>}
        {section !== 'trash' && <Button size="sm" variant="ghost" disabled={!total || search !== value.trim()}
          onClick={() => setExporting(true)}>导出当前结果</Button>}
        <Button size="sm" variant="ghost" onClick={() => showDrafts(true)}>未完成草稿</Button>
        {section === 'trash' && <span>保留 30 天，所有可信设备共享</span>}
      </div>
      <AppliedFilterBar items={chips} onClear={reset} />
    </PageHeader>
    {exporting && <ExportNotes catalogId={catalogId} selection={{ query: { ...criteria, search } }} close={() => setExporting(false)} />}
    {draftsOpen && <NoteDrafts catalogId={catalogId} close={() => showDrafts(false)} />}
    {saveRule && <ClipPlaylistDialog catalogId={catalogId} rule={rule}
      edit={playlist ? { item: { ...playlist, revision }, action: 'edit' } : undefined} close={result => {
        setSaveRule(false)
        if (result && playlist) navigate(clipPlaylistPath(playlist.id), { replace: true })
        else if (result) toast.show('已保存智能清单', 'success')
      }} />}
    {selection.modal}
    {filterOpen && <NoteFilterDialog params={params} setFilter={setFilter} anchorRef={filterButton}
      close={() => setFilterOpen(false)} reset={reset} total={query.data?.total} libraries={libraries.data ?? []} />}
    <div ref={ref} className={styles.scroll}>
      {query.error && <div role="alert">{query.error.message}<Button onClick={() => query.refetch()}>重试</Button></div>}
      {query.isLoading && <EmptyState variant="fill" loading description="正在读取笔记…" />}
      {query.data && !total && <EmptyState variant="fill" icon={<NotebookPen size={28} aria-hidden />}
        title={search || chips.length ? '没有匹配的笔记' : section === 'trash' ? '回收站为空'
          : section === 'attention' ? '没有需要处理的笔记' : section === 'detached' ? '没有失去关联的笔记' : '还没有笔记'}
        description={search || chips.length ? '试试其他关键词或调整筛选条件。'
          : criteria.section === 'active' ? '可从影片详情或内置播放器添加。' : undefined} />}
      {query.data && <NoteList catalogId={catalogId} attention={section === 'attention'} selection={section === 'trash' ? undefined : selection} items={query.data.items} onFilm={openFilm} grid={grid} grouped={criteria.sort === 'video'} />}
    </div>
    {query.data && !detail && <NotePager total={total} offset={offset} move={move} />}
  </ListPage>
}
