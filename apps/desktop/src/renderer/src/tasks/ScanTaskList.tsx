import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleMinus, CircleStop,
  CircleX, FolderSearch, History, ScanLine, TriangleAlert
} from 'lucide-react'
import type { MediaLibrarySummary } from '@shared/mediaLibraryTypes'
import type { LibraryScanProgressEvent, LibraryScanSummary } from '@shared/libraryTypes'
import { api } from '../api'
import Button from '../components/Button'
import EmptyState from '../components/EmptyState'
import { UI_ICON, UI_ICON_MD } from '../components/iconDefaults'
import LibraryName from '../components/LibraryName'
import { mediaLibraryIdentityStyle } from '../components/mediaLibraryIdentity'
import { NavIcon } from '../components/NavIcons'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { mediaLibrarySettingsPath } from '../listView/mediaLibraryRoutes'
import { pendingCenterPath } from '../listView/pendingRoutes'
import { formatScanTime, SCAN_TRIGGER_LABEL } from '../mediaLibraryScanState'
import { scanKeys } from '../query/queryKeys'
import { settingsPath } from '../settings/settingsRoutes'
import styles from './ScanTaskList.module.css'

const states = {
  running: { label: '扫描中', icon: ScanLine, tone: 'accent' },
  success: { label: '已完成', icon: CircleCheck, tone: 'success' },
  completed_with_errors: { label: '部分失败', icon: TriangleAlert, tone: 'warning' },
  failed: { label: '扫描失败', icon: CircleX, tone: 'danger' },
  cancelled: { label: '已取消', icon: CircleMinus, tone: 'neutral' },
  idle: { label: '尚未扫描', icon: CircleDashed, tone: 'neutral' },
  loading: { label: '读取中…', icon: CircleDashed, tone: 'neutral' },
  unavailable: { label: '状态未知', icon: CircleAlert, tone: 'warning' },
  error: { label: '读取失败', icon: CircleAlert, tone: 'danger' }
}

type ScanListProps = {
  libraries: MediaLibrarySummary[]
  loading: boolean
  error: boolean
  active: LibraryScanProgressEvent[]
  refresh(): Promise<void>
}

export default function ScanTaskList({ libraries, loading, error, active, refresh }: ScanListProps): JSX.Element {
  if (!libraries.length && !error) {
    return (
      <EmptyState variant="compact" loading={loading} icon={<FolderSearch size={24} aria-hidden />}
        title={loading ? '正在读取媒体库…' : '暂无媒体库'}
        description={!loading && '添加媒体库及来源目录后，可在此查看扫描进度。'}>
        {!loading && <Link draggable={false} className={styles.link} to={settingsPath('library')}>打开媒体库设置</Link>}
      </EmptyState>
    )
  }

  return (
    <div className={styles.sheet}>
      <header className={styles.header}>
        <h2 className={styles.heading}><History {...UI_ICON} />最近扫描</h2>
        <span>
          {!error && active.length > 0 && <span className={styles.running}>{active.length} 项进行中 · </span>}
          {libraries.length > 0 && `共 ${libraries.length} 个媒体库`}
        </span>
      </header>
      {error && <p className={styles.alert} role="alert"><CircleAlert {...UI_ICON} />扫描状态读取失败，请刷新后重试。</p>}
      {libraries.map(library => (
        <ScanTask key={library.id} library={library} active={active.find(run => run.libraryId === library.id)}
          refresh={refresh} loading={loading} statusUnavailable={error} />
      ))}
    </div>
  )
}

function Metric({ label, value, tone }: { label: string; value?: number; tone?: 'accent' | 'danger' }): JSX.Element {
  return (
    <div className={styles.metric}>
      <dt>{label}</dt>
      <dd className={styles.value} data-tone={value ? tone : 'muted'} data-wide={value != null && value >= 10_000_000}>
        {value?.toLocaleString('zh-CN') ?? '—'}
      </dd>
    </div>
  )
}

function ResultMetrics({ summary }: { summary?: LibraryScanSummary | null }): JSX.Element {
  return (
    <dl className={styles.metrics}>
      <Metric label="扫描文件" value={summary?.scannedFiles} />
      <Metric label="新增资源" value={summary?.resourcesAdded} tone="accent" />
      <Metric label="更新资源" value={summary?.resourcesUpdated} />
      <Metric label="失败文件" value={summary?.failedFiles} tone="danger" />
    </dl>
  )
}

function ScanTask({ library, active, refresh, loading, statusUnavailable }: {
  library: MediaLibrarySummary
  active?: LibraryScanProgressEvent
  refresh(): Promise<void>
  loading: boolean
  statusUnavailable: boolean
}): JSX.Element {
  const { capabilities, catalogReadsEnabled } = useDesktopSession()
  const latest = useQuery({
    queryKey: scanKeys.taskResult(library.id),
    queryFn: () => api.scan.getAuditHeader(library.id),
    enabled: catalogReadsEnabled && !active,
    staleTime: 0
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancelHint = useId()
  const summary = active ? null : latest.data?.summary
  const status = statusUnavailable ? 'unavailable' : active ? 'running'
    : loading || latest.isFetching || latest.isPending ? 'loading'
      : latest.isError ? 'error' : summary?.status ?? 'idle'
  const { label, icon: StatusIcon, tone } = states[status]

  async function cancel(): Promise<void> {
    if (!active || busy || !capabilities.editCatalog.allowed) return
    setBusy(true)
    setError(null)
    try {
      if (!await api.scan.cancel(active.runId)) setError('该扫描已结束，请刷新状态。')
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={styles.row} aria-label={`${library.name}扫描`}>
      <div className={styles.main}>
        <div className={styles.identity}>
          <span className={styles.icon} style={mediaLibraryIdentityStyle(library.color)}><NavIcon name={library.icon} /></span>
          <div className={styles.info}>
            <div className={styles.title}>
              <h3 className={styles.name} title={library.name}><LibraryName name={library.name} /></h3>
              <span className={styles.status} data-tone={tone} aria-live="polite"><StatusIcon {...UI_ICON_MD} />{label}</span>
            </div>
            {active ? (
              <span className={styles.file} title={active.progress.currentFile}>
                <bdi>{active.progress.currentFile || '正在准备扫描…'}</bdi>
              </span>
            ) : summary ? (
              <span className={styles.time}>
                <time dateTime={summary.finishedAt}>{formatScanTime(summary.finishedAt)}</time>
                <span className={styles.trigger}> · {SCAN_TRIGGER_LABEL[summary.trigger]}扫描</span>
              </span>
            ) : status === 'idle' && (
              <span>{library.activeRootCount ? `已启用 ${library.activeRootCount} 个来源目录`
                : library.pendingCleanupJobCount ? '有待清理的来源目录' : '请先添加或启用来源目录'}</span>
            )}
          </div>
        </div>
        {active ? (
          <div className={styles.activity}>
            <dl className={styles.metrics}>
              <Metric label="已扫描" value={active.progress.scanned} />
              <Metric label="已导入" value={active.progress.imported} tone="accent" />
            </dl>
            <div className={styles.cancel}>
              <Button className={styles.stop} size="sm" variant="dangerGhost" busy={busy}
                disabled={!capabilities.editCatalog.allowed} aria-describedby={cancelHint} onClick={() => void cancel()}>
                <CircleStop {...UI_ICON_MD} />取消扫描
              </Button>
              <span id={cancelHint}>取消后保留已提交的结果</span>
            </div>
          </div>
        ) : <ResultMetrics summary={summary} />}
        <div className={styles.actions}>
          {library.pendingScanGroupCount > 0 && (
            <Link draggable={false} className={`${styles.link} ${styles.pending}`}
              to={pendingCenterPath({ type: 'scan', libraryId: library.id })}>
              确认资源归属 <span>{library.pendingScanGroupCount}</span><ChevronRight {...UI_ICON_MD} />
            </Link>
          )}
          <Link draggable={false} className={styles.link} to={mediaLibrarySettingsPath(library.id, 'sources')}
            aria-label={`${library.name}的扫描设置与详情`}>设置与详情<ChevronRight {...UI_ICON_MD} /></Link>
        </div>
      </div>
      {summary?.errorSummary && (
        <details className={styles.issue} data-partial={summary.status === 'completed_with_errors'}>
          <summary className={styles.issueSummary}>
            <CircleAlert {...UI_ICON_MD} />
            <span className={styles.reason}>{summary.errorSummary}</span>
            <span className={styles.issueAction}>扫描详情</span>
            <ChevronDown className={styles.chevron} {...UI_ICON_MD} />
          </summary>
          <div className={styles.issueDetail}>{summary.errorSummary}</div>
        </details>
      )}
      {(error || (!active && latest.isError)) && (
        <p className={styles.alert} role="alert"><CircleAlert {...UI_ICON} />{error ?? '扫描结果读取失败，请刷新后重试。'}</p>
      )}
    </section>
  )
}
