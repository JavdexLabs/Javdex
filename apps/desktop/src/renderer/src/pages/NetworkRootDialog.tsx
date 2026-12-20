import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, CircleAlert, FolderCheck } from 'lucide-react'
import type { NetworkRootCommit, NetworkRootRequest } from '@shared/networkRoot'
import { api } from '../api'
import Button from '../components/Button'
import ConfirmModal from '../components/ConfirmModal'
import SelectControl from '../components/SelectControl'
import { AppFormField } from '../components/FormPrimitives'
import { UI_ICON_SM } from '../components/iconDefaults'
import styles from './MediaLibrarySettingsPage.module.css'

const actions = {
  add: ['添加网络目录', '确认添加', '将当前网络共享与此目录绑定。今后重新挂载时自动核验来源和目录标识。'],
  register: ['登记原目录', '登记标识', '在原挂载仍可信时登记标识。完成后停止原服务，保留资料盘和程序卷，切换到网络共享后再确认绑定。'],
  bind: ['确认网络来源', '绑定网络目录', '请核对共享和影片样本。确认后保留原目录、影片记录和设备配对，系统将自动复扫。'],
  restoreLocal: ['恢复原本地目录', '恢复本地校验', '请先恢复登记时的原挂载。保留目录标识和当前资料库，重新按原设备和目录编号校验。'],
  confirmEmpty: ['核对空目录', '允许清理', '此目录此前有文件。仅在确认影片确已移除时继续。下次完整扫描会按当前清理设置处理缺失记录。']
} as const

export default function NetworkRootDialog({ initial, canRestore, busy, disabled, onCancel, onCommit }: {
  initial: NetworkRootRequest
  canRestore: boolean
  busy: boolean
  disabled: boolean
  onCancel: () => void
  onCommit: (input: NetworkRootCommit) => Promise<boolean>
}): JSX.Element {
  const [request, setRequest] = useState(initial)
  const [title, confirm, hint] = actions[request.action]
  const preview = useQuery({
    queryKey: ['network-root-preview', request],
    queryFn: () => api.mediaLibraries.networkPreview(request),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnMount: 'always'
  })
  const data = preview.isError ? undefined : preview.data
  const error = preview.error instanceof Error ? preview.error.message : preview.isError ? '无法核对来源，请检查共享和权限。' : null
  const available = !disabled && !preview.isFetching && !!data?.token && !data.blockers.length
  return (
    <ConfirmModal title={title} size="md" layout={initial.action === 'add' ? 'picker' : 'form'}
      confirmDisabled={!available} busy={busy} danger={request.action === 'confirmEmpty'}
      onCancel={onCancel} confirmText={confirm}
      actionHint={<Button size="sm" variant="ghost" disabled={busy || preview.isFetching}
        onClick={() => void preview.refetch()}>重新核验</Button>}
      onConfirm={async () => {
        if (!available || !data?.token) return
        if (!await onCommit({ request, token: data.token, expectedRevision: data.revision })) void preview.refetch()
      }}>
      <div className={styles.confirmBody}>
        {canRestore && initial.action === 'bind' && (
          <AppFormField label="存储模式">
            <SelectControl value={request.action} disabled={busy}
              onChange={e => setRequest({ ...initial, action: e.target.value === 'bind' ? 'bind' : 'restoreLocal' })}>
              <option value="bind">网络存储</option>
              <option value="restoreLocal">恢复原本地存储</option>
            </SelectControl>
          </AppFormField>
        )}
        <p className={styles.confirmText}>{hint}</p>
        {preview.isFetching && <p role="status" className={styles.confirmText}>正在核验挂载与目录标识…</p>}
        {error && <p className={styles.networkWarning} role="alert">{error}</p>}
        {data && <>
          <dl className={styles.networkFacts}>
            <div><dt>来源目录</dt><dd className="copyable-text">{data.path}</dd></div>
            {data.previousSource && data.previousSource !== data.source &&
              <div><dt>原绑定</dt><dd>{data.previousSource}</dd></div>}
            {data.storage ? <>
              <div className={styles.networkPair}><dt>挂载协议</dt>
                <dd>{[data.storage.protocol, data.storage.version].filter(Boolean).join(' ')}</dd></div>
              <div className={styles.networkPair}><dt>服务器</dt><dd className="copyable-text">{data.storage.server}</dd></div>
              <div><dt>{data.storage.protocol === 'SMB' ? '共享名' : '导出路径'}</dt>
                <dd className="copyable-text">{data.storage.share}</dd></div>
              <div><dt>共享内目录</dt><dd className="copyable-text">{data.storage.relativePath}</dd></div>
            </> : <div><dt>实际来源</dt><dd className="copyable-text">{data.source ?? '本地挂载'}</dd></div>}
            <div className={styles.networkPair}><dt>访问权限</dt><dd>{data.writable ? '可读写' : '只读'}</dd></div>
            <div className={styles.networkPair}><dt>目录标识</dt><dd>{{ missing: '未创建', empty: '旧版空标记', verified: '已读取', invalid: '无效' }[data.marker]}
              {data.token && ['missing', 'empty'].includes(data.marker) && ' · 确认后写入'}</dd></div>
            {request.action !== 'add' && <div><dt>原有记录</dt>
              <dd>{data.resourceCount} 个资源 · {data.pendingScanResourceCount} 项待确认 · {data.unrecognizedFileCount} 个未识别文件</dd>
            </div>}
          </dl>
          {data.samples.length > 0 && <div className={styles.networkSamples}>
            <strong>文件样本 · {data.samples.filter(item => item.matched).length}/{data.samples.length} 匹配</strong>
            {data.samples.map(({ name, matched }, i) => <span key={i} className={matched ? undefined : styles.networkWarning}>
              {matched ? <Check {...UI_ICON_SM} aria-label="匹配" /> : <CircleAlert {...UI_ICON_SM} aria-label="不匹配" />}{name}
            </span>)}
          </div>}
          {data.blockers.length ? <div role="alert" className={styles.networkWarning}>{data.blockers.join('。')}</div> :
            <div className={styles.migrationNotice}><FolderCheck {...UI_ICON_SM} aria-hidden />{' '}
              {request.action === 'add' ? '取消不会写入目录。' : '确认前将自动创建并校验本地资料库备份。'}</div>}
        </>}
      </div>
    </ConfirmModal>
  )
}
