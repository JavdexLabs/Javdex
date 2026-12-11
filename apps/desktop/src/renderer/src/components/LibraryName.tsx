import styles from './LibraryName.module.css'

/** Keep the distinguishing end of a long library name without splitting surrogate pairs. */
export default function LibraryName({ name }: { name: string }): JSX.Element {
  const chars = Array.from(name)
  return (
    <span className={styles.name}>
      <span className={styles.start}>{chars.slice(0, -3).join('')}</span>
      <span className={styles.end}>{chars.slice(-3).join('')}</span>
    </span>
  )
}
