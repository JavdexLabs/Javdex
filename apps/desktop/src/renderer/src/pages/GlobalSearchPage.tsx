import PageHeader from '../components/PageHeader'
import ListPage from '../components/ListPage'
import PageContent from '../components/PageContent'
import ResultCount, { CountLabel } from '../components/ResultCount'
import { useWindowedCatalog } from '../query/useWindowedCatalog'
import { toScopedVideoCardPage, type ScopedVideoCard, type ScopedVideoCardPage } from '@shared/cardProjection'
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { LibraryBig, SearchX } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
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
      (current) => patchSearchParams(current, { [LIST_PARAM.q]: q || null }),
      { replace: true }
    )
  }, [debouncedSearch, setSearchParams, urlQ])

  const librariesQuery = useQuery({
    queryKey: mediaLibraryKeys.activeList(),
    queryFn: () => api.mediaLibraries.list()
  })
  const resultsQuery = useWindowedCatalog<ScopedVideoCard, ScopedVideoCardPage>(
    homeKeys.search(queryHash), PAGE_SIZE,
    async offset => toScopedVideoCardPage(await api.home.search(globalSearchInputFromParams(searchParams, { limit: PAGE_SIZE, offset }))), Boolean(urlQ.trim())
  )
  const videos = resultsQuery.items
  const total = resultsQuery.total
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
          [GLOBAL_SEARCH_LIBRARY_PARAM]: globalSearchLibraryIdsParam(next)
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
          search={{
            value: searchInput,
            placeholder: '跨媒体库搜索番号、标题或演员（含别名）…',
            ariaLabel: '跨媒体库搜索',
            onChange: setSearchInput
          }}
          resultCount={
            hasQuery ? (
              <ResultCount width="media" aria-live="polite">
                <CountLabel total={searchSettled ? resultsQuery.knownTotal : undefined} unit="部"
                  failed={searchSettled && Boolean(resultsQuery.error)} />
              </ResultCount>
            ) : null
          }
        />
        <div className={styles.filters} role="group" aria-label="按媒体库筛选">
          <span className={styles.filterLabel}>媒体库</span>
          <Button
            className={styles.libraryFilter}
            size="sm"
            variant="ghost"
            aria-pressed={selectedLibraryIds.length === 0}
            onClick={() =>
              setSearchParams(
                (current) =>
                  patchSearchParams(current, { [GLOBAL_SEARCH_LIBRARY_PARAM]: null }),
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
        </div>
      </PageHeader>

      <ListSurface variant="fill" withInner={false}>
        {!hasQuery ? (
          <PageContent >
            <EmptyState
              icon={<LibraryBig {...UI_ICON_SM} aria-hidden />}
              title="跨媒体库搜索"
              description="输入番号、标题或演员名称开始搜索。"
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
          <VirtualPosterGrid
            videos={videos}
            detailLibraryIds={detailLibraryIds}
            catalogWindow={resultsQuery.window}
            showLibraryBadges
            scrollMemoryKey={`global-search:${queryHash}`}
          />
        )}
      </ListSurface>
    </ListPage>
  )
}
