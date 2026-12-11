import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { navigateToVideoDetail } from '../listView/listNavigation'
import type { Video, VideoCard } from '@shared/videoTypes'
import { assetUrl } from '../api'
import { useDisplayMode } from './DisplayModeContext'
import { useEscapeKey } from '../hooks/useEscapeKey'
import { useDismissOverlaysOnNavigate } from '../hooks/useDismissOverlaysOnNavigate'
import { Ellipsis, Film, ListMinus, Pencil } from 'lucide-react'
import IconButton from './IconButton'
import MediaTileActionButton from './MediaTileActionButton'
import { UI_ICON, UI_ICON_SM } from './iconDefaults'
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
  const badge = STATUS_BADGE[video.scraped_status]
  const [tallCover, setTallCover] = useState<string | null>(null)
  const [failedCover, setFailedCover] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const hasQuickActions = Boolean(
    onAddToPlaylist || onScrape || onMarkScrapeSuccess || onDelete || (onEdit && builtinActions === 'all')
  )
  const resourceBadges = getVideoResourceBadgeSummary(video.resource_kinds ?? [])

  const dismissMenu = useCallback(() => {
    setMenuOpen(false)
  }, [])

  useDismissOverlaysOnNavigate(dismissMenu, location.pathname)

  useEscapeKey(() => setMenuOpen(false), menuOpen)

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: PointerEvent): void => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [menuOpen])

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

  return (
    <div
      className={`${styles.root}${className ? ` ${className}` : ''}`}
      data-video-card
      data-selected={selected || undefined}
      data-menu-open={menuOpen || undefined}
      role="button"
      aria-label={[video.code, video.title, badge?.text, video.has_pending_scrape && '待确认'].filter(Boolean).join(' · ')}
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
        {showResourceTypeBadges && resourceBadges.visible.length > 0 ? (
          <span
            className={styles.resourceBadges}
            title={resourceBadges.title}
            aria-label={`资源类型：${resourceBadges.title}`}
          >
            {resourceBadges.visible.map((item) => (
              <span key={item.kind} className={styles.resourceBadge}>
                {item.label}
              </span>
            ))}
            {resourceBadges.overflow > 0 ? (
              <span className={styles.resourceBadge}>+{resourceBadges.overflow}</span>
            ) : null}
          </span>
        ) : null}
        {onToggleSelect && (
          <CardSelectionButton
            visible={selected || selectionMode}
            selected={selected}
            label={selected ? `取消选择 ${video.code}` : `选择 ${video.code}`}
            onClick={stopAndToggleSelect}
          />
        )}
        {!selectionMode && onRemove && (
          <MediaTileActionButton
            action="delete"
            className={`${styles.removeAction} ${styles.hoverControl}`}
            icon={<ListMinus {...UI_ICON_SM} />}
            label={`从清单移出 ${video.code}`}
            title="移出清单"
            disabled={removeDisabled}
            onClick={() => {
              setMenuOpen(false)
              onRemove(video)
            }}
          />
        )}
        {!selectionMode && builtinActions && <BuiltinPlaylistButton video={video} kind="watch_later" className={`${styles.iconAction} ${styles.watchAction} ${styles.hoverControl}`} />}
        {!selectionMode && builtinActions === 'all' && <BuiltinPlaylistButton video={video} kind="favorites" className={`${styles.iconAction} ${styles.hoverControl} ${styles.editAction}`} />}
        {!selectionMode && onEdit && builtinActions !== 'all' && (
          <IconButton
            className={`${styles.iconAction} ${styles.editAction} ${styles.hoverControl}`}
            icon={<Pencil {...UI_ICON} />}
            label={`编辑 ${video.code} 元数据`}
            title="编辑元数据"
            onClick={(e) => stopAndRun(e, onEdit)}
          />
        )}
        {!selectionMode && hasQuickActions && (
          <div
            ref={menuRef}
            className={`${styles.menuWrap} ${styles.hoverControl}`}
            onClick={(e) => e.stopPropagation()}
          >
            <IconButton
              className={styles.iconAction}
              icon={<Ellipsis {...UI_ICON} />}
              label={`${video.code} 功能菜单`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="更多"
              onClick={(e) => {
                e.stopPropagation()
                setMenuOpen((open) => !open)
              }}
            />
            {menuOpen && (
              <div className={styles.actionMenu} role="menu">
                {onEdit && builtinActions === 'all' && <button type="button" role="menuitem" onClick={e => stopAndRun(e, onEdit)}>编辑元数据</button>}
                {onAddToPlaylist && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={(e) => stopAndRun(e, onAddToPlaylist)}
                  >
                    加入清单
                  </button>
                )}
                {onScrape && (
                  <button type="button" role="menuitem" onClick={(e) => stopAndRun(e, onScrape)}>
                    刮削元数据
                  </button>
                )}
                {onMarkScrapeSuccess && video.scraped_status !== 1 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={(e) => stopAndRun(e, onMarkScrapeSuccess)}
                  >
                    标记为刮削成功
                  </button>
                )}

                {onDelete && (
                  <button
                    type="button"
                    role="menuitem"
                    data-danger="true"
                    onClick={(e) => stopAndRun(e, onDelete)}
                  >
                    {deleteLabel}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <div className={styles.meta}>
        <div className={styles.codeRow}>
          <span className={styles.code} data-video-code title={video.code}>{video.code}</span>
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
        <div className={styles.title}>{video.title || '— 待刮削 —'}</div>
      </div>
    </div>
  )
}
