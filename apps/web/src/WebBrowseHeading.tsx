import type { ReactNode } from 'react'
import styles from './WebBrowseHeading.module.css'

export default function WebBrowseHeading({ title, search, total, sort }: {
  title: string
  search: string | null
  total: number | null
  sort?: ReactNode
}): JSX.Element {
  return <header className={styles.root}>
    <div className={styles.identity}>
      <h1>{title}</h1>
      {search && <span className={styles.query} title={search}>“{search}”</span>}
      <span className={styles.count} aria-hidden={total === null || undefined}>
        {total === null ? null : `${total.toLocaleString()} 部影片`}
      </span>
    </div>
    {sort}
  </header>
}
