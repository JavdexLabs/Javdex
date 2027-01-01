import { useEffect } from 'react'
import { Outlet, useMatch } from 'react-router-dom'
import { ListVideo } from 'lucide-react'
import { ROUTE_MATCH } from '../listView/routePaths'
import DetailPane, { DetailPaneOverlay, DetailTitleInfo } from '../components/DetailPane'
import DetailActionBar from '../components/DetailActionBar'
import DetailScrollBody from '../components/DetailScrollBody'
import PlaylistCover from '../components/PlaylistCover'
import EmptyState from '../components/EmptyState'
import { UI_ICON } from '../components/iconDefaults'
import styles from '../pages/PlaylistDetailPage.module.css'
import title from '../components/DetailTitle.module.css'
import { useFilmQueue } from './useFilmQueue'
import { useFilmCommand } from './useFilmCommand'
import { useQueuePage } from './useQueuePage'
import { useQueueItemActions } from './QueueItemActions'
import { useFilmSelection } from './useFilmSelection'
import { QueueControls } from './QueueControls'
import { useRelatedVideoOffset } from '../hooks/useRelatedVideoOffset'
import ContinuousPosterGrid from '../components/ContinuousPosterGrid'
import PosterCard from '../components/PosterCard'
import Button from '../components/Button'

export default function NowPlayingPage() {
  const state = useFilmQueue()
  const command = useFilmCommand()
  const nested = Boolean(useMatch({ path: ROUTE_MATCH.playlistVideoStack, end: false }))
  const scope = 'now-playing:' + (state?.catalogId ?? '')
  const { offset, move, align } = useRelatedVideoOffset(state ? scope : null)
  const page = useQueuePage(state, offset)
  const selection = useFilmSelection(scope)
  const actions = useQueueItemActions(state?.catalogId ?? '')
  useEffect(() => align(!!state, state?.total ?? 0), [align, state])
  useEffect(() => { if (!nested) void command({ action: 'refresh' }) }, [command, nested])
  return <DetailPane stacked={nested} titleAccessory={<DetailTitleInfo name="正在播放" total={state?.total ?? null} />}>
    <DetailScrollBody>
      <div className={styles.root} data-now-playing>
        <div className={styles.head} data-builtin>
          <PlaylistCover variant="detail" playlist={{ name: '正在播放', local_kind: 'now_playing' }} />
          <div className={styles.main}>
            <div className={title.heading}>
              <div className={title.identity}>
                <h1 className={title.title}>正在播放</h1>
                <div className={styles.metaRow}>
                  <span className={styles.metaBadge}>仅此设备</span>
                  {!!state?.total && <span className={styles.metaBadge}>{state.ended ? '播放完毕' : state.index >= 0
                    ? `第 ${state.index + 1} 部 · 共 ${state.total} 部` : '尚未播放'}</span>}
                </div>
              </div>
              {!!state?.total && <DetailActionBar ariaLabel="正在播放" variant="inline">
                <QueueControls state={state} selection={selection} />
              </DetailActionBar>}
            </div>
          </div>
        </div>
        {!state || page.loading ? <EmptyState loading /> : !state.total ? <EmptyState icon={<ListVideo {...UI_ICON} />}
          title="暂无待播放影片" description="播放影片，或在海报上选择「下一部播放」。" />
          : page.error && !page.total ? <EmptyState title="播放队列读取失败" description={page.error}>
            <Button onClick={page.reload}>重试</Button>
          </EmptyState>
          : <ContinuousPosterGrid window={page.window} scope={scope} initialIndex={offset} onAnchor={move}
            renderPoster={row => <PosterCard video={row} detailLibraryId={row.libraryId ?? undefined}
              queueItem={{ position: row.position, current: state.current?.videoId === row.id, unavailable: row.unavailable, actions: actions.menu(row) }}
              selected={selection.values.has(row.id)} selectionMode={selection.values.size > 0} onToggleSelect={selection.toggle}
              onOpen={() => { void command({ action: 'pick', videoId: row.id }) }} />} />}
      </div>
    </DetailScrollBody>
    {actions.dialog}
    {nested && <DetailPaneOverlay><Outlet /></DetailPaneOverlay>}
  </DetailPane>
}
