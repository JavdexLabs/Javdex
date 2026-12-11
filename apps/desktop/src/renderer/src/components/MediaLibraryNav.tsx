import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'
import { useEffect, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Plus } from 'lucide-react'
import { api } from '../api'
import { clearListScrollForPrimaryNav } from '../listView/listViewMemory'
import {
  mediaLibraryPath,
  mediaLibrarySettingsPath,
  parseActiveMediaLibraryId,
  rememberMediaLibrarySettingsLibraryId
} from '../listView/mediaLibraryRoutes'
import {
  primaryListRoot,
  primaryNavLinkTo,
  resolvePrimaryNavTarget
} from '../listView/primaryNavigationMemory'
import { ROUTE_PATH } from '../listView/routePaths'
import { NavIcon } from './NavIcons'
import { usePluginDevLeaveGuard } from './pluginDev/PluginDevLeaveGuard'
import styles from './MediaLibraryNav.module.css'
import IconButton from './IconButton'
import LibraryName from './LibraryName'
import { UI_ICON_SM } from './iconDefaults'
import MediaLibraryCreateModal from './MediaLibraryCreateModal'
import { useToast } from './Toast'
import { mediaLibraryKeys } from '../query/queryKeys'
import { mediaLibraryIdentityStyle } from './mediaLibraryIdentity'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { SidebarNavIcon, SidebarNavLabel, SidebarNavLink, SidebarNavRow } from './SidebarNav'

export function useNavigationLibraries() {
  const { catalogReadsEnabled } = useDesktopSession()
  return useQuery({
    queryKey: mediaLibraryKeys.fullList(),
    queryFn: () => api.mediaLibraries.list({ includeArchived: true }),
    staleTime: 10_000,
    enabled: catalogReadsEnabled
  })
}

export default function MediaLibraryNav({ librariesQuery }: {
  librariesQuery: ReturnType<typeof useNavigationLibraries>
}): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const { requestLeave } = usePluginDevLeaveGuard()
  const [createOpen, setCreateOpen] = useState(false)
  const activeRoot = primaryListRoot(location.pathname)
  const activeLibraryId = parseActiveMediaLibraryId(location.pathname, location.search)
  useEffect(() => {
    if (activeLibraryId) rememberMediaLibrarySettingsLibraryId(activeLibraryId)
  }, [activeLibraryId])
  const { session, capabilities, catalogReadsEnabled } = useDesktopSession()
  const activeLibraries = (librariesQuery.data ?? []).filter(
    (library) => library.status === 'active'
  )

  const handleCreated = (library: { id: number; name: string }, scanAfterCreate: boolean): void => {
    setCreateOpen(false)
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['media-libraries'] }),
      queryClient.invalidateQueries({ queryKey: ['home'] })
    ])
    toast.show(`媒体库“${library.name}”已创建`, 'success')
    const go = (): void => navigate(
      session.mode === 'remote'
        ? mediaLibrarySettingsPath(library.id, 'sources')
        : mediaLibraryPath(library.id)
    )
    if (location.pathname === ROUTE_PATH.settingsPluginDev) requestLeave(go)
    else go()
    if (scanAfterCreate) {
      void api.scan
        .run(library.id)
        .then((result) => {
          toast.show(
            result.cancelled
              ? `媒体库“${library.name}”首次扫描已取消`
              : `媒体库“${library.name}”首次扫描完成：导入 ${result.imported} 部`,
            result.cancelled ? 'info' : 'success'
          )
        })
        .catch((error) => toast.show(String((error as Error).message ?? error), 'error'))
    }
  }

  const handleClick = (event: MouseEvent<HTMLAnchorElement>, to: string): void => {
    event.preventDefault()
    if (to === activeRoot) clearListScrollForPrimaryNav(to)
    const target = resolvePrimaryNavTarget(to, location.pathname, location.search)
    if (target == null) return
    const go = (): void => navigate(target)
    if (location.pathname === ROUTE_PATH.settingsPluginDev) requestLeave(go)
    else go()
  }

  return (
    <>
      <div
        className={styles.group}
        data-active={activeLibraries.some((library) => library.id === activeLibraryId) || undefined}
        role="group"
        aria-label="媒体库"
      >
        <div className={styles.groupHeader}>
          <div className={styles.groupTitle}>
            <span>媒体库</span>
            {catalogReadsEnabled && librariesQuery.isSuccess ? (
              <span className={styles.groupCount} aria-hidden>
                {activeLibraries.length}
              </span>
            ) : null}
          </div>
          <IconButton
            className={styles.addButton}
            size="sm"
            label="新建媒体库"
            disabled={!catalogReadsEnabled || !capabilities.editCatalog.allowed}
            icon={<Plus {...UI_ICON_SM} />}
            onClick={() => setCreateOpen(true)}
          />
        </div>
        <div className={styles.list} aria-label="媒体库列表">
          {!catalogReadsEnabled ? (
            <div className={styles.status} role="status">
              {session.state === 'starting' ? '正在连接…' : '资料库暂不可用'}
            </div>
          ) : librariesQuery.isPending ? (
            <div className={styles.status} role="status">
              正在读取…
            </div>
          ) : librariesQuery.isError ? (
            <button
              type="button"
              className={styles.retry}
              onClick={() => void librariesQuery.refetch()}
            >
              读取失败，重试
            </button>
          ) : activeLibraries.length === 0 ? (
            <div className={styles.status}>暂无媒体库</div>
          ) : (
            <>
              {activeLibraries.map((library) => {
                const to = mediaLibraryPath(library.id)
                const warning = library.pendingRemovalRootCount > 0 ? `${library.pendingRemovalRootCount} 个来源待移除` : undefined
                return (
                  <SidebarNavRow key={library.id}>
                    <SidebarNavLink
                      to={primaryNavLinkTo(to, location.pathname, location.search)}
                      draggable={false}
                      onClick={(event) => handleClick(event, to)}
                      className={styles.item}
                      active={activeLibraryId === library.id}
                      title={library.name}
                      aria-label={warning ? `${library.name}，${warning}` : library.name}
                    >
                      <SidebarNavIcon
                        className={styles.icon}
                        style={mediaLibraryIdentityStyle(library.color)}
                      >
                        <NavIcon name={library.icon} />
                      </SidebarNavIcon>
                      <SidebarNavLabel className={styles.name}><LibraryName name={library.name} /></SidebarNavLabel>
                      {warning && <span className={styles.warning} title={warning} aria-hidden />}
                    </SidebarNavLink>
                  </SidebarNavRow>
                )
              })}
            </>
          )}
        </div>
      </div>
      {createOpen ? (
        // The sidebar establishes a clipped stacking context; mount the dialog at
        // the document root so its fixed backdrop and form cover the full window.
        createPortal(
          <MediaLibraryCreateModal
            onCancel={() => setCreateOpen(false)}
            onCreated={handleCreated}
            remoteMode={session.mode === 'remote'}
          />,
          document.body
        )
      ) : null}
    </>
  )
}
