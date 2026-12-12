import { useQuery } from '@tanstack/react-query'
import { Ellipsis, FolderSearch, Settings } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { MediaLibrarySummary } from '@shared/mediaLibraryTypes'
import { api } from '../../api'
import { DetailMenuItem } from '../../components/DetailMenu'
import FloatingLayer from '../../components/FloatingLayer'
import IconButton from '../../components/IconButton'
import { UI_ICON } from '../../components/iconDefaults'
import { useToast } from '../../components/Toast'
import { useDesktopSession } from '../../desktop/DesktopSessionContext'
import { moveMenuItemFocus } from '../../lib/menuNavigation'
import { canRunMediaLibraryScan } from '../../mediaLibrarySettingsState'
import { scanKeys } from '../../query/queryKeys'
import styles from './LibraryActionsMenu.module.css'

export default function LibraryActionsMenu({ library, disabled, onSettings }: {
  library: MediaLibrarySummary | null
  disabled: boolean
  onSettings: () => void
}): JSX.Element {
  const { session, catalogReadsEnabled, capabilities } = useDesktopSession()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [scanning, setScanning] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const settings = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const visible = open && !disabled
  const writable = catalogReadsEnabled && capabilities.editCatalog.allowed
  const runnable = library != null && canRunMediaLibraryScan(library)
  const cleanupOnly = runnable && library.activeRootCount === 0
  const scans = useQuery({
    queryKey: scanKeys.active,
    queryFn: () => api.scan.getActive(),
    enabled: visible && writable && runnable && !scanning,
    staleTime: 0,
    refetchInterval: query => query.state.data?.length ? 2000 : false
  })
  const running = scanning || scans.data?.some(scan => scan.libraryId === library?.id)
  const scanLabel = running ? '正在扫描…' : cleanupOnly ? '执行待清理' : '扫描当前媒体库'

  function scanHint(): string | undefined {
    if (!library) return '暂时无法读取媒体库'
    if (!writable) return '当前资料库不可写入'
    if (!runnable) return '请先添加或启用来源目录'
    if (running) return '可在任务中心查看进度'
    if (scans.isError) return '请重新打开菜单以读取扫描状态'
    if (scans.data?.length) return '其他媒体库正在扫描'
    return undefined
  }
  const hint = scanHint()
  const scanDisabled = Boolean(hint) || scans.isPending || scans.isFetching

  useEffect(() => { if (disabled) setOpen(false) }, [disabled])

  function closeMenu(): void {
    trigger.current?.focus({ preventScroll: true })
    setOpen(false)
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.key === 'Tab') {
      if (event.shiftKey) event.preventDefault()
      closeMenu()
      return
    }
    moveMenuItemFocus(event)
  }

  async function startScan(): Promise<void> {
    if (!library || scanDisabled) return
    closeMenu()
    setScanning(true)
    const key = `library-scan-${session.catalogId}-${library.id}`
    const name = `「${library.name}」`
    toast.show(`正在扫描${name}，可在任务中心查看进度`, 'info', key)
    try {
      const result = await api.scan.run(library.id)
      if (result.cancelled) {
        toast.show(`${name}扫描已取消`, 'info', key)
      } else if (result.failed || result.offlineFolders.length) {
        toast.show(`${name}扫描结束，部分文件或目录未能处理，请在任务中心查看详情`, 'info', key)
      } else {
        toast.show(cleanupOnly ? `${name}清理完成` : `${name}扫描完成，新导入 ${result.imported} 部`, 'success', key)
      }
    } catch (error) {
      toast.show(`${name}扫描失败，${error instanceof Error ? error.message : String(error)}`, 'error', key)
    } finally {
      setScanning(false)
    }
  }

  return (
    <>
      <IconButton ref={trigger} size="control" className={styles.trigger} icon={<Ellipsis {...UI_ICON} />}
        label="媒体库更多操作" disabled={disabled} aria-haspopup="menu" aria-expanded={visible}
        aria-controls={visible ? menuId : undefined} onClick={() => setOpen(value => !value)} />
      <FloatingLayer open={visible} anchorRef={trigger} initialFocusRef={settings} side="bottom" align="end"
        className={styles.panel} onClose={() => setOpen(false)}>
        <div id={menuId} role="menu" aria-label="媒体库操作" onKeyDown={onKeyDown} onBlur={event => {
          if (event.relatedTarget !== trigger.current && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
        }}>
          <DetailMenuItem ref={settings} className={styles.item} onClick={() => { closeMenu(); onSettings() }}>
            <Settings {...UI_ICON} />媒体库设置
          </DetailMenuItem>
          <DetailMenuItem className={styles.item} disabled={scanDisabled} onClick={() => void startScan()}
            aria-label={scanLabel} aria-description={hint}>
            <FolderSearch {...UI_ICON} />
            <span>{scanLabel}{hint && <small className={styles.hint}>{hint}</small>}</span>
          </DetailMenuItem>
        </div>
      </FloatingLayer>
    </>
  )
}
