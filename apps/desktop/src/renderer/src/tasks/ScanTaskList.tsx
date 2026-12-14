import { useId, useState, type ReactNode } from 'react'
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  ChevronLeft, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleMinus, CircleStop,
  CircleX, FolderSearch, History, ScanLine, Settings2, TriangleAlert
} from 'lucide-react'
import type { MediaLibrarySummary } from '@shared/mediaLibraryTypes'
import type { LibraryScanProgressEvent, LibraryScanSummary } from '@shared/libraryTypes'
import { api } from '../api'
import Button from '../components/Button'
import EmptyState from '../components/EmptyState'
import { UI_ICON, UI_ICON_MD } from '../components/iconDefaults'
import LibraryName from '../components/LibraryName'
import { mediaLibraryIdentityStyle } from '../components/mediaLibraryIdentity'
import { useToast } from '../components/Toast'
import { canRunMediaLibraryScan } from '../mediaLibrarySettingsState'
import { NavIcon } from '../components/NavIcons'
import LibraryScanAuditPanel, { ScanPathActions } from '../components/settings/LibraryScanAuditPanel'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { navigateToVideoDetail } from '../listView/listNavigation'
import { mediaLibrarySettingsPath } from '../listView/mediaLibraryRoutes'
import { ROUTE_PATH } from '../listView/routePaths'
import { pendingCenterPath } from '../listView/pendingRoutes'
import { formatScanTime, scanCompletionNotice, SCAN_TRIGGER_LABEL } from '../mediaLibraryScanState'
import { mediaLibraryKeys, scanKeys } from '../query/queryKeys'
import { settingsPath } from '../settings/settingsRoutes'
import { scanAuditPendingCenterPath, scanTaskDetailPath, taskCenterPath } from './taskCenterRoutes'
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
  detailLibraryId: number | null
  libraries: MediaLibrarySummary[]
  loading: boolean
  error: boolean
  active: LibraryScanProgressEvent[]
  refresh(): Promise<void>
}

function useScanStart(active: LibraryScanProgressEvent[], loading: boolean, error: boolean) {
  const { session, catalogReadsEnabled, capabilities } = useDesktopSession()
  const toast = useToast()
  const client = useQueryClient()
  const mutationKey = ['task-center', 'start-scan', session.catalogId, session.serverId, session.generation]
  const [pending] = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: mutation => mutation.state.variables as MediaLibrarySummary
  })
  const start = useMutation({
    mutationKey,
    mutationFn: (library: MediaLibrarySummary) => api.scan.run(library.id),
    onSuccess: (result, library) => {
      const notice = scanCompletionNotice(library, result)
      toast.show(notice.message, notice.tone)
    },
    onError: (cause, library) => toast.show(`「${library.name}」扫描失败，${cause.message}`, 'error'),
    onSettled: async (_result, _error, { id }) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: scanKeys.active }),
        client.invalidateQueries({ queryKey: scanKeys.taskResult(id) }),
        client.invalidateQueries({ queryKey: scanKeys.latest(id) }),
        client.invalidateQueries({ queryKey: mediaLibraryKeys.activeList() })
      ])
    }
  })
  const blocked = error ? '扫描状态读取失败，请先刷新' : loading ? '正在读取扫描状态'
    : active.length || pending ? '其他媒体库正在扫描' : undefined
  const available = (library: MediaLibrarySummary) =>
    catalogReadsEnabled && capabilities.editCatalog.allowed && canRunMediaLibraryScan(library)
  return {
    available,
    pendingId: pending?.id,
    blocked,
    run(library: MediaLibrarySummary) {
      if (available(library) && !blocked && !client.isMutating({ mutationKey })) start.mutate(library)
    }
  }
}

type ScanStart = ReturnType<typeof useScanStart>

function ScanStartButton({ library, command }: { library: MediaLibrarySummary; command: ScanStart }): JSX.Element {
  const pending = command.pendingId === library.id
  const label = library.activeRootCount ? '开始扫描' : '执行待清理'
  return (
    <Button size="sm" className={styles.start} busy={pending} disabled={!!command.blocked}
      title={pending ? '正在启动扫描' : command.blocked ?? `${label} · ${library.name}`}
      onClick={() => command.run(library)}>
      <ScanLine {...UI_ICON_MD} />{label}
    </Button>
  )
}

export default function ScanTaskList({ detailLibraryId, libraries, loading, error, active, refresh }: ScanListProps): JSX.Element {
  const start = useScanStart(active, loading, error)
  if (detailLibraryId !== null) {
    return <ScanTaskDetail start={start} key={detailLibraryId} libraryId={detailLibraryId}
      knownLibrary={libraries.find(item => item.id === detailLibraryId)}
      active={active.some(run => run.libraryId === detailLibraryId)} />
  }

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
        <ScanTask start={start} key={library.id} library={library} active={active.find(run => run.libraryId === library.id)}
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

function useScanResult(libraryId: number, enabled: boolean, refetchOnWindowFocus = true) {
  const { catalogReadsEnabled } = useDesktopSession()
  return useQuery({
    queryKey: scanKeys.taskResult(libraryId),
    queryFn: () => api.scan.getAuditHeader(libraryId),
    enabled: catalogReadsEnabled && enabled,
    refetchOnWindowFocus,
    staleTime: 0
  })
}

function ScanIdentity({ library, status, children }: {
  library: MediaLibrarySummary
  status: keyof typeof states
  children: ReactNode
}): JSX.Element {
  const { label, icon: StatusIcon, tone } = states[status]
  return (
    <div className={styles.identity}>
      <span className={styles.icon} style={mediaLibraryIdentityStyle(library.color)}><NavIcon name={library.icon} /></span>
      <div className={styles.info}>
        <div className={styles.title}>
          <h3 className={styles.name} title={library.name}><LibraryName name={library.name} /></h3>
          <span className={styles.status} data-tone={tone} aria-live="polite"><StatusIcon {...UI_ICON_MD} />{label}</span>
        </div>
        {children}
      </div>
    </div>
  )
}

function ScanTask({ library, active, refresh, loading, statusUnavailable, start }: {
  start: ScanStart
  library: MediaLibrarySummary
  active?: LibraryScanProgressEvent
  refresh(): Promise<void>
  loading: boolean
  statusUnavailable: boolean
}): JSX.Element {
  const { capabilities } = useDesktopSession()
  const latest = useScanResult(library.id, !active)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancelHint = useId()
  const showStart = !active && start.available(library)
  const summary = !active && latest.data?.summary?.libraryId === library.id ? latest.data.summary : null
  const status = statusUnavailable ? 'unavailable' : active ? 'running'
    : loading || latest.isFetching || latest.isPending ? 'loading'
      : latest.isError ? 'error' : summary?.status ?? 'idle'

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
        <ScanIdentity library={library} status={status}>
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
        </ScanIdentity>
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
          {showStart && <ScanStartButton library={library} command={start} />}
          {summary && !latest.isError && (
            <Link draggable={false} className={styles.link} to={scanTaskDetailPath(library.id)}
              aria-label={`${library.name}的扫描明细`}>扫描明细<ChevronRight {...UI_ICON_MD} /></Link>
          )}
          <Link draggable={false} className={`${styles.link} ${styles.settings}`} to={mediaLibrarySettingsPath(library.id, 'sources')}
            title="扫描设置" aria-label={`${library.name}的扫描设置`}>
            <Settings2 {...UI_ICON} />{(!summary || latest.isError) && !showStart && '扫描设置'}
          </Link>
        </div>
      </div>
      {summary?.errorSummary && <ScanNotices summary={summary} brief />}
      {(error || (!active && latest.isError)) && (
        <p className={styles.alert} role="alert"><CircleAlert {...UI_ICON} />{error ?? '扫描结果读取失败，请刷新后重试。'}</p>
      )}
    </section>
  )
}

function ScanTaskDetail({ libraryId, knownLibrary, active, start }: {
  start: ScanStart
  libraryId: number
  knownLibrary?: MediaLibrarySummary
  active: boolean
}): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const { catalogReadsEnabled } = useDesktopSession()
  // Archived libraries can open the latest result from settings but are absent from the active list.
  const lookup = useQuery({
    queryKey: mediaLibraryKeys.detail(libraryId),
    queryFn: () => api.mediaLibraries.get(libraryId),
    enabled: catalogReadsEnabled && !knownLibrary
  })
  const library = knownLibrary ?? lookup.data
  // A focus refetch changes the audit revision and would remount the list behind a video.
  const latest = useScanResult(libraryId, !!library, location.pathname === ROUTE_PATH.tasks)
  const summary = latest.data?.summary
  const needsAttention = summary && (summary.failedFiles > 0 || summary.pendingScanGroups > 0 ||
    summary.pendingScanResources > 0 || (latest.data?.unrecognizedCount ?? 0) > 0)
  const loading = !library ? lookup.isPending : latest.isPending || !latest.isFetchedAfterMount
  return (
    <div className={`${styles.sheet} ${styles.detailSheet}`}>
      <header className={styles.header}>
        <div className={styles.breadcrumb}>
          <Link draggable={false} className={styles.link} to={taskCenterPath('scan')}>
            <ChevronLeft {...UI_ICON} />全部扫描
          </Link>
          <h2 className={styles.heading}>扫描明细</h2>
        </div>
        {library && (
          <div className={styles.detailActions}>
            {!active && start.available(library) && <ScanStartButton library={library} command={start} />}
            <Link draggable={false} className={styles.link} to={mediaLibrarySettingsPath(library.id, 'sources')}>
              <Settings2 {...UI_ICON} />扫描设置
            </Link>
          </div>
        )}
      </header>
      {!library && lookup.isError ? (
        <EmptyState variant="compact" title="媒体库读取失败">
          <Button size="sm" onClick={() => void lookup.refetch()}>重试</Button>
        </EmptyState>
      ) : loading ? (
        <EmptyState variant="compact" loading title="正在读取扫描结果…" />
      ) : !library ? (
        <EmptyState variant="compact" title="此媒体库已不存在或不可用" />
      ) : latest.isError ? (
        <EmptyState variant="compact" title="扫描结果读取失败">
          <Button size="sm" onClick={() => void latest.refetch()}>重试</Button>
        </EmptyState>
      ) : !summary || summary.libraryId !== libraryId ? (
        <EmptyState variant="compact" title="尚无扫描记录" />
      ) : (
        <section className={`${styles.row} ${styles.detailContent}`} aria-label={`${library.name}的扫描明细`}>
          <div className={styles.detailSummary}>
            <ScanIdentity library={library} status={summary.status}>
              <span className={styles.time}>
                {SCAN_TRIGGER_LABEL[summary.trigger]}扫描 · {formatScanTime(summary.startedAt)} 至 {formatScanTime(summary.finishedAt)}
              </span>
            </ScanIdentity>
            <ResultMetrics summary={summary} />
          </div>
          {active && <p className={styles.running} role="status">正在扫描，以下为上一次扫描结果。</p>}
          <ScanNotices summary={summary} />
          <LibraryScanAuditPanel
            key={summary.runId}
            summary={summary}
            personal={library.productionType === 'personal'}
            initialTab={needsAttention ? 'failed' : 'all'}
            revision={latest.dataUpdatedAt}
            onRefreshHistory={async () => { await latest.refetch({ throwOnError: true }) }}
            onOpenPending={target => navigate(scanAuditPendingCenterPath(libraryId, target))}
            onOpenVideo={videoId => navigateToVideoDetail(navigate, location, videoId)}
          />
        </section>
      )}
    </div>
  )
}

function ScanNotices({ summary, brief = false }: { summary: LibraryScanSummary; brief?: boolean }): JSX.Element | null {
  const { errorSummary, offlineFolders, strmFailures, omittedStrmFailures = 0 } = summary
  const strmCount = (strmFailures?.length ?? 0) + omittedStrmFailures
  const message = [
    offlineFolders.length > 0 && `${offlineFolders.length} 个离线目录`,
    strmCount > 0 && `${strmCount} 个 STRM 失败项`,
    errorSummary
  ].filter(Boolean).join(' · ')
  if (!message) return null
  return (
    <details className={styles.issue} data-partial={summary.status !== 'failed'}>
      <summary className={styles.issueSummary}>
        <CircleAlert {...UI_ICON_MD} />
        <span className={styles.reason}>{brief ? errorSummary : message}</span>
        <span className={styles.issueAction}>{brief ? '错误详情' : '扫描提示'}</span>
        <ChevronDown className={styles.chevron} {...UI_ICON_MD} />
      </summary>
      <div className={styles.issueDetail}>
        {errorSummary && <div>{errorSummary}</div>}
        {!brief && offlineFolders.length > 0 && <>
          <strong>离线目录</strong>
          {offlineFolders.map(folder => (
            <div key={folder} className={styles.path}>
              <span>{folder}</span>
              <ScanPathActions libraryId={summary.libraryId} path={folder} />
            </div>
          ))}
        </>}
        {!brief && strmCount > 0 && <>
          <strong>STRM 失败项</strong>
          {strmFailures?.map(failure => (
            <div key={`${failure.sourcePath}:${failure.code}`}>{failure.sourcePath} · {failure.message}</div>
          ))}
          {omittedStrmFailures > 0 && <div>另有 {omittedStrmFailures} 项未显示</div>}
        </>}
      </div>
    </details>
  )
}
