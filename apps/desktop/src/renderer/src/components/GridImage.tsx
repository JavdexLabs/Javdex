import { createContext, useContext, useEffect, useLayoutEffect, useRef, type ImgHTMLAttributes, type ReactNode } from 'react'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { useTheme } from './ThemeProvider'
import { ThumbnailQueue } from './thumbnailQueue'

// Keep a short pipeline ahead of the four local readers. Remote requests
// also need to overlap the network round trip.
const local = new ThumbnailQueue(8)
const remote = new ThumbnailQueue(24)
const QueueContext = createContext<ThumbnailQueue | null>(null)

/** Warm at most one screen from already fetched card data. Don't advance
 * the catalog window or request additional pages just for thumbnails. */
export function useNextPageThumbnails(
  { start, pageSize, totalCount, visibleCount }: {
    start: number | undefined; pageSize: number; totalCount: number; visibleCount: number
  },
  srcAt: (index: number) => string | null
): void {
  const { session, catalogReadsEnabled } = useDesktopSession()
  const { privacyMode } = useTheme()
  const queue = session.mode === 'remote' ? remote : local
  const sources = new Set<string>()
  if (start !== undefined && catalogReadsEnabled && !privacyMode.privacyModeEnabled) {
    const count = Math.min(24, pageSize, totalCount - start, visibleCount)
    for (let i = 0; i < count; i++) {
      const src = srcAt(start + i)
      if (src) sources.add(src)
    }
  }
  // Catalog windows and callbacks can change identity on every parent render.
  const urls = [...sources].join('\n')
  useEffect(() => {
    if (!urls || typeof Image === 'undefined') return
    let cancel: (() => void) | undefined
    const timer = setTimeout(() => { cancel = queue.preload(urls.split('\n')) }, 200)
    return () => { clearTimeout(timer); cancel?.() }
  }, [queue, urls])
}

export function GridImageProvider({ children }: { children: ReactNode }): JSX.Element {
  const { session } = useDesktopSession()
  return <QueueContext.Provider value={session.mode === 'remote' ? remote : local}>
    {children}
  </QueueContext.Provider>
}

/** Only windowed grids manage loading. Other uses keep their native lazy
 * loading, including full-size previews and external URLs. */
export default function GridImage({ src, loading, ...props }: ImgHTMLAttributes<HTMLImageElement> & { src: string }): JSX.Element {
  const ref = useRef<HTMLImageElement>(null)
  const queue = useContext(QueueContext)
  const managed = queue && typeof Image !== 'undefined' && src.startsWith('media://') && /[?&]size=(320|640)(&|$)/.test(src)
  useLayoutEffect(() => {
    if (managed && ref.current) return queue.enqueue(ref.current, src)
  }, [managed, queue, src])
  return <img {...props} key={src} ref={ref} src={managed ? undefined : src} loading={managed ? undefined : loading} />
}
