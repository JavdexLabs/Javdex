import styles from './StarRating.module.css'

interface Props {
  value: number
  onChange?: (rating: number) => void
  size?: number
}

/** Five-star rating. Read-only unless onChange is provided. */
export default function StarRating({ value, onChange, size = 16 }: Props): JSX.Element {
  const interactive = !!onChange
  const label = value ? `当前评分 ${value} 星，共 5 星` : '尚未评分，共 5 星'
  return (
    <div className={styles.root} role={interactive ? 'group' : 'img'} aria-label={label} style={{ fontSize: size }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          className={`${styles.star}${n <= value ? ` ${styles.filled}` : ''}${interactive ? ` ${styles.interactive}` : ''}`}
          style={{ fontSize: size }}
          onClick={
            interactive
              ? (e) => {
                  e.stopPropagation()
                  // Clicking the current rating again clears it.
                  onChange?.(n === value ? 0 : n)
                }
              : undefined
          }
          disabled={!interactive}
          aria-label={`${n} 星`}
          aria-pressed={interactive ? n === value : undefined}
          title={interactive && n === value ? '再次选择可清除评分' : undefined}
        >
          <span className={styles.glyph} aria-hidden />
        </button>
      ))}
    </div>
  )
}
