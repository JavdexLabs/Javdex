import { forwardRef, useState, type AnchorHTMLAttributes } from 'react'
import { Film, Play } from 'lucide-react'
import { imageThumbnailUrl } from '../../../packages/contracts/src/imageVariants'
import type { WebVideo } from '../../../packages/contracts/src/webTypes'
import styles from './WebVideoCard.module.css'

function Poster({ video }: { video: WebVideo }): JSX.Element {
  const [failedCover, setFailedCover] = useState<string | null>(null)
  return <div className={styles.poster}>
    {video.cover && video.cover !== failedCover ? <img className={video.personal ? styles.personalCover : undefined} src={imageThumbnailUrl(video.cover, 640)} alt=""
      loading="lazy" decoding="async" onError={() => setFailedCover(video.cover)} />
      : <div className={styles.placeholder} aria-hidden="true"><Film /></div>}
    <span className={styles.play}><Play aria-hidden="true" /></span>
    <span className={styles.code}>{video.personal ? '个人拍摄' : video.code}</span>
  </div>
}

export default forwardRef<HTMLAnchorElement, Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children'> & {
  video: WebVideo
}>(function WebVideoCard({ video, className = '', ...props }, ref) {
  return <a {...props} ref={ref} className={`${styles.card} ${className}`} data-web-video-card={video.id}>
    <Poster video={video} />
    <h2>{video.title && video.title !== video.code ? video.title : '暂无片名'}</h2>
    <p>
      <span>{video.releaseDate?.slice(0, 4) || '年份未知'}</span>
      <span>{video.duration ? `${Math.round(video.duration / 60)} 分钟` : ''}</span>
      {video.rating > 0 && <span className={styles.rating}>★ {video.rating}</span>}
    </p>
  </a>
})
