import { ExportClipLists } from './ExportNotes'
import ListDetailShell from '../components/ListDetailShell'
import { ROUTE_MATCH } from '../listView/routePaths'
import { clipPlaylistPath } from '../listView/playlistRoutes'
import { useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useClipPlaylists } from './noteQueries'
import { Film, LayoutGrid, List, Plus, RefreshCw } from 'lucide-react'
import { formatNoteTime } from '@shared/videoNoteTime'
import type { ClipPlaylist } from '@shared/clipPlaylists'
import Button from '../components/Button'
import EmptyState from '../components/EmptyState'
import IconButton from '../components/IconButton'
import ListPage from '../components/ListPage'
import ListSurface from '../components/ListSurface'
import ListToolbar from '../components/ListToolbar'
import PageHeader from '../components/PageHeader'
import ClipPlaylistCover from './ClipPlaylistCover'
import PlaylistKindSwitch from '../components/PlaylistKindSwitch'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { useScrollContainerMemory } from '../hooks/useScrollContainerMemory'
import { LIST_PARAM as P, patchSearchParams } from '../listView/listQueryParams'
import ClipPlaylistDialog from './ClipPlaylistDialog'
import card from '../components/PlaylistCard.module.css'
import styles from './ClipPlaylists.module.css'

function Summary({ item }: { item: ClipPlaylist }) {
  return <div className={card.main}>
    <div className={card.name}>{item.name}</div>
    <div className={card.meta}>
      {item.rule && '智能 · '}{item.total} 段 · {formatNoteTime(item.durationMs)}
      {item.invalidRule ? ' · 条件已失效' : item.unavailable > 0 && ` · ${item.unavailable} 段需处理`}
    </div>
    <div className={card.description}>{item.description && item.description + ' · '}更新于 {new Date(item.updatedAt).toLocaleDateString()}</div>
  </div>
}

export function ClipPlaylistsShell() {
  const { session, catalogReadsEnabled } = useDesktopSession()
  if (!session.catalogId || !catalogReadsEnabled) return null
  return <ListDetailShell key={session.catalogId} detailMatchPath={ROUTE_MATCH.clipPlaylistDetail} list={<ClipPlaylists />} />
}

function ClipPlaylists() {
  const navigate = useNavigate()
  const location = useLocation()
  const { session, catalogReadsEnabled } = useDesktopSession()
  const [exporting, setExporting] = useState(false)
  const [creating, setCreating] = useState(false)
  const [params, setParams] = useSearchParams()
  const search = params.get(P.clipSearch) ?? ''
  const grid = params.get(P.clipView) === 'grid'
  const { ref } = useScrollContainerMemory('clipLists:' + session.catalogId + ':' + search + ':' + grid)
  const lists = useClipPlaylists()
  if (!session.catalogId || !catalogReadsEnabled) return null
  const shown = lists.data?.filter(row => (row.name + ' ' + row.description).toLowerCase().includes(search.trim().toLowerCase()))
  const set = (key: string, value: string | null) => setParams(prev => patchSearchParams(prev, { [key]: value }), { replace: true })
  return <ListPage>
    <PageHeader role="group" aria-label="片段清单工具栏">
      <ListToolbar leading={<PlaylistKindSwitch clips />}
        search={{ value: search, placeholder: '搜索片段清单…', ariaLabel: '搜索片段清单', onChange: value => set(P.clipSearch, value || null) }}
        controls={<>
          <IconButton label={grid ? '列表视图' : '网格视图'} icon={grid ? <List size={15} /> : <LayoutGrid size={15} />}
            onClick={() => set(P.clipView, grid ? null : 'grid')} />
          <IconButton label="刷新片段清单" icon={<RefreshCw size={15} />} onClick={() => void lists.refetch()} />
        </>}
        actions={<>
          <Button size="sm" disabled={!shown?.length} onClick={() => setExporting(true)}>导出清单</Button>
          <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
            <Plus size={14} aria-hidden />新建片段清单
          </Button>
        </>} />
    </PageHeader>
    <ListSurface variant="scroll" scrollRef={ref}>
      {lists.error ? <EmptyState title="片段清单读取失败" description={lists.error.message} /> :
        !shown?.length ? <EmptyState icon={<Film size={22} />} title={lists.isLoading ? '正在读取清单…' :
          search ? '没有匹配的片段清单' : '暂无片段清单'}
          description={search ? '调整搜索词后再试。' : '新建清单后，可从笔记中心或播放器加入时间段。'} /> :
          <div className={styles.lists} data-grid={grid || undefined}>
            {shown.map(item => <button type="button" className={card.root} key={item.id}
              onClick={() => navigate({ pathname: clipPlaylistPath(item.id), search: location.search })}
              data-compact={!grid || undefined} aria-label={'打开片段清单 ' + item.name}>
              <ClipPlaylistCover item={item} catalogId={session.catalogId!} grid={grid} />
              <Summary item={item} />
            </button>)}
          </div>}
    </ListSurface>
    {exporting && <ExportClipLists catalogId={session.catalogId} items={shown ?? []} close={() => setExporting(false)} />}
    {creating && <ClipPlaylistDialog catalogId={session.catalogId} close={() => setCreating(false)} />}
  </ListPage>
}
