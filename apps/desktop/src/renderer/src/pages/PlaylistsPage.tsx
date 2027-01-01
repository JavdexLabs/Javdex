import PlaylistKindSwitch from '../components/PlaylistKindSwitch'
import PageHeader from '../components/PageHeader'
import ListPage from '../components/ListPage'
import ResultCount, { CountLabel } from '../components/ResultCount'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useMatch, useNavigate, useSearchParams } from 'react-router-dom'
import { useTheme } from '../components/ThemeProvider'
import { ListVideo, SearchX } from 'lucide-react'
import type { PlaylistCreateInput } from '@shared/playlistTypes'
import { api } from '../api'
import { useBuiltinPlaylists, usePlaylistBrowsePage } from '../hooks/usePlaylistBrowsePage'
import ContinuousGrid from '../components/ContinuousGrid'
import { LIST_PARAM, PLAYLIST_PAGE_SIZE, parsePlaylistOffset, patchSearchParams } from '../listView/listQueryParams'
import { navigateToPlaylistDetail } from '../listView/listNavigation'
import { ROUTE_MATCH } from '../listView/routePaths'
import { useToast } from '../components/Toast'
import PlaylistCreateModal from '../components/PlaylistCreateModal'
import ListToolbar from '../components/ListToolbar'
import { useDismissOverlaysOnNavigate } from '../hooks/useDismissOverlaysOnNavigate'
import { useListSurfaceRefetch } from '../hooks/useListSurfaceRefetch'
import { useScrollContainerMemory } from '../hooks/useScrollContainerMemory'
import EmptyState from '../components/EmptyState'
import ListSurface from '../components/ListSurface'
import { UI_ICON_SM } from '../components/iconDefaults'
import Button from '../components/Button'
import PlaylistCard from '../components/PlaylistCard'
import BuiltinPlaylistSection from '../components/BuiltinPlaylistSection'
import { usePlaylistImport } from '../components/playlistImport/PlaylistImportContext'
import { onPlaylistImportCompleted } from '../components/playlistImport/events'
import styles from './PlaylistsPage.module.css'

export default function PlaylistsPage(): JSX.Element {
  const glass = useTheme().appearance.appearanceMode === 'glass'
  const navigate = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const playlistImport = usePlaylistImport()
  const detailMatch = useMatch(ROUTE_MATCH.playlistDetailOpen)
  const detailOpen = Boolean(detailMatch)
  const activeId = detailMatch ? Number(detailMatch.params.playlistId) : null
  const [searchParams, setSearchParams] = useSearchParams()
  const [showCreate, setShowCreate] = useState(false)

  const dismissOverlays = useCallback(() => {
    setShowCreate(false)
  }, [])

  useDismissOverlaysOnNavigate(dismissOverlays, location.pathname)

  const urlQ = searchParams.get(LIST_PARAM.q) ?? ''
  const context = `${location.key}:${location.pathname}:${location.search}`
  const [draft,setDraft] = useState<{context:string;value:string}>()
  const searchInput = draft?.context === context ? draft.value : urlQ
  const setSearchInput = (value:string):void => setDraft({context,value})
  useEffect(()=>{ if(draft && draft.context!==context)setDraft(undefined) },[context,draft])
  useEffect(()=>{
    if(!draft || draft.context!==context || draft.value.trim()===urlQ.trim())return
    const timer=setTimeout(()=>setSearchParams(previous=>patchSearchParams(previous,{
      [LIST_PARAM.q]:draft.value.trim() || null,[LIST_PARAM.playlistOffset]:null
    }),{replace:true}),300)
    return ()=>clearTimeout(timer)
  },[context,draft,urlQ,setSearchParams])
  const offset=parsePlaylistOffset(searchParams.get(LIST_PARAM.playlistOffset))
  const page=usePlaylistBrowsePage({search:urlQ,offset,limit:PLAYLIST_PAGE_SIZE,kind:'custom'})
  const builtins = useBuiltinPlaylists(urlQ)
  const hasBuiltins = builtins.items.length > 0
  const loading=page.loading
  const reloadCustom=page.reload, reloadBuiltins=builtins.reload
  const loadList=useCallback(() => { reloadCustom(); reloadBuiltins() }, [reloadCustom, reloadBuiltins])
  const move=useCallback((next:number)=>{
    // Search will reset the page on commit; an incidental anchor must not discard its draft.
    if (draft?.context === context && draft.value.trim() !== urlQ.trim()) return
    const normalized=parsePlaylistOffset(String(next))
    if (searchParams.get(LIST_PARAM.playlistOffset) === (normalized ? String(normalized) : null)) return
    setSearchParams(previous=>patchSearchParams(previous,{
      [LIST_PARAM.playlistOffset]:normalized ? String(normalized) : null
    }),{replace:true})
  },[context,draft,urlQ,searchParams,setSearchParams])

  const generation=useRef(0)
  useEffect(()=>{
    const token=generation.current+1
    generation.current=token
    return ()=>{ generation.current=token+1 }
  },[context])
  const refetchSilent=useCallback(()=>{ void loadList() },[loadList])
  useListSurfaceRefetch(detailOpen, refetchSilent)
  const scrollMemoryKey=`playlists:q=${urlQ}`
  const { ref: scrollRef, showScrollToTop, scrollToTop } = useScrollContainerMemory(scrollMemoryKey, false)

  useEffect(() => onPlaylistImportCompleted(() => {
    void loadList()
  }), [loadList])

  const createPlaylist = async (input: PlaylistCreateInput): Promise<void> => {
    const token=generation.current
    const newId = await api.playlists.create(input)
    if(generation.current!==token)return
    setShowCreate(false)
    toast.show('播放清单已创建', 'success')
    await loadList()
    if(generation.current===token)navigateToPlaylistDetail(navigate, location, newId)
  }

  const renderList = (): JSX.Element => {
    if (loading) {
      return <EmptyState loading />
    }
    if (page.error && !page.total) {
      return (
        <EmptyState title="播放清单加载失败" description={page.error}>
          <Button onClick={() => void loadList()}>重试</Button>
        </EmptyState>
      )
    }
    if (!page.total && !urlQ) {
      return (
        <EmptyState
          variant="compact"
          icon={<ListVideo {...UI_ICON_SM} aria-hidden />}
          title="暂无自定义清单"
          description="创建清单后，可以把影片按主题或待看计划归档。"
        />
      )
    }
    if (!page.total) {
      if (hasBuiltins) return <EmptyState variant="compact" title="没有匹配的自定义清单" />
      return (
        <EmptyState
          icon={<SearchX {...UI_ICON_SM} aria-hidden />}
          title="没有匹配的清单"
          description="调整搜索关键词后再试。"
        />
      )
    }
    return (
      <ContinuousGrid window={page.window} scope={scrollMemoryKey} label="播放清单" minWidth={260} itemHeight={112} pageSize={PLAYLIST_PAGE_SIZE} initialIndex={offset} onAnchor={index => move(Math.floor(index / PLAYLIST_PAGE_SIZE) * PLAYLIST_PAGE_SIZE)} itemKey={item => item.id} renderItem={item => (
        <PlaylistCard key={item.id} item={item} active={activeId === item.id} onOpen={() => navigateToPlaylistDetail(navigate, location, item.id)} />
      )} />
    )
  }

  return (
    <ListPage >
      <PageHeader role="group" aria-label="清单工具栏">
        <ListToolbar
          leading={<PlaylistKindSwitch />}
          search={{
            value: searchInput,
            placeholder: '搜索清单…',
            ariaLabel: '搜索清单',
            onChange: setSearchInput
          }}
          actions={
            <>
              <Button
                type="button"
                size="sm"
                variant={glass ? 'ghost' : 'default'}
                onClick={() => playlistImport.open({
                  destination: { kind: 'create' }
                })}
              >
                导入外部清单
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setShowCreate(true)}
              >
                创建清单
              </Button>
            </>
          }
          resultCount={
            <ResultCount width="media" aria-live="polite">
              <CountLabel total={page.known && builtins.total !== undefined ? page.total + builtins.total : undefined}
                unit="个" failed={Boolean(page.error || builtins.error || builtins.recentError)} />
            </ResultCount>
          }
        />
      </PageHeader>

      <ListSurface
        variant="scroll"
        scrollRef={scrollRef}
        showScrollToTop={showScrollToTop}
        onScrollToTop={scrollToTop}
      >
        {(hasBuiltins || builtins.error || builtins.recentError) && <BuiltinPlaylistSection lists={builtins} activeId={activeId}
          onOpen={id => navigateToPlaylistDetail(navigate, location, id)} />}
        <section className={styles.customSection} aria-label="我的清单">
          <h2 className={styles.sectionTitle}>
            我的清单
            <span className={styles.sectionCount}>
              <CountLabel total={page.known ? page.total : undefined} unit="个" failed={Boolean(page.error)} />
            </span>
          </h2>
          {renderList()}
        </section>
      </ListSurface>



      {showCreate && (
        <PlaylistCreateModal onCancel={() => setShowCreate(false)} onCreate={createPlaylist} />
      )}
    </ListPage>
  )
}
