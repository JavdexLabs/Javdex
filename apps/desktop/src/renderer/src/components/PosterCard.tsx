import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { navigateToVideoDetail } from '../listView/listNavigation'
import { moveMenuItemFocus } from '../lib/menuNavigation'
import type { Video, VideoCard } from '@shared/videoTypes'
import { assetUrl } from '../api'
import { useDisplayMode } from './DisplayModeContext'
import { useDismissOverlaysOnNavigate } from '../hooks/useDismissOverlaysOnNavigate'
import { Camera, Ellipsis, Film, ListMinus, Pencil } from 'lucide-react'
import FloatingLayer from './FloatingLayer'
import { PosterActionButton, PosterActions } from './PosterActions'
import { prepareMediaTileAction } from './MediaTileActionButton'
import { UI_ICON } from './iconDefaults'
import { getVideoResourceBadgeSummary } from './videoResourceBadges'
import BuiltinPlaylistButton from './BuiltinPlaylistButton'
import styles from './PosterCard.module.css'
import CoverPlaceholder from './CoverPlaceholder'
import CardSelectionButton from './CardSelectionButton'

const STATUS_BADGE: Record<number, { text: string; cls: string } | null> = {
  0: { text: '未刮削', cls: 'unscraped' },
  1: null,
  2: { text: '刮削失败', cls: 'failed' }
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
  builtinActions?: 'all' | 'watch'
}

export default function PosterCard<TVideo extends VideoCard = Video>({
  video,
  className = '',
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
  const location = useLocation()
  const { mode, showResourceTypeBadges } = useDisplayMode()
  const cover = assetUrl(video.cover_path, 640)
  const releaseDate = formatCardReleaseDate(video.release_date)
  const releaseDescription = releaseDate && `发行日期 ${releaseDate}`
  const badge = !video.personal ? STATUS_BADGE[video.scraped_status] : undefined
  const identity = video.code || video.title || '影片 #' + video.id
  const versionInfo = [video.original_censorship === 'censored' ? '有码' : video.original_censorship === 'uncensored' ? '无码' : null,
    video.default_edition === 'decensored' ? '破解无码' : null, video.default_projection === 'vr' ? 'VR' : null,
    (video.version_count ?? 0) > 1 ? `${video.version_count} 版` : null].filter(Boolean).join(' · ')
  const [tallCover, setTallCover] = useState<string | null>(null)
  const [failedCover, setFailedCover] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const moreRef = useRef<HTMLButtonElement>(null)
  const firstItemRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const menuItems = [
    { label: '编辑元数据', run: builtinActions === 'all' ? onEdit : undefined },
    { label: '加入清单', run: onAddToPlaylist },
    { label: '刮削元数据', run: !video.personal ? onScrape : undefined },
    { label: '标记为刮削成功', run: !video.personal && video.scraped_status !== 1 ? onMarkScrapeSuccess : undefined },
    { label: deleteLabel, run: onDelete, danger: true }
  ].filter(item => item.run)
  const hasMenu = menuItems.length > 0
  const hasActions = Boolean(builtinActions || onEdit || onRemove || hasMenu)
  const resourceBadges = getVideoResourceBadgeSummary(video.resource_kinds ?? [])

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
    else navigateToVideoDetail(navigate, location, video.id, { libraryId: detailLibraryId })
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || e.target !== e.currentTarget) return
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
      data-menu-open={menuOpen || undefined}
      role="button"
      aria-label={[video.code, video.title, versionInfo, badge?.text, video.has_pending_scrape && '待确认'].filter(Boolean).join(' · ')}
      aria-description={releaseDescription}
      aria-pressed={selectionMode ? selected : undefined}
      tabIndex={0}
      onClick={openVideo}
      onKeyDown={onKeyDown}
    >
      <div
        className={styles.thumb}
        data-mode={mode}
        data-fixed={thumbHeight != null || undefined}
        style={thumbHeight != null ? { height: thumbHeight } : undefined}
      >
        {cover && cover !== failedCover ? (
          <img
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
        {(badge || video.has_pending_scrape) && (
          <span className={styles.statuses}>
            {video.has_pending_scrape && <span className={styles.badge} data-pending="true">待确认</span>}
            {badge && <span className={styles.badge} data-status={badge.cls}>{badge.text}</span>}
          </span>
        )}
        {(versionInfo || (showResourceTypeBadges && resourceBadges.visible.length > 0)) ? (
          <span
            className={styles.resourceBadges}
            title={[showResourceTypeBadges && resourceBadges.title, versionInfo].filter(Boolean).join(' · ')}
            aria-label={showResourceTypeBadges ? `资源类型：${resourceBadges.title}` : undefined}
          >
            {showResourceTypeBadges && resourceBadges.visible.map((item) => (
              <span key={item.kind} className={styles.resourceBadge}>
                {item.label}
              </span>
            ))}
            {showResourceTypeBadges && resourceBadges.overflow > 0 ? (
              <span className={styles.resourceBadge}>+{resourceBadges.overflow}</span>
            ) : null}
            {versionInfo && <span className={styles.versionInfo}>{versionInfo}</span>}
          </span>
        ) : null}
        {onToggleSelect && (
          <CardSelectionButton
            visible={selected || selectionMode}
            selected={selected}
            label={selected ? `取消选择 ${identity}` : `选择 ${identity}`}
            onClick={stopAndToggleSelect}
          />
        )}
        {!selectionMode && hasActions && (
          <PosterActions label={`${identity} 快捷操作`}>
            {onRemove && (
              <PosterActionButton
                className={styles.removeAction} icon={<ListMinus {...UI_ICON} />}
                label={`从清单移出 ${identity}`} hint="移出清单" disabled={removeDisabled}
                onClick={event => { prepareMediaTileAction(event); dismissMenu(); onRemove(video) }}
              />
            )}
            {builtinActions === 'all' && <BuiltinPlaylistButton video={video} kind="favorites" />}
            {onEdit && builtinActions !== 'all' && (
              <PosterActionButton icon={<Pencil {...UI_ICON} />} label={`编辑 ${identity} 元数据`}
                hint="编辑元数据" onClick={e => stopAndRun(e, onEdit)} />
            )}
            {builtinActions && <BuiltinPlaylistButton video={video} kind="watch_later" />}
            {hasMenu && (
              <PosterActionButton ref={moreRef} icon={<Ellipsis {...UI_ICON} />} label={`${identity} 功能菜单`}
                hint="更多操作" aria-haspopup="menu" aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined}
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
          {video.personal ? identity : video.title || '— 待刮削 —'}
        </div>
      </div>
    </div>
  )
}
