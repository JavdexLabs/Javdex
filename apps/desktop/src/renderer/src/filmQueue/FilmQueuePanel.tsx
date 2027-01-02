import { useEffect, useRef, useState } from 'react'
import { Film, GripVertical, ListVideo, LocateFixed, Pause, Play, SearchX, TriangleAlert, X } from 'lucide-react'
import { useInteractionLayer } from '../interaction/useInteractionLayer'
import { useQueueItemActions } from './QueueItemActions'
import { RowActionMenu } from '../components/RowActionMenu'
import { useQueueReorder } from './useQueueReorder'
import type { FilmQueueRow, FilmQueueState } from '@shared/desktop/filmQueue'
import ContinuousGrid from '../components/ContinuousGrid'
import EmptyState from '../components/EmptyState'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import { useDebounce } from '../hooks/useDebounce'
import SearchInput from '../components/SearchInput'
import GridImage from '../components/GridImage'
import IconButton from '../components/IconButton'
import DetailIconButton from '../components/DetailIconButton'
import { UI_ICON, UI_ICON_SM } from '../components/iconDefaults'
import { assetUrl } from '../api'
import { playbackTime } from '../playback/playbackTime'
import { QueueControls } from './QueueControls'
import { useFilmCommand } from './useFilmCommand'
import { useQueuePage } from './useQueuePage'
import { useFilmSelection } from './useFilmSelection'
import styles from './FilmQueuePanel.module.css'

export function FilmInfo({ row, preview }: { row: FilmQueueRow; preview?: boolean }) {
  const cover = assetUrl(row.cover_path, 320)
  const [failed, setFailed] = useState<string>()
  const version = (preview || row.resourceId != null) && row.versionName
  const label = [row.code, row.title].filter(Boolean).join(' · ') || '未命名影片'
  return <>
    <span className={styles.cover}>
      {cover && cover !== failed ? <GridImage src={cover} alt="" loading="lazy" onError={() => setFailed(cover)} /> : <Film {...UI_ICON} />}
    </span>
    <span className={styles.info}>
      <span className={styles.title} title={label}>
        <strong>{row.code || label}</strong>
        {row.code && row.title && <span>{row.title}</span>}
      </span>
      <span className={styles.subtitle}>
        {row.unavailable && <span className={styles.warning} title={row.unavailable}><TriangleAlert {...UI_ICON_SM} />{row.unavailable}</span>}
        {version && <span className={styles.version} title={version}>{version}</span>}
        {row.durationSeconds != null && <time>{playbackTime(row.durationSeconds).replace(/^00:/, '')}</time>}
      </span>
    </span>
  </>
}

export function QueuePosition({ current, phase, failure, position }: {
  current: boolean; phase?: string; failure?: string | null; position: number
}) {
  if (failure) return <TriangleAlert {...UI_ICON_SM} />
  if (!current) return position
  if (phase === 'playing') return <span className={styles.wave}><i /><i /><i /></span>
  if (phase === 'paused') return <Pause {...UI_ICON_SM} fill="currentColor" />
  return <Play {...UI_ICON_SM} fill="currentColor" />
}

export default function FilmQueuePanel({ state, docked, fullscreen, close, showDetail, phase }: {
  phase?: import('@shared/desktop/playback').PlaybackSnapshot['phase']
  state: FilmQueueState; docked: boolean; fullscreen: boolean; close: () => void
  showDetail: (row: FilmQueueRow) => void
}) {
  const [search, setSearch] = useState('')
  const [location, setLocation] = useState(0)
  const command = useFilmCommand()
  const initial = useRef(Math.max(0, state.index - 1))
  const delayed = useDebounce(search.trim(), 120)
  const term = search ? delayed : ''
  const first = term ? 0 : initial.current
  const page = useQueuePage(state, first, term)
  const empty = !state.total || (!page.total && !page.error && !page.loading)
  const scope = 'queue-panel:' + state.catalogId
  const selection = useFilmSelection(scope)
  const actions = useQueueItemActions(state.catalogId, showDetail)
  const panel = useRef<HTMLElement>(null)
  useInteractionLayer({ enabled: docked, rootRef: panel, onDismiss: close })
  const reorder = useQueueReorder(selection, scope + term + ':' + state.revision)
  useEffect(() => { void command({ action: 'refresh' }) }, [command])
  function locate() {
    initial.current = Math.max(0, state.index - 1)
    setLocation(value => value + 1)
    setSearch('')
  }
  return <aside ref={panel} data-queue-panel="" className={styles.panel} aria-label="影片播放队列" data-docked={docked || undefined}
    data-playback-overlay-surface={fullscreen || undefined} onKeyDown={event => {
      if (event.key.startsWith('Arrow')) event.stopPropagation()
    }}>
    <div className={styles.header}>
      <strong>正在播放</strong>
      <span>{state.index >= 0 ? `${(state.index + 1).toLocaleString('zh-CN')} / ${state.total.toLocaleString('zh-CN')}` : `${state.total} 部`}</span>
      {term && <span>匹配 {page.total} 部</span>}
      {search && <IconButton label="清空搜索" onClick={() => setSearch('')} icon={<X {...UI_ICON_SM} />} />}
      <DetailIconButton compact icon={<LocateFixed {...UI_ICON} />} label="定位当前影片" onClick={locate} />
      <IconButton label="关闭正在播放" icon={<X {...UI_ICON} />} onClick={close} />
    </div>
    <div className={styles.tools}>
      <SearchInput aria-label="搜索队列影片" value={search} onChange={event => setSearch(event.target.value)}
        variant="toolbar" fullWidth placeholder="搜索番号或片名" />
      <QueueControls active={!!phase} state={state} selection={selection} />
    </div>
    <div ref={reorder.scroll} className={styles.list} {...reorder.handlers}>
      {empty ? <EmptyState variant="fill" icon={term ? <SearchX {...UI_ICON} /> : <ListVideo {...UI_ICON} />}
        title={<span role="status">{term ? '没有匹配的影片' : '暂无待播放影片'}</span>}
        description={term ? '可以换个番号或片名试试。' : undefined} />
        : <ContinuousGrid scrollRef={reorder.scroll} remember={false} scope={JSON.stringify([scope, term, location])} initialIndex={first} window={page.window}
          label="播放顺序" itemKey={row => row.id} itemHeight={64} gap={2}
          renderItem={(row, index) => {
            const current = state.current?.videoId === row.id
            const failure = row.unavailable || (state.manualFailure?.videoId === row.id ? state.manualFailure.reason
              : state.failures.find(item => item.videoId === row.id)?.reason)
            const status = current && (phase === 'playing' ? '播放中' : phase === 'paused' ? '已暂停' : state.ended ? '播放完毕' : '待播')
            const selected = selection.values.has(row.id)
            const identity = row.code || row.title || row.position
            const last = index === page.total - 1
            return <div className={styles.row} aria-current={current || undefined} data-selected={selected || undefined}
              data-film-row={row.id} data-last={last || undefined} data-selecting={!!selection.values.size || undefined}
              data-drop={reorder.marker === row.id ? 'before' : last && reorder.marker === null ? 'after' : undefined}>
              <span className={styles.number} aria-hidden>
                <QueuePosition current={current} phase={phase} failure={failure} position={row.position} />
              </span>
              <span className={styles.handle} title="拖动调序" aria-hidden onPointerDown={event => reorder.begin(event, row.id)}>
                <GripVertical {...UI_ICON} />
              </span>
              <button type="button" className={styles.play} aria-label={'播放 ' + identity}
                aria-description={[`第 ${row.position} 部`, failure || status].filter(Boolean).join(' · ')}
                onClick={() => void command({ action: 'pick', videoId: row.videoId })}>
                <FilmInfo row={failure ? { ...row, unavailable: failure } : row} />
              </button>
              <label className={styles.check}>
                <Checkbox aria-label={'选择 ' + identity} checked={selected} readOnly
                  onClick={event => void selection.toggle(row, event)} />
              </label>
              <RowActionMenu identity={String(identity)} items={actions.menu(row)} key={row.id} />
            </div>
          }} />}
    </div>
    {actions.dialog}
  </aside>
}
