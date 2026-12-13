import type { VideoDetail } from '@shared/videoTypes'
import { selectDefaultExternalRating } from '@shared/externalRatings'
import StarRating from './StarRating'
import styles from './VideoDetailRatings.module.css'

function formatExternalScore(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

interface Props {
  video: VideoDetail
  rating?: number
  onRatingChange: (rating: number) => void
}

export default function VideoDetailRatings({ video, rating = video.rating, onRatingChange }: Props): JSX.Element {
  const selectedRating = selectDefaultExternalRating(video.external_stats)
  const count = selectedRating?.rating_count
  const countLabel = count != null && count > 0 ? `${count.toLocaleString('zh-CN')} 人` : ''

  return (
    <div className={styles.container}>
      <div className={selectedRating ? `${styles.root} ${styles.paired}` : styles.root} role="group" aria-label="评分">
        <div className={styles.group}>
          <span className={styles.label}>自定义评分</span>
          <StarRating value={rating} onChange={onRatingChange} size={22} />
        </div>
        {selectedRating?.rating_average != null && (
          <div className={styles.group}>
            <span className={styles.label}>外部评分</span>
            <div
              className={styles.externalRating}
              title={countLabel ? `${selectedRating.source} · ${countLabel}` : selectedRating.source}
            >
              <span className={styles.score}>{formatExternalScore(selectedRating.rating_average)}</span>
              <span className={styles.meta}>
                <span className={styles.source}>{selectedRating.source}</span>
                {countLabel && <span> · {countLabel}</span>}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
