import styles from './TagFilter.module.css'
import { Search } from 'lucide-react'
import { UI_ICON } from './iconDefaults'
import ContinuousGrid from './ContinuousGrid'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTagFilterOptions } from '../hooks/useTagFilterOptions'
import { useTagLabels } from '../hooks/useTagLabels'
import { useDebounce } from '../hooks/useDebounce'
import { isDismissExemptPortaledTarget } from '../lib/dismissLayerGuards'
import TextInput from './TextInput'
import Button from './Button'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'

interface TagItem {
  id: number
  label: string
  video_count: number
}

interface Props {
  libraryId?: number
  selected: number[]
  onChange: (ids: number[]) => void
  /** When false, selected tags only appear in the parent applied-filters bar. */
  showInlineChips?: boolean
  /** Compact chip cloud inside library filter popover (always visible). */
  variant?: 'default' | 'popover'
}

function TagChipCloud({
  items,
  offset,
  selected,
  disabled,
  loading,
  error,
  hasMore,
  onRetry,
  onToggle,
  onNeedRange
}: {
  offset: number
  items: TagItem[]
  selected: number[]
  disabled: (id: number) => boolean
  loading: boolean
  error: string | null
  hasMore: boolean
  onRetry: () => void
  onToggle: (id: number) => void
  onNeedRange: (start: number, end: number) => void
}): JSX.Element {
  const cloudRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ tag: HTMLElement; top: number } | null>(null)
  const end = offset + items.length
  const onScroll = (event: React.UIEvent<HTMLDivElement>): void => {
    const cloud = event.currentTarget
    const { scrollTop, clientHeight, scrollHeight } = cloud
    const previous = offset > 0 && scrollTop <= 24
    const next = hasMore && scrollHeight > clientHeight + 8 && scrollTop + clientHeight >= scrollHeight - 32
    if ((!previous && !next) || error) return
    // Keep one visible chip fixed when the three-page window drops or prepends a page.
    if (cloudRef.current) {
      const top = cloud.getBoundingClientRect().top
      const tag = Array.from(cloud.querySelectorAll<HTMLElement>('[data-tag-id]'))
        .find(el => el.getBoundingClientRect().bottom > top)
      anchor.current = tag ? { tag, top: tag.getBoundingClientRect().top - top } : null
    }
    if (previous) onNeedRange(offset - 100, offset + 199)
    else onNeedRange(Math.max(0, end - 200), end + 99)
  }

  useLayoutEffect(() => {
    const cloud = cloudRef.current
    const saved = anchor.current
    if (!cloud || !saved) return
    anchor.current = null
    if (saved.tag.isConnected) {
      cloud.scrollTop += saved.tag.getBoundingClientRect().top - cloud.getBoundingClientRect().top - saved.top
    }
  }, [offset])

  useLayoutEffect(() => {
    const cloud = cloudRef.current
    if (!cloud || loading || error || !hasMore || items.length === 0 || items.length >= 300) return
    if (cloud.scrollHeight <= cloud.clientHeight + 8) {
      onNeedRange(Math.max(0, end - 200), end + 99)
    }
  }, [items.length, end, hasMore, loading, error, onNeedRange])

  return (
    <>
      <div ref={cloudRef} className={styles.chipCloud} role="listbox" aria-label="标签" aria-multiselectable onScroll={onScroll}>
        {items.length === 0 && !loading && !error ? (
          <div className={styles.chipCloudEmpty}>无匹配标签</div>
        ) : (
          items.map((tag) => {
            const selectedTag = selected.includes(tag.id)
            return (
              <button
                key={tag.id}
                type="button"
                role="option"
                aria-selected={selectedTag}
                data-tag-id={tag.id}
                className={styles.chipCloudItem}
                disabled={disabled(tag.id)}
                onClick={() => onToggle(tag.id)}
              >
                <span className={styles.chipCloudName}>{tag.label}</span>
                <span className={styles.chipCloudCount}>{tag.video_count}</span>
              </button>
            )
          })
        )}
        {loading ? <span role="status">读取中…</span> : null}
      </div>
      {error ? <div role="alert">{error}<Button size="sm" onClick={onRetry}>重试</Button></div> : null}
    </>
  )
}

/**
 * Multi-select tag filter. Selecting multiple tags filters videos that contain ALL selected tags.
 */
export default function TagFilter({
  libraryId,
  selected,
  onChange,
  showInlineChips = true,
  variant = 'default'
}: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const addRef = useRef<HTMLDivElement>(null)

  const isCompact = variant === 'popover'

  const debouncedSearch = useDebounce(search.trim(), 250)
  const page = useTagFilterOptions(isCompact || open, debouncedSearch, libraryId)
  const byId = useTagLabels(selected, showInlineChips)

  useEffect(() => {
    if (!open || isCompact) return
    const onDocClick = (e: MouseEvent): void => {
      const target = e.target as Node
      if (addRef.current?.contains(target)) return
      if (isDismissExemptPortaledTarget(target)) return
      setOpen(false)
    }
    const timer = window.setTimeout(() => {
      document.addEventListener('mousedown', onDocClick)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('mousedown', onDocClick)
    }
  }, [open, isCompact])

  const toggle = (id: number): void => {
    if (!selected.includes(id) && selected.length >= 100) return
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])
  }

  const chips =
    showInlineChips &&
    selected.map((id) => (
      <button
        key={id}
        type="button"
        className={styles.chip}
        onClick={() => toggle(id)}
      >
        {byId.get(id) ?? id} ×
      </button>
    ))

  const atLimit = (id: number): boolean => !selected.includes(id) && selected.length >= 100

  const searchField = (
    <TextInput
      className={isCompact ? styles.chipCloudSearch : styles.popoverSearch}
      type={isCompact ? 'search' : 'text'}
      placeholder="搜索标签…"
      aria-label="搜索标签"
      maxLength={500}
      value={search}
      autoFocus={!isCompact}
      onChange={(e) => setSearch(e.target.value)}
    />
  )
  const hint = <div className={styles.hint} aria-live="polite">按名称{selected.length >= 100 ? ' · 最多选择100个标签' : ''}</div>

  if (isCompact) {
    return (
      <div className={`${styles.filter} ${styles.filterCompact}`}>
        <div className={styles.search}>
          <Search {...UI_ICON} />
          {searchField}
        </div>
        {selected.length >= 100 && hint}
        {showInlineChips && selected.length > 0 && (
          <div className={styles.selected} aria-label="已选标签">{chips}</div>
        )}
        <TagChipCloud
          key={JSON.stringify([libraryId, debouncedSearch])}
          offset={page.page?.offset ?? 0}
          items={page.items}
          selected={selected}
          disabled={atLimit}
          loading={page.loading}
          error={page.error}
          hasMore={page.hasMore}
          onRetry={page.reload}
          onToggle={toggle}
          onNeedRange={page.window.onVisibleRange}
        />
      </div>
    )
  }

  return (
    <div className={styles.filter}>
      <div className={styles.filterRow}>
        <div className={styles.filterAdd} ref={addRef}>
          <Button type="button" size="sm"  onClick={() => setOpen(value => !value)}>
            添加标签{selected.length ? ` (${selected.length})` : ''}
          </Button>
          {open ? (
            <div className={styles.popover}>
              {searchField}
              {hint}
              <div className={styles.pickerList}>
                <ContinuousGrid contained fill window={page.window} scope={`tag-filter:${debouncedSearch}`}
                  label="标签候选" emptyLabel="无标签" itemHeight={36} itemKey={tag => tag.id}
                  renderItem={tag => {
                    const selectedTag = selected.includes(tag.id)
                    return (
                      <label className={styles.option}>
                        <Checkbox checked={selectedTag} disabled={atLimit(tag.id)} onChange={() => toggle(tag.id)} />
                        <span className={styles.optionName}>{tag.label}</span>
                        <span className={styles.optionCount}>{tag.video_count}</span>
                      </label>
                    )
                  }} />
              </div>
            </div>
          ) : null}
        </div>
        {chips}
      </div>
    </div>
  )
}
