import styles from './WebBrand.module.css'

export default function WebBrand({ href, className = '' }: {
  href?: string; className?: string
}): JSX.Element {
  const content = <span className={styles.wordmark}>Jav<span>dex</span></span>
  return href ? <a className={`${styles.root} ${className}`} href={href} aria-label="Javdex">{content}</a>
    : <div className={`${styles.root} ${className}`}>{content}</div>
}
