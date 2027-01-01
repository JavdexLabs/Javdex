import { useEffect, useRef, useState } from 'react'
import { Film, GripVertical, Play, TriangleAlert, X } from 'lucide-react'
import { useInteractionLayer } from '../interaction/useInteractionLayer'
import { useQueueItemActions } from './QueueItemActions'
import { QueueRowMenu } from './QueueRowMenu'
import { useQueueReorder } from './useQueueReorder'
import type { FilmQueueRow, FilmQueueState } from '@shared/desktop/filmQueue'
import ContinuousGrid from '../components/ContinuousGrid'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import { useDebounce } from '../hooks/useDebounce'
import SearchInput from '../components/SearchInput'
import GridImage from '../components/GridImage'
import IconButton from '../components/IconButton'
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
  return <>
    <span className={styles.cover}>
      {cover && cover !== failed ? <GridImage src={cover} alt="" loading="lazy" onError={() => setFailed(cover)} /> : <Film {...UI_ICON} />}
    </span>
    <span className={styles.info}>
      <span className={styles.title} title={row.title || row.code}>
        {row.code && <strong>{row.code}</strong>}{row.title || (!row.code && '未命名影片')}
      </span>
      <span className={styles.subtitle}>
        {row.unavailable && <span className={styles.warning} title={row.unavailable}><TriangleAlert {...UI_ICON_SM} />{row.unavailable}</span>}
        {(preview || row.resourceId) && row.versionName && <span>{row.versionName}</span>}
        {row.durationSeconds != null && <time>{playbackTime(row.durationSeconds).replace(/^00:/, '')}</time>}
      </span>
    </span>
  </>
}

export default function FilmQueuePanel({ state, docked, fullscreen, close, showDetail }: {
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
  return <aside ref={panel} className={styles.panel} aria-label="影片播放队列" data-docked={docked || undefined}
    data-playback-overlay-surface={fullscreen || undefined} onKeyDown={event => {
      if (event.key.startsWith('Arrow')) event.stopPropagation()
    }}>
    <div className={styles.header}>
      <strong>正在播放</strong>
      <span>{state.index >= 0 ? `${state.index + 1} / ${state.total}` : `${state.total} 部`}</span>
      <IconButton size="sm" label="关闭正在播放" icon={<X {...UI_ICON} />} onClick={close} />
    </div>
    <div className={styles.tools}>
      <SearchInput aria-label="搜索队列影片" value={search} onChange={event => setSearch(event.target.value)}
        variant="compact" fullWidth placeholder="搜索番号或片名" />
      <QueueControls state={state} selection={selection} panel onLocate={locate} />
    </div>
    <div ref={reorder.scroll} className={styles.list} {...reorder.handlers}>
    <ContinuousGrid scrollRef={reorder.scroll} remember={false} scope={JSON.stringify([scope, term, location])} initialIndex={first} window={page.window}
      label="播放顺序" itemKey={row => row.id} itemHeight={64} gap={2}
      emptyLabel={state.total ? '没有匹配的影片' : '暂无待播放影片'}
      renderItem={(row, index) => {
        const current = state.current?.videoId === row.id
        const selected = selection.values.has(row.id)
        const identity = row.code || row.title || row.position
        const last = index === page.total - 1
        return <div className={styles.row} aria-current={current || undefined} data-selected={selected || undefined}
          data-film-row={row.id} data-last={last || undefined}
          data-drop={reorder.marker === row.id ? 'before' : last && reorder.marker === null ? 'after' : undefined}>
          <span className={styles.handle} title="拖动调序" aria-hidden onPointerDown={event => reorder.begin(event, row.id)}>
            <GripVertical {...UI_ICON} />
          </span>
          <button type="button" className={styles.play} aria-label={'播放 ' + (row.code || row.title || row.position)}
            onClick={() => void command({ action: 'pick', videoId: row.videoId })}>
            <span className={styles.number}>{current ? <Play {...UI_ICON_SM} fill="currentColor" aria-label={'当前第 ' + row.position + ' 部'} /> : row.position}</span>
            <FilmInfo row={row} />
          </button>
          <Checkbox aria-label={'选择 ' + identity} className={styles.check} checked={selected} readOnly
            onClick={event => void selection.toggle(row, event)} />
          <QueueRowMenu identity={String(identity)} items={actions.menu(row)} key={row.id} />
        </div>
      }} />
    </div>
    {actions.dialog}
  </aside>
}
