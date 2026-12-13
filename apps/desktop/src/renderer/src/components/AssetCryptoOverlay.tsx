import { useEffect, useState } from 'react'
import type { AssetCryptoProgress } from '@shared/libraryTypes'
import { api } from '../api'
import Modal from './Modal'
import DialogProgress, { ProgressFile } from './DialogProgress'

/** Full-screen blocker while the main process migrates all cover/avatar files. */
export default function AssetCryptoOverlay(): JSX.Element | null {
  const [progress, setProgress] = useState<AssetCryptoProgress | null>(null)

  useEffect(() => {
    return api.assetCrypto.onProgress((p) => {
      if (p.status === 'done') {
        setProgress(null)
        return
      }
      setProgress(p)
    })
  }, [])

  if (!progress || progress.status !== 'running') return null

  const title =
    progress.phase === 'encrypt'
      ? '正在加密图片'
      : progress.phase === 'decrypt'
        ? '正在解密图片'
        : '正在迁移媒体资源'

  return (
    <Modal
      role="alertdialog"
      title={title}
      hint={progress.phase === 'relocate'
        ? '媒体资源文件迁移中，请勿关闭应用或进行其他操作。'
        : '全库封面与头像迁移中，请勿关闭应用或进行其他操作。'}
      size="sm"
      hideActions
      dismissible={false}
      onCancel={() => {}}
    >
      <DialogProgress label={`${title}进度`} current={progress.current} total={progress.total}>
        <span>进度 {progress.current}/{progress.total}</span>
        {progress.currentFile && <ProgressFile name={progress.currentFile} />}
      </DialogProgress>
    </Modal>
  )
}
