import { useRangeSelection } from '../hooks/useRangeSelection'
import { FilmPlayButtons, FilmSelectionBar, FilmSource } from '../filmQueue/FilmPlayButtons'
import type { FilmQueueSource } from '@shared/desktop/filmQueue'
import PageHeader from '../components/PageHeader'
import ListPage from '../components/ListPage'
import PageContent from '../components/PageContent'
import ResultCount, { CountLabel } from '../components/ResultCount'
import { useWindowedCatalog } from '../query/useWindowedCatalog'
import { toScopedVideoCardPage, type ScopedVideoCard, type ScopedVideoCardPage } from '@shared/cardProjection'
import NoteFilterDialog from '../notes/NoteFilterDialog'
import { filters, hiddenNoteFilters, noteFilters, noteKinds } from '../notes/noteFilters'
import { useNoteSelection } from '../notes/NoteSelection'
import AppliedFilterBar from '../components/AppliedFilterBar'
import FilterTrigger from '../components/FilterTrigger'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { LibraryBig, SearchX } from 'lucide-react'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { useScrollContainerMemory } from '../hooks/useScrollContainerMemory'
import { navigateToVideoDetail } from '../listView/listNavigation'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import NoteList from '../notes/NoteList'
import { useNotePage } from '../notes/noteQueries'
import NotePager, { notePageSize } from '../notes/NotePager'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import Button from '../components/Button'
import LibraryName from '../components/LibraryName'
import EmptyState from '../components/EmptyState'
import ListSurface from '../components/ListSurface'
import ListToolbar from '../components/ListToolbar'
import VirtualPosterGrid from '../components/VirtualPosterGrid'
import { UI_ICON_SM } from '../components/iconDefaults'
import { useDebounce } from '../hooks/useDebounce'
import {
  GLOBAL_SEARCH_LIBRARY_PARAM,
  canonicalizeGlobalSearchParams,
  globalSearchInputFromParams,
  globalSearchLibraryIdsParam,
  globalSearchQueryHash,
  parseGlobalSearchLibraryIds
} from '../listView/globalSearchState'
import { LIST_PARAM, patchSearchParams } from '../listView/listQueryParams'
import styles from './GlobalSearchPage.module.css'
import { homeKeys, mediaLibraryKeys } from '../query/queryKeys'
import { mediaLibraryIdentityStyle } from '../components/mediaLibraryIdentity'

const PAGE_SIZE = 120

export default function GlobalSearchPage(): JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { session } = useDesktopSession()
  const urlQ = searchParams.get(LIST_PARAM.q) ?? ''
  const [searchInput, setSearchInput] = useState(urlQ)
  const debouncedSearch = useDebounce(searchInput, 250)
  const selectedLibraryIds = useMemo(
    () => parseGlobalSearchLibraryIds(searchParams.get(GLOBAL_SEARCH_LIBRARY_PARAM)),
    [searchParams]
  )
  const queryHash = useMemo(() => globalSearchQueryHash(searchParams), [searchParams])

  useEffect(() => {
    const canonical = canonicalizeGlobalSearchParams(searchParams)
    if (canonical.toString() !== searchParams.toString()) {
      setSearchParams(canonical, { replace: true })
    }
  }, [searchParams, setSearchParams])

  useEffect(() => setSearchInput(urlQ), [urlQ])

  useEffect(() => {
    const q = debouncedSearch.trim()
    if (q === urlQ.trim()) return
    setSearchParams(
      (current) => patchSearchParams(current, { [LIST_PARAM.q]: q || null, [LIST_PARAM.noteOffset]: null }),
      { replace: true }
    )
  }, [debouncedSearch, setSearchParams, urlQ])

  const includeArchived = searchParams.get(LIST_PARAM.searchCategory) === 'notes' && searchParams.get(LIST_PARAM.noteHidden) === '1'
  const librariesQuery = useQuery({
    queryKey: includeArchived ? mediaLibraryKeys.fullList() : mediaLibraryKeys.activeList(),
    queryFn: () => api.mediaLibraries.list({ includeArchived })
  })
  const resultsQuery = useWindowedCatalog<ScopedVideoCard, ScopedVideoCardPage>(
    homeKeys.search(queryHash), PAGE_SIZE,
    async offset => toScopedVideoCardPage(await api.home.search(globalSearchInputFromParams(searchParams, { limit: PAGE_SIZE, offset }))), Boolean(urlQ.trim())
  )
  const showNotes = searchParams.get(LIST_PARAM.searchCategory) === 'notes'
  const offset = Math.max(0, Number.parseInt(searchParams.get(LIST_PARAM.noteOffset) ?? '0', 10) || 0)
  const catalogId = session.catalogId ?? ''
  const [filterOpen, setFilterOpen] = useState(false)
  const filterButton = useRef<HTMLButtonElement>(null)
  function filter(key: string, value: string | null) {
    const remove = key === LIST_PARAM.noteKind ? hiddenNoteFilters(value) : []
    setSearchParams(prev => patchSearchParams(prev, {
      ...Object.fromEntries(remove.map(field => [field, null])), [key]: value, [LIST_PARAM.noteOffset]: null
    }), { replace: true })
  }
  function clearFilters() {
    setSearchParams(prev => patchSearchParams(prev, Object.fromEntries(
      [...filters, LIST_PARAM.noteOffset].map(field => [field, null]))), { replace: true })
  }
  const { query, chips } = noteFilters(searchParams, filter, librariesQuery.data)
  const criteria = { ...query, search: urlQ.trim(), global: true, libraryIds: selectedLibraryIds }
  const selectedNotes = useNoteSelection(catalogId, JSON.stringify([catalogId, showNotes, criteria]), offset, false, true)
  const notes = useNotePage(showNotes || urlQ.trim() ? catalogId : '', { ...criteria, offset, limit: notePageSize })
  const { ref } = useScrollContainerMemory('global-search-notes:' + queryHash + ':' + offset)
  function category(value: string | null) {
    setSearchParams(prev => patchSearchParams(prev, { [LIST_PARAM.searchCategory]: value }), { replace: true })
  }
  const videos = resultsQuery.items
  const total = resultsQuery.total
  const source = useMemo<FilmQueueSource>(() => ({
    kind: 'catalog', scope: { kind: 'all', ...(selectedLibraryIds.length && { libraryIds: selectedLibraryIds }) },
    query: { search: urlQ.trim(), sortBy: 'add_time', sortDir: 'desc' }
  }), [selectedLibraryIds, urlQ])
  const selection = useRangeSelection(videos, queryHash + String(showNotes), { window: resultsQuery.window })
  const detailLibraryIds = useMemo(
    () => new Map(videos.map((video) => [video.id, video.preferredLibraryId])),
    [videos]
  )

  const toggleLibrary = (libraryId: number): void => {
    const next = selectedLibraryIds.includes(libraryId)
      ? selectedLibraryIds.filter((id) => id !== libraryId)
      : [...selectedLibraryIds, libraryId]
    setSearchParams(
      (current) =>
        patchSearchParams(current, {
          [GLOBAL_SEARCH_LIBRARY_PARAM]: globalSearchLibraryIdsParam(next), [LIST_PARAM.noteOffset]: null
        }),
      { replace: true }
    )
  }

  const searching = resultsQuery.loading || (resultsQuery.isFetching && total === 0)
  const hasQuery = Boolean(urlQ.trim())
  const searchSettled = searchInput.trim() === urlQ.trim()

  return (
    <ListPage >
      <PageHeader className={styles.header} role="group" aria-label="搜索工具栏">
        <ListToolbar
          filter={showNotes && <FilterTrigger ref={filterButton} active={!!chips.length} open={filterOpen} onClick={() => setFilterOpen(true)} />}
          selection={showNotes ? selectedNotes.toolbar : selection.selectionMode && <FilmSelectionBar source={source} values={selection.selectedIds}
            clear={selection.clearSelection} reading={selection.selectingRange} />}
          actions={hasQuery && !showNotes && total > 0 && <FilmPlayButtons selection={{ source }} filtered disabled={!searchSettled} />}
          search={{
            value: searchInput,
            placeholder: '搜索番号、标题、演员或笔记…',
            ariaLabel: '跨媒体库搜索',
            onChange: setSearchInput
          }}
          resultCount={
            hasQuery && !showNotes ? (
              <ResultCount width="media" aria-live="polite">
                <CountLabel total={searchSettled ? resultsQuery.knownTotal : undefined} unit="部"
                  failed={searchSettled && Boolean(resultsQuery.error)} />
              </ResultCount>
            ) : null
          }
        />
        {catalogId && <SegmentedControl aria-label="搜索结果分类" variant="subtle">
          <SegmentedOption aria-label="影片结果" selected={!showNotes} onClick={() => category(null)}>
            影片 {resultsQuery.knownTotal ?? '…'}
          </SegmentedOption>
          <SegmentedOption aria-label="笔记结果" selected={showNotes} onClick={() => category('notes')}>
            笔记 {notes.data?.total ?? '…'}
          </SegmentedOption>
        </SegmentedControl>}
        {showNotes ? <>
          <SegmentedControl aria-label="笔记分类" variant="subtle">
            {Object.entries({ '': '全部', ...noteKinds }).map(([key, label]) =>
              <SegmentedOption key={key} selected={(query.kind ?? '') === key}
                onClick={() => filter(LIST_PARAM.noteKind, key || null)}>{label}</SegmentedOption>)}
          </SegmentedControl>
          <AppliedFilterBar items={chips} onClear={clearFilters} />
        </> : <div className={styles.filters} role="group" aria-label="按媒体库筛选">
          <span className={styles.filterLabel}>媒体库</span>
          <Button
            className={styles.libraryFilter}
            size="sm"
            variant="ghost"
            aria-pressed={selectedLibraryIds.length === 0}
            onClick={() =>
              setSearchParams(
                (current) =>
                  patchSearchParams(current, { [GLOBAL_SEARCH_LIBRARY_PARAM]: null, [LIST_PARAM.noteOffset]: null }),
                { replace: true }
              )
            }
          >
            全部
          </Button>
          <div className={styles.libraryFilters}>
            {(librariesQuery.data ?? []).map((library) => {
              const selected = selectedLibraryIds.includes(library.id)
              return (
                <Button
                  key={library.id}
                  title={library.name}
                  aria-label={library.name}
                  className={styles.libraryFilter}
                  size="sm"
                  variant="ghost"
                  aria-pressed={selected}
                  onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
                  onClick={() => toggleLibrary(library.id)}
                >
                  <span
                    className={styles.libraryDot}
                    style={mediaLibraryIdentityStyle(library.color)}
                    aria-hidden
                  />
                  <LibraryName name={library.name} />
                </Button>
              )
            })}
          </div>
        </div>}
      </PageHeader>

      {showNotes && catalogId ? <>
        {filterOpen && <NoteFilterDialog global params={searchParams} anchorRef={filterButton} close={() => setFilterOpen(false)}
          setFilter={filter} reset={clearFilters} total={notes.data?.total} libraries={librariesQuery.data ?? []} />}
        {selectedNotes.modal}
        <ListSurface variant="scroll" scrollRef={ref}>
          {notes.isLoading && <EmptyState loading title="正在搜索笔记…" />}
          {notes.error && <EmptyState title="搜索笔记失败" description={notes.error.message}>
            <Button size="sm" onClick={() => notes.refetch()}>重新搜索</Button>
          </EmptyState>}
          {notes.data?.total === 0 && <EmptyState title="没有匹配的笔记" description="可搜索笔记标题、正文和标签。" />}
          {notes.data && <NoteList items={notes.data.items} catalogId={catalogId} selection={selectedNotes} center={{ mixed: true, updated: false, global: true }}
            onFilm={note => note.videoId && navigateToVideoDetail(navigate, location, note.videoId, {
              libraryId: note.libraryId ?? undefined
            })} />}
        </ListSurface>
        {notes.data && <NotePager total={notes.data.total} offset={offset} move={next => setSearchParams(prev =>
          patchSearchParams(prev, { [LIST_PARAM.noteOffset]: next ? String(next) : null }), { replace: true })} />}
      </> : <ListSurface variant="fill" withInner={false}>
        {!hasQuery ? (
          <PageContent >
            <EmptyState
              icon={<LibraryBig {...UI_ICON_SM} aria-hidden />}
              title="跨媒体库搜索"
              description="输入番号、标题、演员名称或笔记关键词开始搜索。"
            />
          </PageContent>
        ) : searching ? (
          <PageContent >
            <EmptyState loading title="搜索中…" />
          </PageContent>
        ) : Boolean(resultsQuery.error) && total === 0 ? (
          <PageContent >
            <EmptyState
              icon={<SearchX {...UI_ICON_SM} aria-hidden />}
              title="搜索失败"
              description="读取跨媒体库结果时发生错误。"
            >
              <Button size="sm" onClick={() => void resultsQuery.retry()}>
                重新搜索
              </Button>
            </EmptyState>
          </PageContent>
        ) : total === 0 ? (
          <PageContent >
            <EmptyState
              icon={<SearchX {...UI_ICON_SM} aria-hidden />}
              title="没有匹配的影片"
              description="尝试其它关键词或放宽媒体库筛选。"
            />
          </PageContent>
        ) : (
          <FilmSource.Provider value={source}>
            <VirtualPosterGrid builtinActions="next"
              selectedIds={selection.selectedIds} selectionMode={selection.selectionMode} onToggleSelect={selection.toggleSelection}
              videos={videos}
              detailLibraryIds={detailLibraryIds}
              catalogWindow={resultsQuery.window}
              showLibraryBadges
              scrollMemoryKey={`global-search:${queryHash}`}
            />
          </FilmSource.Provider>
        )}
      </ListSurface>}
    </ListPage>
  )
}
