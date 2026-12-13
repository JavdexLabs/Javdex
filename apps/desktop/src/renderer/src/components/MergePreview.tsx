import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { UI_ICON_MD } from './iconDefaults'
import styles from './MergePreview.module.css'

export interface MergeRecord {
  name: ReactNode
  image?: ReactNode
  detail?: ReactNode
}

function RecordCard({ record, retained = false, empty = false }: {
  record: MergeRecord
  retained?: boolean
  empty?: boolean
}): JSX.Element {
  return (
    <article className={styles.card} data-empty={empty} data-retained={retained || undefined}>
      {record.image}
      <div className={styles.copy}>
        <span className={styles.badge}>{retained ? '目标 · 保留' : '来源 · 并入后删除'}</span>
        <strong>{record.name}</strong>
        {record.detail && <small>{record.detail}</small>}
      </div>
    </article>
  )
}

/** The source on the left is merged into the retained record on the right. */
export default function MergePreview({ label, source, target, empty = false }: {
  label: string
  source: MergeRecord
  target: MergeRecord
  empty?: boolean
}): JSX.Element {
  return (
    <section className={styles.flow} data-merge-part="flow" aria-label={label}>
      <RecordCard record={source} empty={empty} />
      <ArrowRight className={styles.arrow} {...UI_ICON_MD} aria-hidden />
      <RecordCard record={target} retained />
    </section>
  )
}
