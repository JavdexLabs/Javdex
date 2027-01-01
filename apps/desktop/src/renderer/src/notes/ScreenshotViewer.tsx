import { useReferencePlayback } from './TimeReference'
import { useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { Copy, Download, LocateFixed, Star } from 'lucide-react'
import { formatNoteTime } from '@shared/videoNoteTime'
import { api, assetUrl } from '../api'
import { useTheme } from '../components/ThemeProvider'
import { useToast } from '../components/Toast'
import { formatFileSize } from '../components/videoResourcePresentation'
import Modal from '../components/Modal'
import IconButton from '../components/IconButton'
import ImagePreviewLightbox from '../components/ImagePreviewLightbox'
import type { Attachment } from './screenshotDrafts'
import styles from './NoteAttachments.module.css'

export default function ScreenshotViewer({ shots, catalogId, initial, close, display }: {
  catalogId: string; shots: Attachment[]; initial: number; close(): void; display?(index: number): void
}) {
  const [index, select] = useState(initial)
  const [saving, save] = useState(false)
  const { review, confirm } = useReferencePlayback(catalogId, close)
  const toast = useToast()
  const { privacyMode } = useTheme()
  const hidden = privacyMode.privacyModeEnabled
  const drafts = useQueries({ queries: shots.map(shot => ({
    queryKey: ['draft-image', catalogId, shot.id], queryFn: () => api.notes.draftImage(catalogId, shot.id),
    enabled: !!shot.draftId && !hidden, staleTime: Infinity, retry: false, gcTime: 0
  })) })
  const shot = shots[index]
  if (hidden || !shot) return null
  const { origin } = shot
  const items = shots.map((item, i) => ({
    id: i + 1,
    src: drafts[i].data ?? assetUrl(item.imagePath) ?? '',
    thumbnailSrc: assetUrl(item.imagePath, 320) ?? undefined
  }))
  async function locate() {
    const { videoId, resourceId, key, timeMs: startMs } = origin
    await review({ videoId, resourceId, key, startMs })
  }
  async function share(action: 'copy' | 'save') {
    try {
      if (await api.notes.shareShot(catalogId, shot.id, action, shot.fromNoteId)) {
        toast.show(action === 'copy' ? '图片已复制' : '原图已保存', 'success')
      }
      save(false)
    } catch (error) { toast.show((error as Error).message, 'error') }
  }
  return <>
    <ImagePreviewLightbox index={index} items={items} onIndexChange={select} onClose={close}
      labels={{ dialog: '查看笔记截图', filmstrip: '截图列表', thumb: i => '第 ' + (i + 1) + ' 张截图' }}
      caption={<div className={styles.caption}>
        {[origin.videoTitle, origin.versionLabel, origin.partNumber && 'CD' + origin.partNumber,
          formatNoteTime(origin.timeMs), shot.caption].filter(Boolean).join(' · ')}
      </div>}
      toolbarActions={<div className={styles.viewerTools}>
        <IconButton label="定位到原画面" icon={<LocateFixed size={16} />} onClick={locate} />
        <IconButton label="复制图片" icon={<Copy size={16} />} onClick={() => share('copy')} />
        <IconButton label="保存图片" icon={<Download size={16} />} onClick={() => save(true)} />
        {display && <IconButton label="设为笔记展示图" icon={<Star size={16} fill={shot.display ? 'currentColor' : 'none'} />}
          tone={shot.display ? 'accent' : 'default'} disabled={shot.display} onClick={() => display(index)} />}
      </div>} />
    {confirm}
    {saving && <Modal title="保存原图" confirmText="保存到本机" onCancel={() => save(false)} onConfirm={() => share('save')}>
      将保存 1 张未加密的 JPEG 原图，大小为 {formatFileSize(shot.bytes)}。
    </Modal>}
  </>
}
