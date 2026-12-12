import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PersonalCoverCommand, PersonalCoverProgress } from '@shared/mediaLibraryTypes'
import { api } from '../api'
import Button from './Button'
import { useToast } from './Toast'
import { MediaPanel, MediaRow, MediaName, MediaNote } from './MediaPanel'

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
  return (
    <MediaPanel label="补齐缺失封面">
      <MediaRow>
        <MediaName as="strong">补齐缺失封面</MediaName>
        {state?.running ? (
          <Button size="sm" disabled={pending} onClick={() => void run('cancel')}>
            取消任务
          </Button>
        ) : preview?.total ? (
          <>
            <Button size="sm" disabled={pending} onClick={() => void run('cancel')}>
              返回
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={pending || disabled}
              onClick={() => void run('start')}
            >
              确认补齐 {preview.total} 部
            </Button>
          </>
        ) : (
          <Button size="sm" disabled={pending || disabled} onClick={() => void run('preview')}>
            预览补齐范围
          </Button>
        )}
      </MediaRow>
      <MediaNote>
        仅检查没有封面的影片。按本地资料设置优先读取现有图片，再从默认版本的首盘自动选帧。跳过链接、STRM 和
        VR。封面会随资料库共享和备份。
        {remote &&
          '手动任务由本机读取远程影片片段并上传封面，不改变自动补图的执行设备。取消后，待补影片会在重新连接时继续。'}
      </MediaNote>
      <div role="status">
        {state?.running || (!preview && state?.total) ? (
          <>
            {state.running ? '后台处理中，内置播放时暂停' : state.cancelled ? '已取消' : '已完成'} · 共{' '}
            {state.total} 部，已补 {state.saved}，跳过 {state.skipped}，失败 {state.failed}
            {state.message && <MediaNote> · {state.message}</MediaNote>}
          </>
        ) : preview ? (
          preview.total ? (
            '不会覆盖已有封面，也不会修改视频文件。'
          ) : (
            '没有符合条件的影片。'
          )
        ) : status.isError ? (
          '无法读取补图进度。'
        ) : null}
      </div>
    </MediaPanel>
  )
}
