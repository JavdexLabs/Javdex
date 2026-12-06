import PageHeader from '../components/PageHeader'
import ListPage from '../components/ListPage'
import ResultCount from '../components/ResultCount'
import ContinuousGrid from '../components/ContinuousGrid'
import FacetCard, { facetCardHeight } from '../components/FacetCard'
import { useCallback, useEffect, useState } from 'react'
import { useLocation, useMatch, useNavigate } from 'react-router-dom'
import { Building2, Plus, SearchX } from 'lucide-react'
import type {
  ClassificationListSortBy,
  OrganizationRole,
  OrganizationUpdateInput
} from '@shared/classificationTypes'
import { api, assetUrl } from '../api'
import { FACET_LABEL } from '../facet'
import { useClassificationPage } from '../hooks/useClassificationPage'
import { useDismissOverlaysOnNavigate } from '../hooks/useDismissOverlaysOnNavigate'
import { useListSurfaceRefetch } from '../hooks/useListSurfaceRefetch'
import { useScrollContainerMemory } from '../hooks/useScrollContainerMemory'
import { useToast } from '../components/Toast'
import ListToolbar from '../components/ListToolbar'
import ListSurface from '../components/ListSurface'
import EmptyState from '../components/EmptyState'
import SortSwitch, { type SortSwitchOption } from '../components/SortSwitch'
import AppliedFilterBar, { type AppliedFilterItem } from '../components/AppliedFilterBar'
import OrganizationEditModal from '../components/OrganizationEditModal'
import { UI_ICON_SM } from '../components/iconDefaults'
import { CLASSIFICATION_PAGE_SIZE } from '../listView/listQueryParams'
import { navigateToOrganizationDetail } from '../listView/listNavigation'
import { ROUTE_MATCH } from '../listView/routePaths'
import { organizationKeys } from '../query/queryKeys'
import Button from '../components/Button'

const SORT_OPTIONS: SortSwitchOption<ClassificationListSortBy>[] = [
  { value: 'video_count', label: '影片', title: '关联影片数量' },
  { value: 'updated_at', label: '更新', title: '最近更新时间' }
]

interface Props {
  role: OrganizationRole
}

export default function OrganizationListPage({ role }: Props): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const detailOpen = Boolean(
    useMatch({ path: ROUTE_MATCH.organizationDetailOpen, end: false })
  )
  const label = FACET_LABEL[role]
  const [createOpen, setCreateOpen] = useState(false)
  const {
    query: listQuery, queryHash, urlQ, searchInput, setSearchInput, sortBy, sortDir,
    patchSort, loading, total, offset, move, window
  } = useClassificationPage(role, hash => organizationKeys.list(role, hash),
    input => api.organizations.page({ ...input, role }))
  const { ref: scrollRef, showScrollToTop, scrollToTop } = useScrollContainerMemory(
    `facet:${queryHash}`
  )

  useEffect(() => {
    if (listQuery.isError && listQuery.error) {
      toast.show(String((listQuery.error as Error).message ?? listQuery.error), 'error')
    }
  }, [listQuery.error, listQuery.isError, toast])

  const refetchSilent = useCallback(() => void listQuery.refetch(), [listQuery])
  const dismissCreate = useCallback(() => setCreateOpen(false), [])
  useListSurfaceRefetch(detailOpen, refetchSilent)
  useDismissOverlaysOnNavigate(dismissCreate, location.pathname)

  const sortIsDefault = sortBy === 'video_count' && sortDir === 'desc'
  const appliedFilters: AppliedFilterItem[] = sortIsDefault
    ? []
    : [
        {
          key: 'sort',
          label: `排序：${sortBy === 'video_count' ? '影片数量' : '最近更新'}${sortDir === 'asc' ? '正序' : '倒序'}`,
          onRemove: () => patchSort('video_count', 'desc')
        }
      ]

  const createOrganization = async (input: OrganizationUpdateInput): Promise<void> => {
    const id = await api.organizations.create({ ...input, role })
    setCreateOpen(false)
    toast.show(`已新增${label}`, 'success')
    void listQuery.refetch()
    navigateToOrganizationDetail(navigate, location, role, id)
  }

  return (
    <ListPage >
      <PageHeader >
        <ListToolbar
          search={{
            value: searchInput,
            placeholder: `搜索${label}主名或别名…`,
            ariaLabel: `搜索${label}`,
            onChange: setSearchInput
          }}
          controls={
            <>
              <SortSwitch
                label="排序"
                options={SORT_OPTIONS}
                value={sortBy}
                dir={sortDir}
                compact
                onChange={patchSort}
              />
              <Button type="button" variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                <Plus {...UI_ICON_SM} aria-hidden />
                新增
              </Button>
            </>
          }
          resultCount={
            <ResultCount width="facet" aria-live="polite">
              共 {total ?? '…'} 个{label}
            </ResultCount>
          }
        />
        <AppliedFilterBar
          items={appliedFilters}
          onClear={() => patchSort('video_count', 'desc')}
        />
      </PageHeader>

      <ListSurface
        variant="scroll"
        scrollRef={scrollRef}
        showScrollToTop={showScrollToTop}
        onScrollToTop={scrollToTop}
      >
        {loading ? (
          <EmptyState loading />
        ) : listQuery.isError && !total ? (
          <EmptyState title={`${label}加载失败`} description={String(listQuery.error?.message)}>
            <Button onClick={() => void listQuery.refetch()} disabled={listQuery.isFetching}>重试</Button>
          </EmptyState>
        ) : !total ? (
          <EmptyState
            icon={urlQ ? <SearchX {...UI_ICON_SM} aria-hidden /> : <Building2 {...UI_ICON_SM} aria-hidden />}
            title={urlQ ? `没有匹配的${label}` : `暂无${label}资料`}
            description={urlQ ? '调整搜索关键词后再试。' : '可手动新增，或在影片编辑时就地创建。'}
          />
        ) : (
          <ContinuousGrid window={window} scope={`facet:${queryHash}`} label="分类" minWidth={200} itemHeight={width => facetCardHeight(width, 'organization')} pageSize={CLASSIFICATION_PAGE_SIZE} initialIndex={offset} onAnchor={index => move(Math.floor(index / CLASSIFICATION_PAGE_SIZE) * CLASSIFICATION_PAGE_SIZE)} itemKey={item => item.id} renderItem={item => (
            <FacetCard key={item.id} kind="organization" name={item.mainName}
              imageUrl={assetUrl(item.imagePath ?? item.fallbackCoverPath, 640)}
              fallbackImage={!item.imagePath && Boolean(item.fallbackCoverPath)}
              placeholder={<Building2 {...UI_ICON_SM} />} videoCount={item.videoCount}
              onOpen={() => navigateToOrganizationDetail(navigate, location, role, item.id)} />
          )} />
        )}
      </ListSurface>

      {createOpen ? (
        <OrganizationEditModal
          role={role}
          onCancel={() => setCreateOpen(false)}
          onSave={createOrganization}
        />
      ) : null}
    </ListPage>
  )
}
