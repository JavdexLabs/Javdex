import TextInput from '../components/TextInput'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, CircleAlert, Folder, FolderOpen, HardDrive, Info, Network, Search } from 'lucide-react'
import type { CreateRootSelection } from '@shared/manage/primitives'
import type { NetworkRootCommit, NetworkRootPreview } from '@shared/networkRoot'
import type { BrowseMediaMountInput, BrowseMediaMountResult } from '@shared/mediaLibraryIpcContract'
import { api } from '../api'
import Button from '../components/Button'
import Modal from '../components/Modal'
import { AppFormField } from '../components/FormPrimitives'
import SelectControl from '../components/SelectControl'
import Spinner from '../components/Spinner'
import styles from './MediaLibrarySettingsPage.module.css'

const EMPTY_MOUNTS: BrowseMediaMountResult['mounts'] = []

export default function RemoteRootPicker({
  title = '添加服务端来源目录',
  confirmText = '添加此目录',
  busy: parentBusy,
  available,
  onCancel,
  networkTarget,
  onAdd
}: {
  title?: string
  confirmText?: string
  busy: boolean
  available: boolean
  onCancel: () => void
  networkTarget?: 'create' | { libraryId: number; onCommit: (input: NetworkRootCommit) => Promise<void> }
  onAdd: (selection: CreateRootSelection & { relativePath: string }, displayPath: string, storageLabel?: string) => void | Promise<void>
}): JSX.Element {
  const includeStorage = networkTarget !== undefined
  const [checking, setChecking] = useState(false)
  const [verificationError, setVerificationError] = useState('')
  const busy = parentBusy || checking
  const [mountSelectionId, setMountSelectionId] = useState('')
  const [relativePath, setRelativePath] = useState('')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 200)
    return () => clearTimeout(timer)
  }, [search])
  const navigateTo = (nextPath: string): void => {
    setVerificationError('')
    setRelativePath(nextPath)
    setSearch('')
    setDebouncedSearch('')
  }
  const mountsQuery = useQuery({
    queryKey: ['media-mounts'],
    queryFn: () => api.mediaLibraries.browseMount({}),
    staleTime: 0,
    refetchOnMount: 'always'
  })
  const mounts = mountsQuery.data?.mounts ?? EMPTY_MOUNTS
  useEffect(() => {
    if (mounts.length === 1 && !mountSelectionId) setMountSelectionId(mounts[0].id)
  }, [mounts, mountSelectionId])
  const browseQuery = useQuery({
    queryKey: ['media-mount', mountSelectionId, relativePath, debouncedSearch, includeStorage],
    queryFn: () => api.mediaLibraries.browseMount({
      mountSelectionId, relativePath, search: debouncedSearch, ...(includeStorage ? { includeStorage: true } : {})
    } satisfies BrowseMediaMountInput),
    enabled: Boolean(mountSelectionId),
    staleTime: 0, retry: false,
    refetchOnMount: 'always'
  })
  const current = browseQuery.isError ? null : browseQuery.data?.current
  const storage = includeStorage ? current?.storage : undefined
  const network = storage?.kind === 'network'
  const storageLabel = network ? ['网络存储 · ' + storage.protocol, storage.version].filter(Boolean).join(' ') : '本地存储'
  const issue = browseQuery.isError ? (browseQuery.error instanceof Error ? browseQuery.error.message : '目录无法访问，请检查挂载和权限。') :
    storage?.kind === 'unavailable' ? storage.message :
    current && includeStorage && !storage ? '服务端未返回存储类型，请检查服务端版本。' : null
  const feedback = issue || verificationError
  const canSelect = available && !busy && !mountsQuery.isError && !browseQuery.isFetching && !!current && !issue
  const segments = relativePath ? relativePath.split('/') : []

  const selectCurrent = async (): Promise<void> => {
    if (!current || !canSelect) return
    const selection = { mountSelectionId: current.mountSelectionId, relativePath: current.relativePath }
    if (!networkTarget) return onAdd(selection, current.path)
    if (!storage || storage.kind === 'unavailable') return
    const selected = { ...selection, selectionRevision: storage.revision }
    if (storage.kind === 'local') return onAdd(selected, current.path, storageLabel)

    const request = networkTarget === 'create'
      ? { action: 'create' as const, ...selected }
      : { action: 'add' as const, libraryId: networkTarget.libraryId, ...selected }
    let preview: NetworkRootPreview
    setChecking(true)
    try {
      preview = await api.mediaLibraries.networkPreview(request)
      if (preview.blockers.length) throw new Error(preview.blockers.join('。'))
    } catch (error) {
      setVerificationError((error as Error)?.message || '网络目录核验失败，请检查共享和访问权限。')
      void browseQuery.refetch()
      return
    } finally {
      setChecking(false)
    }
    setVerificationError('')
    if (networkTarget === 'create' && preview.networkConfirmation) {
      return onAdd({ ...selected, networkConfirmation: preview.networkConfirmation }, preview.path, storageLabel)
    }
    if (networkTarget !== 'create' && request.action === 'add' && preview.token) {
      try {
        await networkTarget.onCommit({ request, token: preview.token, expectedRevision: preview.revision })
      } catch (error) {
        void browseQuery.refetch()
        throw error
      }
      return
    }
    throw new Error('服务端未返回核验结果，请重试。')
  }

  return (
    <Modal key={JSON.stringify([mountSelectionId, relativePath])} title={title} size="md" layout="form" confirmText={confirmText} busy={busy}
      bodyClassName={styles.remoteRootBody} confirmDisabled={!canSelect} onCancel={onCancel} onConfirm={selectCurrent}>
      <div className={styles.remoteRootPicker}>
        <div className={styles.remoteRootFeedback} role={feedback ? 'alert' : 'status'}>
          {checking ? <Spinner size="sm" aria-hidden /> : feedback ? <CircleAlert size={16} aria-hidden /> : <Info size={16} aria-hidden />}
          {feedback ? (
            <>
              {feedback.length > 30 || feedback.includes('\n') ? (
                <details><summary>目录核验未通过，查看详情</summary>{feedback}</details>
              ) : <span>{feedback}</span>}
              {issue && <Button size="sm" variant="ghost" disabled={busy || browseQuery.isFetching}
                onClick={() => void browseQuery.refetch()}>重试</Button>}
              {checking && <span>正在重新核验…</span>}
            </>
          ) : checking ? '正在核验网络目录…' : includeStorage
            ? '请选择服务端目录，系统会自动识别存储类型并核验网络来源。'
            : '请选择服务端媒体挂载中的目录。下方显示服务端路径。'}
        </div>
        {mountsQuery.isError ? (
          <div className={styles.remoteRootMessage} role="alert">挂载列表加载失败。<Button size="sm" onClick={() => void mountsQuery.refetch()}>重试</Button></div>
        ) : mountsQuery.isLoading ? (
          <p className={styles.remoteRootMessage}>正在读取媒体挂载…</p>
        ) : mounts.length === 0 ? (
          <p className={styles.remoteRootMessage}>服务端尚未配置媒体挂载。请先在服务端部署配置中添加 mediaMounts。</p>
        ) : (
          <>
            <AppFormField label="媒体挂载">
              <SelectControl className={styles.remoteRootMountSelect} value={mountSelectionId} disabled={busy} onChange={(event) => {
                setMountSelectionId(event.target.value)
                navigateTo('')
              }}>
                <option value="">选择挂载</option>
                {mounts.map((mount) => <option key={mount.id} value={mount.id}>{mount.id} · {mount.path}</option>)}
              </SelectControl>
            </AppFormField>
            <div className={styles.remoteRootBrowser}>
              {mountSelectionId ? (
                <>
                  <nav className={styles.remoteRootBreadcrumbs} aria-label="目录位置">
                    <FolderOpen size={16} aria-hidden />
                    <button type="button" className={styles.remoteRootBreadcrumbButton} aria-current={!segments.length ? 'location' : undefined}
                      onClick={() => navigateTo('')} disabled={busy}>{mountSelectionId}</button>
                    {segments.map((segment, index) => (
                      <span key={`${index}-${segment}`} className={styles.remoteRootBreadcrumbStep}>
                        <ChevronRight size={14} aria-hidden="true" />
                        <button type="button" className={styles.remoteRootBreadcrumbButton} title={segment}
                          aria-current={index === segments.length - 1 ? 'location' : undefined}
                          onClick={() => navigateTo(segments.slice(0, index + 1).join('/'))} disabled={busy}>{segment}</button>
                      </span>
                    ))}
                  </nav>
                  <div className={styles.remoteRootSearch}>
                    <Search size={15} aria-hidden />
                    <TextInput density="workspace" type="search" aria-label="筛选当前目录" placeholder="筛选当前目录的子文件夹"
                      value={search} maxLength={100} disabled={busy} onChange={(event) => setSearch(event.target.value)} />
                  </div>
                  <div className={styles.remoteRootDirectoryList} aria-label="子目录" aria-busy={browseQuery.isFetching}>
                    {browseQuery.isLoading ? <p className={styles.remoteRootMessage}>正在读取目录…</p> :
                      browseQuery.isError && !browseQuery.data ? null :
                      browseQuery.data?.directories.length ? browseQuery.data.directories.map((directory) => (
                        <button key={directory.relativePath} type="button" className={styles.remoteRootDirectory} title={directory.name}
                          onClick={() => navigateTo(directory.relativePath)} disabled={busy}>
                          <Folder size={16} aria-hidden="true" />
                          <span className={styles.remoteRootDirectoryName}>{directory.name}</span>
                          <ChevronRight size={14} aria-hidden="true" />
                        </button>
                      )) : <p className={styles.remoteRootMessage}>{debouncedSearch ? '没有匹配的子文件夹。' : '此目录没有子文件夹。'}</p>}
                  </div>
                  {browseQuery.data?.truncated ? <p className={styles.remoteRootMessage}>仅显示前 500 个子文件夹，可用上方筛选查找其他目录。</p> : null}
                </>
              ) : <p className={styles.remoteRootMessage}>请选择媒体挂载。</p>}
            </div>
            <div className={styles.remoteRootSelection} role="status">
              <span>{browseQuery.isRefetching ? '刷新中…' : '当前目录'}</span>
              <strong className="copyable-text" title={current?.path ?? ''}>{current?.path ??
                (browseQuery.isFetching ? '正在读取…' : browseQuery.isError ? '无法读取' : '请先选择目录')}</strong>
              {storage && !issue && <span className={styles.storageKind}>
                {network ? <Network size={14} aria-hidden /> : <HardDrive size={14} aria-hidden />}{storageLabel}
              </span>}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
