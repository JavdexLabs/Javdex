import type { ReactNode, Ref } from 'react'
import styles from './ListToolbar.module.css'
import SearchInput from './SearchInput'

interface ListToolbarProps {
  selection?: ReactNode
  leading?: ReactNode
  search?: {
    value: string
    placeholder: string
    ariaLabel: string
    onChange: (value: string) => void
    id?: string
    inputRef?: Ref<HTMLInputElement>
    busy?: boolean
    endAdornment?: ReactNode
    className?: string
  }
  title?: ReactNode
  controls?: ReactNode
  resultCount?: ReactNode
}

export default function ListToolbar({
  selection,
  leading,
  search,
  title,
  controls,
  resultCount
}: ListToolbarProps): JSX.Element {
  const hasTitle = title != null
  const searchInput = search ? (
    <SearchInput
      id={search.id}
      ref={search.inputRef}
      variant="toolbar"
      disabled={Boolean(selection)}
      withAdornment={Boolean(search.endAdornment)}
      placeholder={search.placeholder}
      value={search.value}
      onChange={(e) => search.onChange(e.target.value)}
      aria-label={search.ariaLabel}
      aria-busy={search.busy || undefined}
    />
  ) : null

  return (
    <div className={styles.root} data-selecting={Boolean(selection) || undefined} data-navigation-only={(!search && !hasTitle) || undefined}
      data-count-only={(!leading && search && !controls && resultCount != null) || undefined}
      data-leading-search={(leading != null && search != null) || undefined}>
      {leading}
      {search ? (
        search.endAdornment ? (
          <div className={`${styles.searchWrap}${search.className ? ` ${search.className}` : ''}`}>
            {searchInput}
            {search.endAdornment}
          </div>
        ) : (
          searchInput
        )
      ) : hasTitle ? (
        <div className={styles.title}>{title}</div>
      ) : null}

      {controls || resultCount ? (
        <div className={styles.end}>
          {controls && <div className={styles.controls}>{controls}</div>}
          {resultCount}
        </div>
      ) : null}
      {selection && <div className={styles.selection}>{selection}</div>}
    </div>
  )
}

// Keep the current filter and maintenance rows in the layout while bulk actions own the toolbar.
export function ListContext({ disabled, children }: { disabled: boolean; children: ReactNode }): JSX.Element {
  return <fieldset className={styles.context} disabled={disabled}>{children}</fieldset>
}
