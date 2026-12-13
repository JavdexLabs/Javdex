import type { SettingsSnapshot } from '@shared/settingsTypes'
import { FolderOpen, HardDrive, RotateCcw, ShieldCheck, ShieldOff } from 'lucide-react'
import { UI_ICON_SM } from '../iconDefaults'
import { SettingsCard, SettingsDisclosure, SettingsStatusPill } from './SettingsPrimitives'
import Button from '../Button'
import styles from './StorageSettingsPanel.module.css'
import NfoExportPanel from './NfoExportPanel'
import { useDesktopSession } from '../../desktop/DesktopSessionContext'

export default function StorageSettingsPanel({
  settings,
  tab,
  storageBusy,
  onPickMediaAssetsPath,
  onResetMediaAssetsPath,
  onToggleAssetEncryption,
  onExportBlockingChange
}: {
  settings: SettingsSnapshot
  tab: 'assets' | 'export'
  storageBusy: boolean
  onPickMediaAssetsPath: () => void
  onResetMediaAssetsPath: () => void
  onToggleAssetEncryption: (checked: boolean) => void
  onExportBlockingChange: (blocking: boolean) => void
}): JSX.Element {
  const { session } = useDesktopSession()
  const resolvedPath = settings.mediaAssetsResolvedPath ?? settings.mediaAssetsPath
  const usingDefault = !settings.mediaAssetsPath.trim()
  const encryptionEnabled = settings.assetEncryption
  const assetKinds = ['封面', '头像', '样张', '演员写真', '清单封面']

  if (tab === 'assets' && session.mode === 'remote') {
    const serverPath = session.remoteImagesDir ?? '暂无法读取服务端目录'
    return (
      <SettingsCard
        className={styles.root}
        headerClassName={styles.cardHeader}
        title="服务端图片资源"
        hint="封面、头像、样张、演员写真与清单封面保存在当前连接的服务端。"
        actions={<SettingsStatusPill status="info">服务端管理</SettingsStatusPill>}
      >
        <section className={styles.panel} aria-label="服务端图片资源目录">
          <div className={styles.panelHead}>
            <span className={styles.panelIcon} aria-hidden="true">
              <HardDrive {...UI_ICON_SM} />
            </span>
            <div className={styles.panelCopy}>
              <h4>媒体资源目录</h4>
              <p>目录由服务端部署配置管理；这里显示的是服务端路径。</p>
            </div>
          </div>
          <div className={styles.pathBox}>
            <span className={styles.pathLabel}>服务端当前路径</span>
            <div className={styles.pathRow}>
              <FolderOpen {...UI_ICON_SM} aria-hidden />
              <span className={styles.pathText} title={serverPath}>{serverPath}</span>
            </div>
          </div>
          <p className={styles.remoteHint}>
            如需更改目录，请先迁移现有图片，再修改服务端 imagesDir 或 JAVDEX_IMAGES_DIR 并重启服务。
          </p>
        </section>
      </SettingsCard>
    )
  }

  return (
    <>
      {tab === 'assets' ? (
        <SettingsCard
          className={styles.root}
          headerClassName={styles.cardHeader}
          title="资源存储"
          hint="管理封面、头像、样张与清单封面的保存位置和磁盘加密方式。"
          actions={
            <div className={styles.statusRow} aria-live="polite">
              <SettingsStatusPill
                status={storageBusy ? 'running' : usingDefault ? 'muted' : 'info'}
              >
                {storageBusy ? '处理中' : usingDefault ? '默认目录' : '自定义目录'}
              </SettingsStatusPill>
              <SettingsStatusPill status={encryptionEnabled ? 'success' : 'muted'}>
                {encryptionEnabled ? '加密存储' : '明文存储'}
              </SettingsStatusPill>
            </div>
          }
        >
          <div className={styles.grid} aria-busy={storageBusy}>
            <section className={styles.panel} aria-label="媒体资源目录">
              <div className={styles.panelHead}>
                <span className={styles.panelIcon} aria-hidden="true">
                  <HardDrive {...UI_ICON_SM} />
                </span>
                <div className={styles.panelCopy}>
                  <h4>媒体资源目录</h4>
                  <p>修改目录会自动迁移现有图片资源。</p>
                </div>
              </div>

              <div className={styles.pathBox}>
                <span className={styles.pathLabel}>{usingDefault ? '默认路径' : '当前路径'}</span>
                <div className={styles.pathRow}>
                  <FolderOpen {...UI_ICON_SM} aria-hidden />
                  <span className={styles.pathText} title={resolvedPath}>
                    {resolvedPath}
                  </span>
                </div>
              </div>

              <div className={styles.actionRow}>
                <Button
                  className={styles.actionButton}
                  type="button"
                  size="sm"
                  disabled={storageBusy}
                  onClick={onPickMediaAssetsPath}
                >
                  <FolderOpen {...UI_ICON_SM} aria-hidden />
                  更改目录
                </Button>
                {!usingDefault ? (
                  <Button
                    className={styles.actionButton}
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={storageBusy}
                    onClick={onResetMediaAssetsPath}
                  >
                    <RotateCcw {...UI_ICON_SM} aria-hidden />
                    恢复默认
                  </Button>
                ) : null}
              </div>
              <div className={styles.footnote}>
                <span className={styles.footnoteLabel}>覆盖资源</span>
                <div className={styles.kindList} aria-label="存储覆盖的资源类型">
                  {assetKinds.map((item) => (
                    <span key={item} className={styles.kindChip}>
                      {item}
                    </span>
                  ))}
                </div>
              </div>
            </section>

            <section className={`${styles.panel} ${styles.cryptoPanel}`} aria-label="图片加密存储">
              <div className={styles.panelHead}>
                <span className={styles.panelIcon} aria-hidden="true">
                  {encryptionEnabled ? (
                    <ShieldCheck {...UI_ICON_SM} />
                  ) : (
                    <ShieldOff {...UI_ICON_SM} />
                  )}
                </span>
                <div className={styles.panelCopy}>
                  <h4>图片加密</h4>
                  <p>
                    {encryptionEnabled
                      ? '图片内容已加密，磁盘文件不能直接查看。'
                      : '资源以可直接查看的图片文件保存。'}
                  </p>
                </div>
              </div>

              <Button
                size="sm"
                disabled={storageBusy}
                onClick={() => onToggleAssetEncryption(!encryptionEnabled)}
              >
                {encryptionEnabled ? '关闭图片加密…' : '启用图片加密…'}
              </Button>

              <div className={styles.cryptoSummary}>
                <div className={styles.cryptoState}>
                  <span>保护状态</span>
                  <strong>{encryptionEnabled ? '已加密' : '未加密'}</strong>
                </div>
                <p>更改加密方式会处理全库图片；处理中应用暂时锁定。</p>
              </div>
              <SettingsDisclosure title="磁盘文件格式与保护范围">
                <p>加密图片使用 .enc 后缀与哈希文件名，应用内仍可正常查看；关闭加密后恢复为普通图片。此设置不加密原始视频或备份文件。</p>
              </SettingsDisclosure>
            </section>
          </div>
        </SettingsCard>
      ) : null}
      {tab === 'export' ? (
        <NfoExportPanel disabled={storageBusy} onBlockingChange={onExportBlockingChange} />
      ) : null}
    </>
  )
}
