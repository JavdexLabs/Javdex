import { useCallback, useEffect, useRef, useState } from 'react'
import { Captions, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { PlaybackTarget } from '@shared/desktop/playback'
import type { SubtitleFilesSnapshot, SubtitleFileView } from '@shared/desktop/subtitleTasks'
import { api } from '../api'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import EmptyState from '../components/EmptyState'
import Modal from '../components/Modal'
import styles from './SubtitleFilesPanel.module.css'

const resultLabel = { saved: '成功', conflict: '冲突', failed: '失败', uncertain: '待核对' }

export default function SubtitleFilesPanel({ target, revision, onRemoved }: {
  target: PlaybackTarget
  revision?: number
  onRemoved?(name: string): void
}): JSX.Element {
  const [snapshot, setSnapshot] = useState<SubtitleFilesSnapshot | null>(null)
  const [loading, setLoading] = useState(true), [adding, setAdding] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<SubtitleFileView | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const refreshButton = useRef<HTMLButtonElement>(null)
  const focusRefresh = useRef(false)
  const [error, setError] = useState<string | null>(null), [message, setMessage] = useState<string | null>(null)
  const mounted = useRef(true), sequence = useRef(0), locked = useRef(false)
  const load = useCallback(async (): Promise<void> => {
    if (locked.current) return
    const request = ++sequence.current
    setLoading(true); setError(null)
    try {
      const value = await api.playback.subtitleFiles(target)
      if (mounted.current && request === sequence.current) setSnapshot(value)
    } catch (cause) {
      if (mounted.current && request === sequence.current) setError(cause instanceof Error ? cause.message : '无法读取字幕文件')
    } finally { if (mounted.current && request === sequence.current) setLoading(false) }
  }, [target])
  useEffect(() => {
    mounted.current = true
    void load()
    return () => { mounted.current = false }
  }, [load, revision])
  useEffect(() => {
    if (confirmDelete || !focusRefresh.current) return
    focusRefresh.current = false
    refreshButton.current?.focus()
  }, [confirmDelete])
  const remove = async (): Promise<void> => {
    const revision = confirmDelete?.deleteRevision
    if (locked.current || !revision) return
    locked.current = true; sequence.current++; setDeleting(true); setDeleteError(null); setError(null); setMessage(null)
    try {
      const value = await api.playback.deleteSubtitleFile(target, revision)
      if (confirmDelete.source === 'directory') onRemoved?.(confirmDelete.name)
      if (mounted.current) {
        setSnapshot(value); setMessage('字幕文件已删除。')
        focusRefresh.current = true
        setConfirmDelete(null)
      }
    } catch (cause) {
      if (mounted.current) setDeleteError(cause instanceof Error ? cause.message : '删除字幕文件失败')
    } finally {
      locked.current = false
      if (mounted.current) { setDeleting(false); setLoading(false) }
    }
  }
  const associate = async (): Promise<void> => {
    if (locked.current) return
    locked.current = true; sequence.current++; setAdding(true); setError(null); setMessage(null)
    try {
      const value = await api.playback.associateSubtitleFiles(target)
      if (mounted.current && value) {
        setSnapshot(value)
        if (!value.associations) setMessage('字幕已关联，下次播放会自动加载。')
      }
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : '关联字幕失败')
        if (snapshot?.serverSide) {
          const updated = await api.playback.subtitleFiles(target).catch(() => null)
          if (updated && mounted.current) setSnapshot(updated)
        }
      }
    } finally { locked.current = false; if (mounted.current) { setAdding(false); setLoading(false) } }
  }
  return <section className={styles.root} aria-label="影片字幕文件">
    <div className={styles.toolbar}>
      <span className={styles.count}>{loading ? '正在读取…' : snapshot ? `${snapshot.files.length} 个字幕文件` : '字幕文件'}</span>
      <div className={styles.actions}>
        <IconButton ref={refreshButton} icon={<RefreshCw size={15} />} label="刷新字幕文件" size="sm" disabled={loading || adding || deleting} onClick={() => { setMessage(null); void load() }} />
        <Button size="sm" busy={adding} disabled={!snapshot || snapshot.readOnly || loading || deleting} onClick={() => void associate()}><Plus size={14} />关联字幕文件</Button>
      </div>
    </div>
    {snapshot && <p className={styles.note}>{snapshot.readOnly ? '更新服务端业务包后可关联和删除字幕。' : snapshot.serverSide
      ? '关联时将 SRT / ASS 的副本保存到服务器上的片源同目录。'
      : '包含同目录自动发现和已关联的 SRT / ASS 字幕。关联保留原文件位置，不复制或移动文件。'}</p>}
    {(error || snapshot?.error) && <p className={styles.error} role="alert">{error || snapshot?.error}</p>}
    {message && <p className={styles.message} role="status">{message}</p>}
    {snapshot?.associations?.length ? <div className={styles.results} role="status">
      <strong>已关联 {snapshot.associations.filter(item => item.status === 'saved').length} / {snapshot.associations.length} 个文件</strong>
      <ul aria-label="关联结果">
        {snapshot.associations.map((item, index) => <li key={index} data-status={item.status}>
          <span>{resultLabel[item.status]}</span>
          <div><bdi>{item.name}</bdi>{item.message !== '已关联' && <p>{item.message}</p>}</div>
        </li>)}
      </ul>
    </div> : null}
    {loading && !snapshot ? <EmptyState variant="compact" loading title="正在读取字幕文件…" /> :
      snapshot?.files.length ? <div className={styles.list}>
        {snapshot.files.map(file => <article className={styles.file} key={file.path} aria-label={file.name}>
          <Captions size={18} className={styles.icon} />
          <div className={styles.content}>
            <div className={styles.fileHead}><strong>{file.name}</strong><span className={styles.source}>{file.source === 'directory' ? '同目录' : '已关联'}</span></div>
            {!snapshot.serverSide && <p className={styles.path}>{file.path}</p>}
            {file.error && <p className={styles.error}>{file.error}</p>}
          </div>
          <div className={styles.fileActions}>
            <span className={styles.availability} data-unavailable={!file.available}>{file.available ? '可用' : '不可用'}</span>
            {file.deleteRevision && <IconButton icon={<Trash2 size={15} />} label={`删除字幕 ${file.name}`} size="sm" tone="danger"
              disabled={loading || adding || deleting} onClick={() => { setDeleteError(null); setConfirmDelete(file) }} />}
          </div>
        </article>)}
      </div> : !error && !snapshot?.error ? <EmptyState variant="compact" icon={<Captions size={24} />} title="暂无字幕文件" description={snapshot?.readOnly ? undefined : '可以关联已有字幕，或切换到「AI 生成」创建字幕。'} /> : null}
    {confirmDelete && <Modal title="删除字幕文件" layout="short-form" danger confirmText="删除文件" onConfirm={remove}
      onCancel={() => setConfirmDelete(null)} busy={deleting}>
      <p>{snapshot?.serverSide ? '将从服务器的片源同目录永久删除以下字幕文件。' : '将从磁盘永久删除以下文件，并移除它的字幕关联。'}</p>
      <p className={styles.path}>{confirmDelete.path}</p>
      {deleteError && <p className={styles.error} role="alert">{deleteError}</p>}
    </Modal>}
  </section>
}
