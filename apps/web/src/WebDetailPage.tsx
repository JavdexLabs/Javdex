import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { imageThumbnailUrl } from '../../../packages/contracts/src/imageVariants'
import type { WebDetail } from '../../../packages/contracts/src/webTypes'
import { adjacentDisc, discSeekOffset, discSeekPosition, type PlaybackDisc } from '../../../packages/contracts/src/playbackDiscs'
import WebDiscMenu from './WebDiscMenu'
import { api, ApiError } from './client'
import { navigate, route, spatialNavigation } from './navigation'
import { WebButton, WebChipLink } from './WebButton'
import WebChipRow from './WebChipRow'
import WebText from './WebText'
import CastMember from './WebCastMember'
import Status from './WebStatus'
import ResourceList, { VersionLabel } from './ResourceCard'
import styles from './WebDetailPage.module.css'

const ImagePreview = lazy(() => import('./ImagePreview'))
const duration = (seconds: number | null): string =>
  seconds ? `${Math.round(seconds / 60)} 分钟` : ''

export default function WebDetailPage({
  id,
  query,
  onUnauthorized
}: {
  id: number
  query: URLSearchParams
  onUnauthorized: () => void
}): JSX.Element {
  const [video, setVideo] = useState<WebDetail | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [playError, setPlayError] = useState('')
  const [playRequested, setPlayRequested] = useState<number | null>(null)
  const [automatic, setAutomatic] = useState(true)
  const [fullscreenAvailable, setFullscreenAvailable] = useState(() => Boolean(document.fullscreenEnabled))
  const [notice, setNotice] = useState('')
  const shell = useRef<HTMLDivElement>(null)
  const speed = useRef(1)
  const player = useRef<HTMLVideoElement>(null)
  const discSeek = useRef<{ id: number; offset: number; paused: boolean } | null>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const [previewIndex, setPreviewIndex] = useState(-1)
  const [previewLoaded, setPreviewLoaded] = useState(false)
  const previewOpener = useRef<HTMLElement | null>(null)
  const previewHistoryId = useRef(`preview-${Date.now()}-${Math.random()}`)
  const previewClosing = useRef(false)
  useEffect(() => {
    const restorePreview = (): void => {
      const entry = window.history.state?.javdexImagePreview
      previewClosing.current = false
      setPreviewIndex(entry?.owner === previewHistoryId.current ? entry.index : -1)
    }
    window.addEventListener('popstate', restorePreview)
    return () => window.removeEventListener('popstate', restorePreview)
  }, [])
  const previewImages = useMemo(() => video ? [
    ...(video.cover ? [{ src: video.cover, alt: `${video.title} · 封面` }] : []),
    ...video.images.map((src, index) => ({ src, alt: `${video.title} · 剧照 ${index + 1}` }))
  ] : [], [video])
  const openPreview = (index: number, opener: HTMLElement): void => {
    if (previewClosing.current) return
    previewOpener.current = opener
    window.history.pushState({ ...window.history.state,
      javdexImagePreview: { owner: previewHistoryId.current, index }
    }, '', window.location.href)
    setPreviewLoaded(true)
    setPreviewIndex(index)
  }
  const closePreview = (): void => {
    if (previewClosing.current) return
    if (window.history.state?.javdexImagePreview?.owner === previewHistoryId.current) {
      previewClosing.current = true
      window.history.back()
    } else setPreviewIndex(-1)
  }
  // Resolve the library's primary first. A missing CD1 must not select another library.
  const primary = video?.resources.find((r) => r.isPrimary &&
    (!query.has('library') || r.libraryId === Number(query.get('library'))))
  const selected = query.has('play')
    ? Number(query.get('play'))
    : (primary?.partNumber ?? 1) === 1 ? primary?.id : undefined
  const base = new URLSearchParams(query)
  base.delete('play')
  const back = (): void => navigate('/browse', base)
  useEffect(() => {
    const abort = new AbortController()
    setVideo(null)
    setError('')
    setPlayError('')
    api<WebDetail>(`/api/videos/${id}`, { signal: abort.signal })
      .then((value) => {
        setVideo(value)
      })
      .catch((reason) => {
        if (abort.signal.aborted) return
        if (reason instanceof ApiError && reason.status === 401)
          onUnauthorized()
        else setError(reason.message)
      })
    return () => abort.abort()
  }, [id, attempt, onUnauthorized])
  useEffect(() => {
    backButton.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (video) {
      document.title = `${video.title} · Javdex`
    }
  }, [video])
  useEffect(() => {
    setPlayError('')
    setNotice('')
  }, [selected])
  useEffect(() => {
    if (error && (document.activeElement === backButton.current || document.activeElement === document.body)) {
      document.querySelector<HTMLElement>('[data-web-detail] [role="alert"] button')?.focus()
    }
  }, [error])
  const resource = video?.resources.find((r) => r.id === selected && r.playable)
  const discs: PlaybackDisc[] = video && resource?.partNumber
    ? video.resources.flatMap(r => r.libraryId === resource.libraryId && r.versionGroupId === resource.versionGroupId && r.partNumber
      ? [{ id: r.id, partNumber: r.partNumber, playable: r.playable, durationSeconds: r.durationSeconds }] : [])
    : []
  const currentDisc = discs.length > 1 ? discs.find(d => d.id === selected) : undefined
  const select = (resourceId: number, advance = false, offset?: number): void => {
    discSeek.current = offset == null ? null : { id: resourceId, offset, paused: player.current?.paused ?? true }
    setPlayRequested(offset == null ? resourceId : null)
    setNotice('')
    speed.current = discs.some(d => d.id === resourceId) ? player.current?.playbackRate ?? 1 : 1
    if (resourceId === selected) {
      if (playError) {
        setPlayError('')
        player.current?.load()
        return
      }
      void player.current?.play().catch(() => {
        setPlayError('播放未能开始，请使用播放器的播放按钮重试。')
      })
    }
    const next = new URLSearchParams(query)
    next.set('play', String(resourceId))
    navigate(`/browse/video/${id}`, next, advance)
  }
  const seekBy = (element: HTMLVideoElement, delta: number): void => {
    if (!currentDisc || !resource || discSeek.current) return
    const offset = discSeekOffset(element.currentTime, element.duration, delta)
    if (offset != null) {
      const disc = adjacentDisc(discs, currentDisc.id, offset < 0 ? -1 : 1)
      if (typeof disc === 'string') setNotice(disc)
      else if (disc && (offset < 0 ? video?.resources.find(r => r.id === disc.id)?.nextPartId === selected : resource.nextPartId === disc.id)) {
        select(disc.id, true, offset)
        return
      }
    }
    element.currentTime = Math.max(0, Math.min(element.duration, element.currentTime + delta))
  }
  return (
    <section className={styles.root} data-web-detail aria-label="影片详情">
      <WebButton id="detail-back" ref={backButton} className={styles.back} onClick={back}>
        <ArrowLeft aria-hidden="true" />
        返回浏览
      </WebButton>
      {error ? (
        <Status error={error} retry={() => {
          backButton.current?.focus({ preventScroll: true })
          setAttempt((n) => n + 1)
        }} />
      ) : !video ? (
        <Status error="正在读取影片…" />
      ) : (
        <>
          <header className={styles.heading}>
            {video.code && video.title && video.title !== video.code && <WebText tone="eyebrow" className={styles.code}>{video.code}</WebText>}
            <h1>{video.title || video.code}</h1>
            <div className={styles.metadata}>
              <span>{video.releaseDate || '发行日期未知'}</span>
              {video.duration && <span>{duration(video.duration)}</span>}
              {video.rating > 0 && <span>评分 {video.rating}</span>}
            </div>
          </header>
          {resource && (
            <div ref={shell} className={styles.playerShell} hidden={Boolean(playError)}>
              <video
                ref={player}
                controls
                controlsList={currentDisc && fullscreenAvailable ? 'nofullscreen' : undefined}
                hidden={Boolean(playError)}
                onKeyDownCapture={(event) => {
                  if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && automatic && currentDisc &&
                    !event.defaultPrevented && !event.nativeEvent.isComposing && !event.metaKey && !event.altKey && !event.ctrlKey &&
                    Number.isFinite(event.currentTarget.duration) && event.currentTarget.seekable.length) {
                    event.preventDefault()
                    event.stopPropagation()
                    seekBy(event.currentTarget, (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 30 : 5))
                  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                    spatialNavigation(event.nativeEvent)
                    if (event.defaultPrevented) event.stopPropagation()
                  }
                }}
                data-keyboard-exit="detail-back"
                playsInline
                autoPlay={playRequested === selected}
                onLoadedMetadata={event => {
                  const element = event.currentTarget
                  const step = discSeek.current?.id === selected ? discSeek.current : null
                  discSeek.current = null
                  if (!step && playRequested !== selected) return
                  element.playbackRate = speed.current
                  if (step) {
                    const position = discSeekPosition(step.offset, element.duration)
                    if (position == null) { setNotice('此分盘暂不能定位，已暂停在开头'); return }
                    element.currentTime = position
                    if (step.paused) return
                  }
                  void element.play().catch(reason => {
                    if (element === player.current && element.getAttribute('src') === `/api/videos/${id}/media/${selected}`
                      && reason.name === 'NotAllowedError') setNotice('浏览器已暂停自动播放，请点击播放继续。')
                  })
                }}
                onPlay={() => setNotice('')}
                onEnded={event => {
                  if (!automatic || !currentDisc || !resource || playError || discSeek.current || !event.currentTarget.ended
                    || event.currentTarget.error || event.currentTarget !== player.current) return
                  const next = adjacentDisc(discs, currentDisc.id, 1)
                  if (typeof next === 'string') setNotice(next)
                  else if (next && next.id === resource.nextPartId) select(next.id, true)
                }}
                preload="metadata"
                poster={video.cover ?? undefined}
                src={`/api/videos/${id}/media/${selected}`}
                onError={() => {
                  discSeek.current = null
                  if (document.fullscreenElement === shell.current && shell.current) void document.exitFullscreen().catch(() => {})
                  setPlayError(
                    '此浏览器无法播放该资源，可能是编码不支持、文件离线或链接不可用。请选择其他资源，或在桌面端使用播放器。'
                  )
                }}
              />
              <WebText tone="muted" className={styles.playerCaption}>
                <VersionLabel resource={resource} showPart={!currentDisc} />
                <span className={styles.filename} title={resource.name}>{resource.name}</span>
              </WebText>
              {currentDisc && <WebDiscMenu discs={discs} current={currentDisc} shell={shell}
                automatic={automatic} toggle={() => setAutomatic(value => !value)} select={select}
                fullscreenAvailable={fullscreenAvailable} onFullscreenError={() => setFullscreenAvailable(false)} />}
              {notice && <WebText className={styles.notice} tone="muted" role="status">{notice}</WebText>}
            </div>
          )}
          {(!resource || playError) && <div className={styles.playerFallback} data-web-player-fallback>
            {video.cover && <WebButton className={styles.imageTrigger} data-web-image-trigger aria-label="预览影片封面"
              onClick={event => openPreview(0, event.currentTarget)}>
              <img className={styles.playerFallbackCover} data-web-player-fallback-cover src={video.cover} alt={`${video.title} · 封面`} />
            </WebButton>}
            <div className={styles.playerError} data-web-player-error role={playError ? 'alert' : 'status'}>
              <p>{playError || (video.resources.some((r) => r.playable)
                ? '当前未加载可播放的主资源，请在下方选择播放资源。'
                : '暂无可在浏览器中播放的资源。')}</p>
              {playError && resource && <WebButton onClick={() => {
                setPlayError('')
                player.current?.load()
                backButton.current?.focus({ preventScroll: true })
              }}>重试播放</WebButton>}
            </div>
          </div>}
          <div className={styles.layout}>
            <div className={styles.copy}>
              <section className={styles.resourceSection} aria-label="可用资源">
                <h2>选择播放资源</h2>
                {video.resources.length ? (
                  <ResourceList resources={video.resources} selected={selected} play={select} />
                ) : (
                  <WebText tone="muted" className={styles.resourceNote}>暂无可播放资源。</WebText>
                )}
                <WebText tone="muted" className={styles.resourceNote}>
                  播放能力取决于浏览器及视频编码；此 Web 端不进行转码。
                </WebText>
              </section>
              {video.summary && (
                <section>
                  <h2>影片简介</h2>
                  <p className={styles.summary}>{video.summary}</p>
                </section>
              )}
              <dl className={styles.facts}>
                {[
                  ['制作商', video.maker],
                  ['发行商', video.publisher],
                  ['系列', video.series],
                  ['导演', video.director]
                ]
                  .filter(([, value]) => value)
                  .map(([name, value]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
              </dl>
              {video.actresses.length > 0 && (
                <section>
                  <h2>演员 · {video.actresses.length} 位</h2>
                  <div className={styles.castGrid} data-web-cast-grid data-navigation-group>
                    {video.actresses.map((a) => <CastMember key={`${a.id}:${a.avatar}`} actress={a} />)}
                  </div>
                </section>
              )}
              {video.tags.length > 0 && (
                <section>
                  <h2>标签</h2>
                  <WebChipRow data-navigation-group>
                    {video.tags.map((t) => {
                      const next = new URLSearchParams()
                      next.set('tag', String(t.id))
                      next.set('label', t.name)
                      return (
                        <WebChipLink
                          key={t.id}
                          href={route('/browse', next)}
                        >
                          {t.name}
                        </WebChipLink>
                      )
                    })}
                  </WebChipRow>
                </section>
              )}
            </div>
          </div>
          {video.images.length > 0 && (
            <section className={styles.gallerySection}>
              <h2>影片剧照</h2>
              <div className={styles.gallery} data-web-gallery data-navigation-group>
                {video.images.map((src, index) => (
                  <WebButton
                    key={src}
                    className={styles.imageTrigger} data-web-image-trigger
                    aria-label={`预览剧照 ${index + 1}`}
                    onClick={event => openPreview(index + (video.cover ? 1 : 0), event.currentTarget)}
                  >
                    <img src={imageThumbnailUrl(src, 640)} alt={`影片剧照 ${index + 1}`} loading="lazy" />
                  </WebButton>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {previewLoaded && <Suspense fallback={null}><ImagePreview images={previewImages} index={previewIndex}
        close={closePreview} exited={() => previewOpener.current?.focus({ preventScroll: true })} /></Suspense>}
    </section>
  )
}
