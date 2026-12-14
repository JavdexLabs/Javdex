import { useCallback, useEffect, useRef, useState } from 'react'
import { FixedSizeList, type ListChildComponentProps } from 'react-window'
import type {
  LibraryScanFileAuditEntry,
  LibraryScanSummary
} from '@shared/libraryTypes'
import type { ViewItem } from '@shared/scanAuditView'
import type { ScanAuditViewQuery } from '@shared/scanAuditReadTypes'
import { Copy, FolderOpen, CheckCircle2, FileSearch, ChevronLeft, ChevronRight } from 'lucide-react'
import { useElementSize } from '../../hooks/useElementSize'
import { useScanAuditViewPage } from '../../hooks/useScanAuditViewPage'
import SearchInput from '../SearchInput'
import EmptyState from '../EmptyState'
import Button from '../Button'
import IconButton from '../IconButton'
import SelectControl from '../SelectControl'
import { UI_ICON, UI_ICON_MD } from '../iconDefaults'
import UnrecognizedRow from './UnrecognizedRow'
import { api } from '../../api'
import { usePendingAuditPresence } from '../../hooks/usePendingAuditPresence'
import type { PendingItemKey } from '../../listView/pendingRoutes'
import { useToast } from '../Toast'
import styles from './LibraryScanAuditPanel.module.css'
import { useDesktopSession } from '../../desktop/DesktopSessionContext'
import {
  auditRowHeight,
  isCompactAuditRow,
  shouldVirtualizeAuditRows,
  type ScanAuditTab
} from './libraryScanAuditLayout'

const OUTCOME_LABEL: Record<LibraryScanFileAuditEntry['outcome'], string> = {
  added: '新增',
  updated: '更新',
  pending: '待确认',
  skipped: '跳过',
  unrecognized: '无法识别',
  strm_failure: 'STRM 失败',
  processing_failure: '处理失败'
}

function auditItemAnchor(item: ViewItem): string {
  if (item.groupId) return `group:${item.groupId}`
  if (item.path) return `path:${encodeURIComponent(item.path)}`
  return `item:${encodeURIComponent(item.key)}`
}

function getOutcomeClass(outcome?: LibraryScanFileAuditEntry['outcome']): string {
  switch (outcome) {
    case 'added':
      return styles.outcomeAdded
    case 'updated':
      return styles.outcomeUpdated
    case 'pending':
      return styles.outcomePending
    case 'unrecognized':
    case 'strm_failure':
    case 'processing_failure':
      return styles.outcomeFailed
    default:
      return ''
  }
}

export function ScanPathActions({ libraryId, path }: { libraryId: number; path: string }): JSX.Element {
  const toast = useToast()
  const { capabilities } = useDesktopSession()

  const copyPath = async (): Promise<void> => {
    await navigator.clipboard.writeText(path)
    toast.show('路径已复制', 'success')
  }

  const reveal = async (): Promise<void> => {
    const result = await api.scan.revealAuditFile(libraryId, path)
    if (!result.ok) {
      toast.show(result.fileMissing ? '文件已不存在' : result.error || '无法打开目录', 'error')
    }
  }

  return (
    <>
      <IconButton size="sm" icon={<Copy {...UI_ICON_MD} />} label="复制完整路径" onClick={() => void copyPath()} />
      {capabilities.revealLocalFile.allowed && (
        <IconButton size="sm" icon={<FolderOpen {...UI_ICON_MD} />} label="在文件夹中显示" onClick={() => void reveal()} />
      )}
    </>
  )
}

function AuditRowContent({
  libraryId,
  item,
  style,
  activeTab,
  onOpenAttention,
  onOpenPending,
  onResolvedUnrecognized
}: {
  libraryId: number
  item: ViewItem
  style?: React.CSSProperties
  activeTab: ScanAuditTab
  onOpenAttention: (item: ViewItem) => void
  onOpenPending: (target: PendingItemKey) => void
  onResolvedUnrecognized: (path: string) => void
}): JSX.Element {
  if (item.isUnrecognizedPending && item.path && item.rootId) {
    return (
      <div
        className={styles.rowSlot}
        style={style}
        data-audit-anchor={auditItemAnchor(item)}
        tabIndex={-1}
      >
        <UnrecognizedRow
          libraryId={libraryId}
          rootId={item.rootId}
          path={item.path}
          onResolved={onResolvedUnrecognized}
        />
      </div>
    )
  }

  const isSkipped = isCompactAuditRow(activeTab, item.outcome)
  const directory = !isSkipped && item.outcome && item.path?.endsWith(item.title)
    ? item.path.slice(0, -item.title.length) : ''

  return (
    <div
      className={styles.rowSlot}
      style={style}
      data-audit-anchor={auditItemAnchor(item)}
      tabIndex={-1}
    >
      <div className={`${styles.row}${isSkipped ? ` ${styles.skippedRow}` : ''}`}>
        <div className={styles.rowCopy}>
          <div className={styles.rowTitleRow}>
            {item.outcome ? (
              <span className={`${styles.rowOutcomeTag} ${getOutcomeClass(item.outcome)}`}>
                {OUTCOME_LABEL[item.outcome]}
              </span>
            ) : null}
            <strong className={styles.rowTitle} title={item.path ?? item.title}>
              {item.title}
            </strong>
            {item.status ? (
              <span
                className={`${styles.rowStateTag}${item.status === '待处理' ? ` ${styles.rowStateWarning}` : ''}`}
              >
                {item.status}
              </span>
            ) : null}
          </div>
          <div className={styles.rowSubtitle}>
            <span className={styles.reason} title={item.detail}>{item.detail}</span>
            {directory && <span className={styles.directory} title={item.path}>{directory}</span>}
          </div>
        </div>
        <div className={styles.rowActions}>
          {activeTab === 'all' && item.requiresAttention ? (
            <Button type="button" size="sm" onClick={() => onOpenAttention(item)}>
              处理
            </Button>
          ) : item.videoId ? (
            <Button variant="ghost" size="sm" data-video-id={item.videoId}>
              查看影片
            </Button>
          ) : null}
          {activeTab !== 'all' && item.pendingTarget ? (
            <Button
              type="button"
              size="sm"
              onClick={() => onOpenPending(item.pendingTarget!)}
            >
              处理待办
            </Button>
          ) : null}
          {item.path && <ScanPathActions libraryId={libraryId} path={item.path} />}
        </div>
      </div>
    </div>
  )
}

function AuditRow({
  index,
  style,
  data
}: ListChildComponentProps<{
  libraryId: number
  items: ViewItem[]
  activeTab: ScanAuditTab
  onOpenAttention: (item: ViewItem) => void
  onOpenPending: (target: PendingItemKey) => void
  onResolvedUnrecognized: (path: string) => void
}>): JSX.Element {
  return (
    <AuditRowContent
      libraryId={data.libraryId}
      item={data.items[index]}
      style={style}
      activeTab={data.activeTab}
      onOpenAttention={data.onOpenAttention}
      onOpenPending={data.onOpenPending}
      onResolvedUnrecognized={data.onResolvedUnrecognized}
    />
  )
}

export default function LibraryScanAuditPanel({
  summary,
  personal = false,
  initialTab = 'failed',
  onOpenVideo,
  onOpenPending,
  onRefreshHistory,
  revision
}: {
  summary: LibraryScanSummary
  personal?: boolean
  onRefreshHistory: () => Promise<void>
  revision: number
  initialTab?: 'all' | 'failed'
  onOpenVideo: (videoId: number) => void
  onOpenPending: (target: PendingItemKey) => void
}): JSX.Element {
  const [activeTab, setActiveTab] = useState<ScanAuditTab>(initialTab)
  const viewport = useElementSize<HTMLDivElement>()
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [outcome, setOutcome] = useState<LibraryScanFileAuditEntry['outcome'] | 'all'>('all')
  const [changesFilter, setChangesFilter] = useState<'all' | 'removed' | 'promoted' | 'deleted'>('all')
  const focusedPage = useRef<object | null>(null)
  const listContainerRef = useRef<HTMLDivElement | null>(null)
  const virtualListRef = useRef<FixedSizeList | null>(null)

  const totalAddedUpdated = summary.resourcesAdded + summary.resourcesUpdated
  const totalChanges =
    summary.resourcesRemoved + summary.primaryResourcesPromoted + summary.videosDeleted

  useEffect(() => {
    setActiveTab(initialTab)
    setPageState({ scope: '', offset: 0 })
    setSearch('')
    setDebouncedSearch('')
    setOutcome('all')
    setChangesFilter('all')
  }, [initialTab, summary.libraryId, summary.runId])

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 200)
    return () => clearTimeout(timer)
  }, [search, summary.libraryId, summary.runId, summary.finishedAt])

  const snapshot = { libraryId: summary.libraryId, runId: summary.runId, finishedAt: summary.finishedAt }
  const locale = navigator.language || Intl.DateTimeFormat().resolvedOptions().locale
  const pageScope = JSON.stringify([snapshot, activeTab, search, outcome, changesFilter, locale])
  const [pageState, setPageState] = useState<{
    scope: string; offset: number; anchor?: ScanAuditViewQuery['anchor']; focusKey?: string; focusOrigin?: Element | null
  }>({ scope: '', offset: 0 })
  const currentPage = pageState.scope === pageScope ? pageState : undefined
  const { page, error, loading, retry, request } = useScanAuditViewPage(snapshot, {
    tab: activeTab, search: activeTab === 'all' ? debouncedSearch : '', outcome, changesFilter,
    locale, limit: 100, offset: currentPage?.offset ?? 0, anchor: currentPage?.anchor
  }, revision, onRefreshHistory, activeTab !== 'all' || search === debouncedSearch)
  const pageItems = page?.items ?? []
  const total = page?.total
  const totalFailed = page?.attentionBadgeCount
  const pageIndex = Math.floor((page?.offset ?? currentPage?.offset ?? 0) / 100)
  const setPage = (index: number): void => setPageState({ scope: pageScope, offset: index * 100 })
  const resetPage = (): void => setPageState({ scope: '', offset: 0 })
  const handleResolvedUnrecognized = useCallback((): void => {
    // The resolved anchor may disappear; retain the server's actual page for the refresh.
    setPageState(previous => currentPage && previous === currentPage
      ? { scope: pageScope, offset: page?.offset ?? 0 } : previous)
    void retry()
  }, [currentPage, pageScope, page?.offset, retry])
  const targets = {groupIds:[] as number[],scrapeIds:[] as number[]}
  for (const item of pageItems) {
    const target=item.pendingTarget
    if (!target) continue
    if (target.domain==='scrape') targets.scrapeIds.push(Number(target.id))
    else targets.groupIds.push(Number(target.id))
  }
  const presence = usePendingAuditPresence(summary.libraryId, targets, `${pageScope}:${revision}:${request.key}`)
  const displayedItems = pageItems.map(item => {
    if (!item.pendingTarget) return item
    const known = presence.state === 'ready'
    const pending = known && presence.ids.has(`${item.pendingTarget.domain}:${item.pendingTarget.id}`)
    return { ...item, status: !known ? presence.state === 'error' ? '状态未知' : '读取中…' : pending ? '待处理' : '已处理',
      requiresAttention: pending, pendingTarget: pending ? item.pendingTarget : undefined }
  })

  const rowHeight = auditRowHeight(activeTab)
  const shouldVirtualize = shouldVirtualizeAuditRows(activeTab, displayedItems.length)

  useEffect(() => {
    virtualListRef.current?.scrollTo(0)
  }, [activeTab, changesFilter, outcome, search, summary.finishedAt, pageIndex])

  useEffect(() => {
    if (activeTab !== 'failed' || !page || !currentPage?.focusKey || focusedPage.current === currentPage) return
    const frame = window.requestAnimationFrame(() => {
      focusedPage.current = currentPage
      const activeElement = document.activeElement
      if (activeElement !== currentPage.focusOrigin && activeElement !== document.body &&
          activeElement !== document.documentElement) return
      // Paths never enter selector syntax: compare the exact encoded anchor on each current row.
      const rows = listContainerRef.current?.querySelectorAll<HTMLElement>('[data-audit-anchor]')
      const target = Array.from(rows ?? []).find(row => row.dataset.auditAnchor === currentPage.focusKey)
      target?.scrollIntoView({ block: 'center' })
      target?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeTab, currentPage, page])

  const handleTabChange = (tab: ScanAuditTab): void => {
    resetPage()
    setActiveTab(tab)
  }

  const handleOpenAttention = (item: ViewItem): void => {
    const focusOrigin = document.activeElement
    handleTabChange('failed')
    const anchor: ScanAuditViewQuery['anchor'] = item.groupId
      ? { kind: 'group', id: item.groupId }
      : item.path
        ? { kind: 'path', value: item.path, ...(item.rootId != null ? { rootId: item.rootId } : {}) }
        : undefined
    setPageState({
      scope: JSON.stringify([snapshot, 'failed', search, outcome, changesFilter, locale]),
      offset: 0, anchor, focusKey: auditItemAnchor(item), focusOrigin
    })
  }

  const tabs = [
    ['all', '全部文件', summary.scannedFiles],
    ['failed', '异常与待办', totalFailed],
    ['added_updated', '新增与更新', totalAddedUpdated],
    ['skipped', '已跳过', summary.skippedFiles],
    ['changes', '资源清理', totalChanges]
  ] as const
  const cleanup = [
    ['all', '全部', totalChanges],
    ['removed', '移除资源', summary.resourcesRemoved],
    ['promoted', '提升主资源', summary.primaryResourcesPromoted],
    ['deleted', personal ? '删除影片记录' : '移出无资源成员', summary.videosDeleted]
  ] as const

  return (
    <div className={styles.root}>
      <nav className={styles.tabsNav} aria-label="扫描审计分类">
        {tabs.map(([key, label, count]) => (
          <button key={key} type="button" aria-pressed={activeTab === key}
            className={`${styles.tabBtn}${activeTab === key ? ` ${styles.tabBtnActive}` : ''}`}
            onClick={() => handleTabChange(key)}>
            <span>{label}</span>
            <span className={styles.tabBadge} data-warning={key === 'failed' && !!count}>{count?.toLocaleString('zh-CN') ?? '…'}</span>
          </button>
        ))}
      </nav>
      <section className={styles.detail} aria-label="扫描审计明细">
        <div className={styles.toolbar}>
          {activeTab === 'all' ? (
            <div className={styles.filters}>
              <SearchInput variant="toolbar" fullWidth value={search} maxLength={500}
                onChange={event => { resetPage(); setSearch(event.target.value) }}
                placeholder="搜索番号、文件或路径" aria-label="搜索扫描明细" />
              <SelectControl value={outcome} aria-label="筛选扫描结果"
                onChange={event => { resetPage(); setOutcome(event.target.value as typeof outcome) }}>
                <option value="all">全部结果</option>
                {Object.entries(OUTCOME_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </SelectControl>
            </div>
          ) : activeTab === 'changes' ? (
            <div className={styles.subFilters}>
              {cleanup.map(([key, label, count]) => (
                <button key={key} type="button" className={styles.subFilterChip} aria-pressed={changesFilter === key}
                  onClick={() => { resetPage(); setChangesFilter(key) }}>
                  {label} ({count})
                </button>
              ))}
            </div>
          ) : (
            <span className={styles.description}>
              {activeTab === 'failed' && '无法识别、解析失败、处理失败及待确认归属的文件'}
              {activeTab === 'added_updated' && '本次新增或更新的影片资源'}
              {activeTab === 'skipped' && '未变更、时长不足或重复的文件'}
            </span>
          )}
          <div className={styles.pageInfo}>
            <span>{total?.toLocaleString('zh-CN') ?? '…'} 项</span>
            {total !== undefined && total > 100 && (
              <nav aria-label="扫描审计分页" className={styles.pagination}>
                <Button variant="ghost" size="sm" disabled={pageIndex === 0} onClick={() => setPage(pageIndex - 1)}>
                  <ChevronLeft {...UI_ICON_MD} />上一页
                </Button>
                <span>{pageIndex + 1} / {Math.ceil(total / 100)}</span>
                <Button variant="ghost" size="sm" disabled={(pageIndex + 1) * 100 >= total} onClick={() => setPage(pageIndex + 1)}>
                  下一页<ChevronRight {...UI_ICON_MD} />
                </Button>
              </nav>
            )}
          </div>
        </div>
        {presence.state === 'error' && <div role="status" className={styles.subFilters}>
          <span>待办状态读取失败</span><Button size="sm" onClick={presence.retry}>重试状态</Button>
        </div>}
        {loading ? (
          <EmptyState variant="compact" loading title="正在读取扫描明细…" />
        ) : error ? (
          <EmptyState variant="compact" title={<span role="alert">扫描明细读取失败：{error}</span>}>
            <Button onClick={() => void retry()}>重试</Button>
          </EmptyState>
        ) : pageItems.length > 0 ? (
          <div
            ref={listContainerRef}
            className={styles.list}
            onClick={(event) => {
              const target = (event.target as HTMLElement).closest<HTMLElement>(
                '[data-video-id]'
              )
              if (!target) return
              const videoId = Number(target.dataset.videoId)
              if (Number.isInteger(videoId) && videoId > 0) onOpenVideo(videoId)
            }}
          >
            {shouldVirtualize ? (
              <div ref={viewport.ref} className={styles.virtualViewport}>
                <FixedSizeList
                  ref={virtualListRef}
                  className={styles.virtualList}
                  height={viewport.height || 480}
                  width="100%"
                  itemCount={displayedItems.length}
                  itemSize={rowHeight}
                  itemData={{
                    libraryId: summary.libraryId,
                    items: displayedItems,
                    activeTab,
                    onOpenAttention: handleOpenAttention,
                    onOpenPending,
                    onResolvedUnrecognized: handleResolvedUnrecognized
                  }}
                >
                  {AuditRow}
                </FixedSizeList>
              </div>
            ) : (
              displayedItems.map((item) => (
                <AuditRowContent
                  key={item.key}
                  libraryId={summary.libraryId}
                  item={item}
                  activeTab={activeTab}
                  onOpenAttention={handleOpenAttention}
                  onOpenPending={onOpenPending}
                  onResolvedUnrecognized={handleResolvedUnrecognized}
                />
              ))
            )}
          </div>
        ) : page?.auditAvailable ? (
          <EmptyState variant="compact"
            icon={activeTab === 'failed' ? <CheckCircle2 {...UI_ICON} /> : <FileSearch {...UI_ICON} />}
            title={activeTab === 'failed' ? '没有异常或待办' : '没有符合条件的明细'}>
            {activeTab === 'all' && (search || outcome !== 'all') && (
              <Button size="sm" onClick={() => { resetPage(); setSearch(''); setOutcome('all') }}>清除筛选</Button>
            )}
          </EmptyState>
        ) : null}
        {!loading && !error && page?.auditAvailable === false && (
          <EmptyState variant="compact" title="此扫描仅保留了摘要，下一次扫描后会生成完整明细。" />
        )}
      </section>
    </div>
  )
}
