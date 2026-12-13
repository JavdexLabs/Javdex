import { useState } from 'react'
import { Images } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import type { PersonalCoverCommand, PersonalCoverProgress } from '@shared/mediaLibraryTypes'
import { api } from '../api'
import Button from './Button'
import { useToast } from './Toast'
import { MediaPanel } from './MediaPanel'
import styles from './PersonalCoverPanel.module.css'

export default function PersonalCoverPanel({
  libraryId,
  remote,
  disabled
}: {
  libraryId: number
  remote?: boolean
  disabled: boolean
}) {
  const [preview, setPreview] = useState<PersonalCoverProgress>()
  const [pending, setPending] = useState(false)
  const toast = useToast()
  const status = useQuery({
    queryKey: ['personal-covers', libraryId],
    queryFn: () => api.mediaLibraries.personalCovers({ libraryId, action: 'status' }),
    refetchInterval: (query) => (query.state.data?.running ? 700 : 3000),
    retry: false
  })
  const state = status.data
  async function run(action: PersonalCoverCommand['action']) {
    setPending(true)
    try {
      const next = await api.mediaLibraries.personalCovers({
        libraryId,
        action,
        ...(action === 'start' ? { token: preview?.token } : {})
      })
      setPreview(action === 'preview' ? next : undefined)
      if (action !== 'preview') await status.refetch()
    } catch (error) {
      setPreview(undefined)
      toast.show((error as Error).message, 'error')
    } finally {
      setPending(false)
    }
  }
  const result = state?.running || (!preview && state?.total) ? state : undefined
  const processed = result ? result.saved + result.skipped + result.failed : 0
  return (
    <MediaPanel
      label="补齐缺失封面"
      icon={Images}
      hint={
        <>
          优先读取本地图片，缺图时从默认版首盘选帧。支持视频文件、STRM 和视频直链，跳过 VR。封面随资料库共享和备份。
          {remote && '本机读取远程片段并上传封面，自动补图设备不变。取消后，待补影片会在重连时继续。'}
        </>
      }
      actions={
        state?.running ? (
          <Button size="sm" variant="dangerGhost" busy={pending} disabled={pending} onClick={() => void run('cancel')}>
            取消任务
          </Button>
        ) : preview?.total ? (
          <>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => void run('cancel')}>
              返回
            </Button>
            <Button size="sm" variant="primary" busy={pending} disabled={disabled} onClick={() => void run('start')}>
              确认补齐 {preview.total} 部
            </Button>
          </>
        ) : (
          <Button size="sm" busy={pending} disabled={disabled} onClick={() => void run('preview')}>
            预览补齐范围
          </Button>
        )
      }
    >
      <div className={styles.feedback} role="status">
        {status.isError ? (
          <span className={styles.error}>无法读取补图进度，请稍后重试。</span>
        ) : result ? (
          <>
            <strong className={styles.status} data-running={result.running}>
              {result.running ? '处理中' : result.cancelled ? '已取消' : '已完成'}
            </strong>
            <progress className={styles.progress} aria-label="补齐封面进度" value={processed} max={result.total || 1} />
            <span>{processed} / {result.total} 部</span>
            <span>已补 {result.saved}</span>
            <span>跳过 {result.skipped}</span>
            <span className={result.failed ? styles.error : undefined}>失败 {result.failed}</span>
            {result.running && <span>内置播放时暂停</span>}
            {result.message && <span className={styles.message}>{result.message}</span>}
          </>
        ) : preview ? (
          preview.total ? '只补齐缺失的封面，不会覆盖已有图片或修改视频文件。' : '没有符合条件的影片。'
        ) : '预览后确认补齐范围，不会覆盖已有图片或修改视频文件。'}
      </div>
    </MediaPanel>
  )
}
