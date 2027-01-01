import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { FilmSource } from '../filmQueue/FilmPlayButtons'
import { usePlayNext } from '../filmQueue/useFilmCommand'
import { useLocation, useNavigate } from 'react-router-dom'
import { navigateToVideoDetail } from '../listView/listNavigation'
import { moveMenuItemFocus } from '../lib/menuNavigation'
import type { Video, VideoCard } from '@shared/videoTypes'
import { api, assetUrl } from '../api'
import { ALL_CATALOG_SCOPE } from '../query/catalogScopes'
import { useToast } from './Toast'
import { useDisplayMode } from './DisplayModeContext'
import GridImage from './GridImage'
import { useDismissOverlaysOnNavigate } from '../hooks/useDismissOverlaysOnNavigate'
import { Camera, Ellipsis, Film, ListMinus, NotebookPen, Pencil, Play } from 'lucide-react'
import FloatingLayer from './FloatingLayer'
import { PosterActionButton, PosterActions } from './PosterActions'
import { prepareMediaTileAction } from './MediaTileActionButton'
import { UI_ICON } from './iconDefaults'
import { isUhdQuality, videoCardBadges } from './videoResourceBadges'
import BuiltinPlaylistButton from './BuiltinPlaylistButton'
import styles from './PosterCard.module.css'
import skeleton from './CardSkeleton.module.css'
import CoverPlaceholder from './CoverPlaceholder'
import CardSelectionButton from './CardSelectionButton'

export function PosterCardSkeleton(): JSX.Element {
  const { mode } = useDisplayMode()
  return (
    <div className={`${styles.root} ${skeleton.root}`} data-poster-skeleton aria-hidden="true">
      <div className={styles.thumb} data-mode={mode} />
      <div className={styles.meta}>
        <div className={styles.codeRow}><span className={skeleton.short} /></div>
        <div className={styles.title}>
          <span className={skeleton.long} />
          <span className={skeleton.medium} />
        </div>
      </div>
    </div>
  )
}

function formatCardReleaseDate(value: string | null | undefined): string | undefined {
  if (!value) return
  const date = value.trim().split(/[T ](?=\d{2}:\d{2})/, 1)[0]
  const parts = /^(\d{4})(?:[-./](\d{1,2})(?:[-./](\d{1,2}))?)?$/.exec(date)
    ?? /^(\d{4})年(?:(\d{1,2})月(?:(\d{1,2})日?)?)?$/.exec(date)
  if (!parts || parts[1] === '0000') return
  const [, year, month, day] = parts
  if (!month) return year
  if (Number(month) < 1 || Number(month) > 12) return
  const yearMonth = `${year}-${month.padStart(2, '0')}`
  if (!day) return yearMonth
  const lastDay = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate()
  if (Number(day) < 1 || Number(day) > lastDay) return
  return `${yearMonth}-${day.padStart(2, '0')}`
}

export interface PosterCardProps<TVideo extends VideoCard = Video> {
  video: TVideo
  className?: string
  queueItem?: { position: number; current: boolean; unavailable: string | null; actions: import('../filmQueue/QueueItemActions').QueueMenuItem[] }
  /** Active library for a card on home/search/global surfaces. */
  detailLibraryId?: number
  onOpen?: (video: TVideo) => void
  /** Fixed thumbnail height from virtual grid layout (keeps portrait rows aligned). */
  thumbHeight?: number
  selected?: boolean
  selectionMode?: boolean
  onToggleSelect?: (video: TVideo, event?: React.MouseEvent) => void
  onEdit?: (video: TVideo) => void
  onAddToPlaylist?: (video: TVideo) => void
  onScrape?: (video: TVideo) => void
  onMarkScrapeSuccess?: (video: TVideo) => void
  onDelete?: (video: TVideo) => void
  deleteLabel?: string
  onRemove?: (video: TVideo) => void
  removeDisabled?: boolean
  builtinActions?: 'all' | 'next'
}

export default function PosterCard<TVideo extends VideoCard = Video>({
  video,
  className = '',
  queueItem,
  detailLibraryId,
  onOpen,
  thumbHeight,
  selected = false,
  selectionMode = false,
  onToggleSelect,
  onEdit,
  onAddToPlaylist,
  onScrape,
  onMarkScrapeSuccess,
  onDelete,
  deleteLabel = '删除影片',
  onRemove,
  removeDisabled = false,
  builtinActions
}: PosterCardProps<TVideo>): JSX.Element {
  const navigate = useNavigate()
  const source = useContext(FilmSource)
  const { session } = useDesktopSession()
  const playNext = usePlayNext()
  const toast = useToast()
  const [opening, setOpening] = useState(false)
  const playRequest = useRef<symbol | null>(null)
  const location = useLocation()
  const { mode, videoBadges } = useDisplayMode()
  const cover = assetUrl(video.cover_path, 640)
  const releaseDate = formatCardReleaseDate(video.release_date)
  const releaseDescription = releaseDate && `${video.personal ? '拍摄日期' : '发行日期'} ${releaseDate}`
  const identity = video.code || video.title || '影片 #' + video.id
  const { status, edition, quality, vr, count, resource, notes, summary } = videoCardBadges(video, videoBadges)
  const hasPlayback = Boolean(edition || quality || vr)
  const hasExtras = Boolean(count || resource || notes)
  const [tallCover, setTallCover] = useState<string | null>(null)
  const [failedCover, setFailedCover] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const moreRef = useRef<HTMLButtonElement>(null)
  const firstItemRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const menuItems = queueItem?.actions ?? [
    { label: '编辑元数据', run: builtinActions === 'all' ? onEdit : undefined },
    { label: '播放', run: () => { void quickPlay() } },
    { label: '下一部播放', run: () => { void playNext(video.id, detailLibraryId) } },
    { label: '加入清单', run: onAddToPlaylist },
    { label: '刮削元数据', run: !video.personal ? onScrape : undefined },
    { label: '标记为刮削成功', run: !video.personal && video.scraped_status !== 1 ? onMarkScrapeSuccess : undefined },
    { label: deleteLabel, run: onDelete, danger: true }
  ].filter(item => item.run)
  const hasMenu = menuItems.length > 0
  const hasActions = Boolean(builtinActions || onEdit || onRemove || hasMenu)

  const dismissMenu = useCallback(() => {
    setMenuOpen(false)
  }, [])

  useDismissOverlaysOnNavigate(dismissMenu, location.pathname)
  useEffect(() => {
    if (menuOpen && (selectionMode || !hasMenu)) dismissMenu()
  }, [dismissMenu, hasMenu, menuOpen, selectionMode])
  useEffect(() => {
    const anchor = moreRef.current
    if (!menuOpen || !anchor || typeof IntersectionObserver === 'undefined') return
    // The portal survives clipping by the poster grid while the card scrolls away.
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) dismissMenu()
    })
    observer.observe(anchor)
    return () => observer.disconnect()
  }, [dismissMenu, menuOpen])

  const onCoverLoad = (e: React.SyntheticEvent<HTMLImageElement>): void => {
    const img = e.currentTarget
    // The same image stays mounted when switching between portrait and landscape.
    setTallCover(img.naturalHeight > img.naturalWidth ? cover : null)
  }

  const openVideo = (event?: React.MouseEvent): void => {
    if (selectionMode && onToggleSelect) {
      if (event?.shiftKey) event.preventDefault()
      onToggleSelect(video, event)
      return
    }
    if (onOpen) onOpen(video)
    else navigateToVideoDetail(navigate, location, video.id, {
      libraryId: detailLibraryId, origin: source ? { catalogId: session.catalogId, source } : undefined
    })
  }

  useEffect(() => {
    setOpening(false)
    return () => { playRequest.current = null }
  }, [video.id, detailLibraryId, location.pathname, selectionMode])

  const quickPlay = async (event?: React.MouseEvent): Promise<void> => {
    event?.stopPropagation()
    if (queueItem) { onOpen?.(video); return }
    if (playRequest.current) return
    dismissMenu()
    const request = Symbol()
    playRequest.current = request
    setOpening(true)
    try {
      // Related lists use the same stable global membership as their detail route.
      const libraryId = detailLibraryId ?? (await api.videos.get(ALL_CATALOG_SCOPE, video.id))?.activeLibraryId
      if (request !== playRequest.current) return
      if (!libraryId) {
        toast.show('影片没有可用的媒体库', 'info')
        openVideo()
        return
      }
      const result = source ? await api.player.play(libraryId, video.id, 'card', source)
        : await api.player.play(libraryId, video.id, 'card')
      if (request !== playRequest.current || result.ok) return
      const choose = result.chooseResource || result.fileMissing
      toast.show(result.error ?? '播放失败', choose ? 'info' : 'error')
      if (choose) openVideo()
    } catch (error) {
      if (request === playRequest.current) toast.show(error instanceof Error ? error.message : '播放失败', 'error')
    } finally {
      if (request === playRequest.current) {
        playRequest.current = null
        setOpening(false)
      }
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || e.target !== e.currentTarget) return
    if (!selectionMode && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      e.preventDefault()
      setMenuOpen(true)
      return
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      openVideo()
    }
  }

  const stopAndRun = (
    e: React.MouseEvent,
    action: ((video: TVideo) => void) | undefined
  ): void => {
    e.stopPropagation()
    setMenuOpen(false)
    action?.(video)
  }

  const stopAndToggleSelect = (e: React.MouseEvent): void => {
    e.stopPropagation()
    if (e.shiftKey) e.preventDefault()
    setMenuOpen(false)
    onToggleSelect?.(video, e)
  }

  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.key === 'Tab') {
      moreRef.current?.focus({ preventScroll: true })
      if (event.shiftKey) event.preventDefault()
      dismissMenu()
      return
    }
    moveMenuItemFocus(event)
  }

  return (
    <div
      className={`${styles.root}${className ? ` ${className}` : ''}`}
      data-video-card
      data-selected={selected || undefined}
      aria-current={queueItem?.current ? 'true' : undefined}
      data-menu-open={menuOpen || undefined}
      role="button"
      aria-label={[video.personal ? '个人拍摄' : video.code, video.title || (video.code ? undefined : identity), summary].filter(Boolean).join(' · ')}
      aria-description={queueItem ? [`第 ${queueItem.position} 部`, queueItem.unavailable, releaseDescription].filter(Boolean).join(' · ') : releaseDescription}
      aria-pressed={selectionMode ? selected : undefined}
      tabIndex={0}
      onClick={openVideo}
      onKeyDown={onKeyDown}
      onContextMenu={event => {
        if (selectionMode || !event.currentTarget.contains(event.target as Node)) return
        event.preventDefault()
        setMenuOpen(true)
      }}
    >
      <div
        className={styles.thumb}
        data-mode={mode}
        title={summary || undefined}
        data-fixed={thumbHeight != null || undefined}
        style={thumbHeight != null ? { height: thumbHeight } : undefined}
      >
        {cover && cover !== failedCover ? (
          <GridImage
            src={cover}
            alt=""
            loading="lazy"
            className={styles.cover}
            data-personal={video.personal || undefined}
            data-tall={tallCover === cover || undefined}
            onLoad={onCoverLoad}
            onError={() => setFailedCover(cover)}
          />
        ) : (
          <CoverPlaceholder><Film size={26} aria-hidden /></CoverPlaceholder>
        )}
        {queueItem && <span className={styles.order} title={queueItem.unavailable ?? undefined} data-unavailable={!!queueItem.unavailable || undefined}>
          {queueItem.current && <Play size={11} fill="currentColor" aria-label="当前影片" />}
          {queueItem.position}{queueItem.unavailable && <span>不可用</span>}
        </span>}
        {status && !queueItem && (
          <span aria-hidden className={styles.status} data-status={status.kind}>{status.label}</span>
        )}
        {(hasPlayback || hasExtras) && (
          <div aria-hidden className={styles.badges} data-selectable={onToggleSelect ? true : undefined}>
            {hasPlayback && (
              <span className={styles.group}>
                <span className={styles.band}>
                  {edition && <span>{edition}</span>}
                  {quality && (
                    <span className={styles.quality} data-uhd={isUhdQuality(quality) || undefined}>
                      {quality === '混合清晰度' ? '混合' : quality}
                    </span>
                  )}
                  {vr && <span className={styles.vr}>{vr}</span>}
                </span>
              </span>
            )}
            {hasExtras && (
              <span className={styles.group}>
                <span className={`${styles.band} ${styles.extras}`}>
                  {notes && <span><NotebookPen size={11} aria-hidden /> {notes}</span>}
                  {count && <span>{count} 版</span>}
                  {resource && <span>{resource}</span>}
                </span>
              </span>
            )}
          </div>
        )}
        {onToggleSelect && (
          <CardSelectionButton
            visible={selected || selectionMode}
            selected={selected}
            label={selected ? `取消选择 ${identity}` : `选择 ${identity}`}
            onClick={stopAndToggleSelect}
          />
        )}
        {!selectionMode && (
          <button
            type="button"
            className={styles.quickPlay}
            aria-label={`播放 ${identity}`}
            aria-busy={opening}
            aria-disabled={opening}
            title=""
            onClick={quickPlay}
          >
            <Play aria-hidden size="48%" fill="currentColor" strokeWidth={1.5} />
          </button>
        )}
        {!selectionMode && hasActions && (
          <PosterActions label={`${identity} 快捷操作`}>
            {onRemove && (
              <PosterActionButton
                className={styles.removeAction} icon={<ListMinus {...UI_ICON} />}
                label={`从清单移出 ${identity}`} disabled={removeDisabled}
                onClick={event => { prepareMediaTileAction(event); dismissMenu(); onRemove(video) }}
              />
            )}
            {builtinActions === 'all' && <BuiltinPlaylistButton video={video} kind="favorites" />}
            {onEdit && builtinActions !== 'all' && (
              <PosterActionButton icon={<Pencil {...UI_ICON} />} label={`编辑 ${identity} 元数据`}
                onClick={e => stopAndRun(e, onEdit)} />
            )}
            {builtinActions && <BuiltinPlaylistButton video={video} kind="next" libraryId={detailLibraryId} />}
            {hasMenu && (
              <PosterActionButton ref={moreRef} icon={<Ellipsis {...UI_ICON} />} label={`${identity} 功能菜单`}
                aria-haspopup="menu" aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined}
                onClick={e => { e.stopPropagation(); setMenuOpen(open => !open) }} />
            )}
            {menuOpen && hasMenu && (
              <FloatingLayer open anchorRef={moreRef} initialFocusRef={firstItemRef} side="top" align="end" offset={6}
                className={styles.actionMenu} onClose={dismissMenu}>
                <div role="menu" id={menuId} aria-label={`${identity} 更多操作`} onKeyDown={onMenuKeyDown}>
                  {menuItems.map((item, index) => (
                    <button key={item.label} ref={index === 0 ? firstItemRef : undefined} type="button"
                      role="menuitem" tabIndex={-1} data-danger={item.danger} onClick={event => {
                        moreRef.current?.focus({ preventScroll: true })
                        stopAndRun(event, item.run)
                      }}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </FloatingLayer>
            )}
          </PosterActions>
        )}
      </div>
      <div className={styles.meta}>
        <div className={styles.codeRow}>
          {video.personal ? (
            <span className={styles.personal}><Camera size={12} aria-hidden />个人拍摄</span>
          ) : (
            <span className={styles.code} data-video-code title={identity}>{identity}</span>
          )}
          {releaseDate && (
            <span className={styles.dateSpace}>
              <time className={styles.releaseDate} dateTime={releaseDate} title={releaseDescription}>
                {releaseDate.slice(0, 4)}
                {releaseDate.length > 4 && (
                  <span className={releaseDate.length === 7 ? styles.monthSuffix : styles.daySuffix}>{releaseDate.slice(4)}</span>
                )}
              </time>
            </span>
          )}
        </div>
        <div className={styles.title} data-personal={video.personal || undefined} title={video.title ?? undefined}>
          {video.personal ? identity : video.title || '暂无片名'}
        </div>
      </div>
    </div>
  )
}
