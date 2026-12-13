import type { ReactNode, Ref } from 'react'
import styles from './ListToolbar.module.css'
import SearchInput from './SearchInput'
import { useTheme } from './ThemeProvider'

interface ListToolbarProps {
  selection?: ReactNode
  leading?: ReactNode
  filter?: ReactNode
  actions?: ReactNode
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
  filter,
  actions,
  search,
  title,
  controls,
  resultCount
}: ListToolbarProps): JSX.Element {
  const grouped = useTheme().appearance.appearanceMode === 'glass'
  const hasTitle = title != null
  const hasControls = Boolean(filter || controls || actions)
  const searchInput = search ? (
    <SearchInput
      id={search.id}
      ref={search.inputRef}
      variant={grouped ? 'joined' : 'toolbar'}
      disabled={Boolean(selection)}
      withAdornment={Boolean(search.endAdornment)}
      placeholder={search.placeholder}
      value={search.value}
      onChange={(e) => search.onChange(e.target.value)}
      aria-label={search.ariaLabel}
      aria-busy={search.busy || undefined}
    />
  ) : null
  const field = search?.endAdornment ? (
    <div className={`${styles.searchWrap}${search.className ? ` ${search.className}` : ''}`}>
      {searchInput}
      {search.endAdornment}
    </div>
  ) : searchInput
  const selectionBar = selection && <div className={styles.selection}>{selection}</div>

  if (grouped) {
    return (
      <div className={styles.grouped} data-selecting={Boolean(selection) || undefined}>
        <div className={styles.start}>
          {leading}
          {field ? (
            <div className={styles.queryGroup}>
              {field}
              {filter && <div className={styles.queryEnd}>{filter}</div>}
            </div>
          ) : (
            <>
              {hasTitle && <div className={styles.title}>{title}</div>}
              {filter}
            </>
          )}
        </div>
        {controls && <div className={styles.viewGroup}>{controls}</div>}
        {actions && <div className={styles.actionGroup}>{actions}</div>}
        {resultCount != null && <div className={styles.groupedCount}>{resultCount}</div>}
        {selectionBar}
      </div>
    )
  }

  return (
    <div className={styles.root} data-selecting={Boolean(selection) || undefined} data-navigation-only={(!search && !hasTitle) || undefined}
      data-count-only={(!leading && search && !hasControls && resultCount != null) || undefined}
      data-leading-search={(leading != null && search != null) || undefined}>
      {leading}
      {search ? field : hasTitle ? (
        <div className={styles.title}>{title}</div>
      ) : null}

      {hasControls || resultCount != null ? (
        <div className={styles.end}>
          {hasControls && <div className={styles.controls}>{filter}{controls}{actions}</div>}
          {resultCount}
        </div>
      ) : null}
      {selectionBar}
    </div>
  )
}

// Keep the current filter and maintenance rows in the layout while bulk actions own the toolbar.
export function ListContext({ disabled, children }: { disabled: boolean; children: ReactNode }): JSX.Element {
  return <fieldset className={styles.context} disabled={disabled}>{children}</fieldset>
}
