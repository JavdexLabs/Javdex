import type { ReactNode } from 'react'
import type { RelatedLink } from '@shared/relatedLinkTypes'
import RelatedLinksList from './RelatedLinksList'
import FallbackCoverBadge from './FallbackCoverBadge'
import styles from './ClassificationProfile.module.css'
import titleStyles from './DetailTitle.module.css'

interface Props {
  kind: 'director' | 'series' | 'organization'
  label: string
  kicker: string
  name: string
  imageUrl: string | null
  fallbackImage?: boolean
  placeholder: ReactNode
  actions?: ReactNode
  meta?: ReactNode
  aliases: readonly string[]
  summary?: string | null
  links: readonly RelatedLink[]
}

export default function ClassificationProfile({
  kind,
  label,
  kicker,
  name,
  imageUrl,
  fallbackImage = false,
  placeholder,
  actions,
  meta,
  aliases,
  summary,
  links
}: Props): JSX.Element {
  return (
    <section className={styles.root} aria-label={label}>
      <div className={styles.image} data-kind={kind} data-fallback-image={fallbackImage || undefined}>
        {imageUrl ? <img src={imageUrl} alt="" /> : placeholder}
        {imageUrl && fallbackImage && <FallbackCoverBadge />}
      </div>
      <div className={styles.main}>
        <div className={titleStyles.heading}>
          <div className={titleStyles.identity}>
            <div className={styles.kicker}>{kicker}</div>
            <h1 className={titleStyles.title}>{name}</h1>
          </div>
          {actions}
        </div>
        {meta ? <div className={styles.meta}>{meta}</div> : null}
        {aliases.length > 0 ? (
          <div className={styles.aliases}>
            {aliases.map((alias) => <span key={alias}>{alias}</span>)}
          </div>
        ) : null}
        <p className={`${styles.summary}${summary ? '' : ` ${styles.summaryEmpty}`}`}>
          {summary ?? '暂无简介'}
        </p>
        <RelatedLinksList links={links} />
      </div>
    </section>
  )
}
