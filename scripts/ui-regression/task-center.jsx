import React from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '../../apps/desktop/src/renderer/src/styles/global.css'
import { applyTheme } from '../../apps/desktop/src/renderer/src/theme'
import layout from '../../apps/desktop/src/renderer/src/components/Layout.module.css'
import { NavIcon } from '../../apps/desktop/src/renderer/src/components/NavIcons'
import { SidebarNavLink, SidebarNavRow, SidebarNavIcon, SidebarNavLabel } from '../../apps/desktop/src/renderer/src/components/SidebarNav'
import { ASSUMED_LOCAL_SESSION } from '../../packages/contracts/src/desktop/session'
import { createRemoteDesktopCapabilities } from '../../apps/desktop/src/main/application/desktopCapabilities'
import { DesktopSessionContext } from '../../apps/desktop/src/renderer/src/desktop/DesktopSessionContext'

window.React = React
window.taskCommands = []
window.failTasks = false
let scanActive = true
let onBatch = () => {}
const params = new URLSearchParams(location.search)
const scanScene = params.get('scene') === 'scan'
const libraries = [{ id: 1, name: '默认媒体库', icon: 'film', color: 'blue', activeRootCount: 1, pendingScanGroupCount: 2 }]
if (scanScene) libraries.push(
  { id: 2, name: '未归档', icon: 'cloud', color: 'slate', activeRootCount: 1, pendingScanGroupCount: 0 },
  { id: 3, name: '用来验证任务中心在窄窗口下能否展示较长名称的媒体库', icon: 'folder', color: 'green', activeRootCount: 2, pendingScanGroupCount: 0 },
  { id: 4, name: '收藏', icon: 'star', color: 'amber', activeRootCount: 0, pendingScanGroupCount: 0 }
)
const scanSummary = { status: 'success', trigger: 'manual', finishedAt: '2026-12-12T09:10:09+08:00',
  scannedFiles: 398, resourcesAdded: 12, resourcesUpdated: 5, failedFiles: 0 }
const scanResults = scanScene ? {
  1: { ...scanSummary, status: 'cancelled', scannedFiles: 128 },
  2: scanSummary,
  3: { ...scanSummary, status: 'completed_with_errors', scannedFiles: 123456789, failedFiles: 3,
    errorSummary: '无法读取文件，请检查目录权限。' + '/媒体资料'.repeat(50) }
} : {}
let batch = { jobId: 'video-batch', status: 'running', total: 200, current: 80, success: 78, pending: 2, failed: 0, currentCode: 'DEMO-081', logs: [{ time: '10:30', code: 'DEMO-080', level: 'success', message: '已写入资料' }] }
let tasks = [
  { id: 'running', title: 'DEMO-001 · 山间旅程', status: 'running', duration: 100, recognizedSeconds: 65, translatedSeconds: 42 },
  { id: 'queued', title: 'DEMO-002 · 海岸漫步', status: 'queued', duration: 100, recognizedSeconds: 0, translatedSeconds: 0 },
  { id: 'save', title: 'DEMO-003 · 森林清晨', status: 'awaiting-save', duration: 100, recognizedSeconds: 100, translatedSeconds: 100, error: '同名文件已存在' }
].map(task => ({ ...task, target: { libraryId: 1, videoId: 2, resourceId: 3 }, audioIndex: 0, output: 'bilingual', outputName: null }))
const subtitleScene = params.get('scene') === 'subtitles'
if (subtitleScene) tasks = [
  { id: 'running', title: 'DEMO-001 · 山间旅程', status: 'running', duration: 7200, recognizedSeconds: 3600, translatedSeconds: 3024 },
  { id: 'failed', title: '影片播放', status: 'failed', duration: 11594, recognizedSeconds: 10124, translatedSeconds: 10124, outputName: 'DEMO-059.zh-ja.ai.ass', error: '所选影片资源不存在或不属于当前媒体库，请刷新资料后重试。原有生成进度已保留，可在恢复资源后继续处理。' },
  { id: 'paused', title: '影片播放', status: 'paused', duration: 6646, recognizedSeconds: 1200, translatedSeconds: 1200, outputName: 'DEMO-004.zh-ja.ai.ass' },
  { id: 'completed', title: '影片播放', status: 'completed', duration: 10563, recognizedSeconds: 10563, translatedSeconds: 10563, outputName: 'DEMO-071.zh-ja.ai.ass' },
  { id: 'queued', title: 'DEMO-002 · 海岸漫步', status: 'queued', duration: 5400, recognizedSeconds: 0, translatedSeconds: 0 },
  { id: 'save', title: 'DEMO-003 · 森林清晨', status: 'awaiting-save', duration: 6030, recognizedSeconds: 6030, translatedSeconds: 6030, error: '同名字幕已存在，请另存或在保存对话框中确认替换。' },
  ...Array.from({ length: 9 }, (_, index) => ({ id: `paused-${index}`, title: `DEMO-${100 + index}`, status: 'paused', duration: 7200, recognizedSeconds: 1200, translatedSeconds: 1200 }))
].map(task => ({ ...task, target: { libraryId: 1, videoId: 2, resourceId: 3 }, audioIndex: 1, output: 'bilingual' }))
window.taskCommandDetails = []
window.failCommand = null
window.emptyTasks = () => { tasks = []; scanActive = false; batch = { ...batch, status: 'idle' }; onBatch(batch) }
window.setBatchWithoutEvent = status => { batch = { ...batch, status } }
let onRematchBatch = () => {}
window.publishRematchProgress = () => { batch = { ...batch, jobId: crypto.randomUUID(), status: 'running' }; onRematchBatch(batch) }
window.finishBatchCommand = discardError => {
  batch = { ...batch, status: batch.requestedAction === 'pause' || discardError ? 'paused' : 'cancelled', requestedAction: undefined, discardError }
  onBatch(batch)
}
window.api = {
  metadataTranslation: { list: async () => ({ total: 0, running: 0, attention: 0 }) },
  mediaLibraries: { list: async () => libraries },
  scrape: { countPending: async () => 2, onVideoBatchProgress: fn => { onBatch = fn; return () => { onBatch = () => {} } },
    onRematchBatchProgress: fn => { onRematchBatch = fn; return () => { onRematchBatch = () => {} } },
    pagePending: async () => ({ items: [], total: 2, offset: 0 }) },
  actressScrape: { conflictSummary: async () => ({ groupCount: 1 }), onBatchProgress: () => () => {}, pageConflicts: async () => ({ items: [], total: 1, offset: 0 }) },
  batchScrape: { getState: async () => {
    if (window.failBatchStatus) throw new Error('模拟刮削任务读取失败')
    return { kind: 'video', progress: batch, recoverable: true }
  },
    ...Object.fromEntries(['pause', 'resume', 'discard'].map(action => [action, async jobId => {
      window.taskCommands.push(action)
      if (jobId !== batch.jobId || batch.status === 'idle') return false
      if (action === 'resume' && window.failBatchResume) throw new Error('当前批量任务属于其他资料库')
      if (action === 'resume') batch = { ...batch, status: 'running', discardError: undefined }
      else if (action === 'discard' && batch.status === 'paused') batch = { ...batch, status: 'cancelled', discardError: undefined }
      else batch = { ...batch, requestedAction: action }
      onBatch(batch)
      return true
    }])) },
  scan: { getActive: async () => scanActive ? [{ libraryId: 1, runId: 'scan', progress: {
    scanned: 128, imported: 20, currentFile: '/视频目录'.repeat(20) + '/DEMO-004.mp4'
  } }] : [],
    cancel: async runId => { window.taskCommands.push('scan-cancel'); if (runId !== 'scan') return false; scanActive = false; return true },
    getAuditHeader: async id => {
      if (window.failScanHeader === id) throw new Error('模拟读取扫描结果失败')
      return { summary: scanResults[id] ?? null, snapshot: null, unrecognizedCount: 0 }
    },
    pagePendingQueue: async () => ({ items: [], total: 2, offset: 0 }), countPendingQueue: async () => 2 },
  playback: { subtitleTasks: async () => { if (window.failTasks) throw new Error('模拟字幕任务读取失败'); return { tasks, error: null } },
    subtitleTaskCommand: async command => {
      window.taskCommands.push(command.action)
      window.taskCommandDetails.push(command)
      if (window.failCommand === command.action) throw new Error('当前影片资源暂不可用，请检查文件路径后继续。')
      if (command.action === 'bulk') {
        const ids = new Set(command.ids)
        tasks = ['remove-active', 'clear-completed'].includes(command.operation) ? tasks.filter(task => !ids.has(task.id))
          : tasks.map(task => ids.has(task.id) ? { ...task, status: { pause: 'paused', resume: 'queued' }[command.operation] } : task)
      }
      if (command.action === 'retry-save') tasks = tasks.map(task => task.id === command.id ? { ...task, status: 'completed', outputName: 'DEMO-003.zh-ja.ai.ass', error: null } : task)
      if (['pause', 'resume'].includes(command.action)) tasks = tasks.map(task => task.id === command.id ? { ...task, status: { pause: 'paused', resume: 'running' }[command.action] } : task)
      if (command.action === 'remove') tasks = tasks.filter(task => task.id !== command.id)
      if (command.action === 'remove' && window.failCommand === 'remove-after-commit') throw new Error('记录已移除，但中间文件未能清理')
      return { tasks, error: null }
    } }
}
applyTheme(params.get('theme') || 'slate')
const { default: TaskCenterPage } = await import('../../apps/desktop/src/renderer/src/tasks/TaskCenterPage')
const { default: PendingCenterShell } = await import('../../apps/desktop/src/renderer/src/components/PendingCenterShell')
const { BatchScrapeProvider } = await import('../../apps/desktop/src/renderer/src/contexts/BatchScrapeContext')
const { useTaskCenterData } = await import('../../apps/desktop/src/renderer/src/tasks/useTaskCenterData')
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
function Sidebar() {
  const data = useTaskCenterData()
  const rows = [['home', '首页'], ['film', '默认媒体库'], ['folder', '下载'], ['cloud', '未归档'], ['playlist', '清单'], ['actress', '演员'], ['director', '导演'], ['maker', '制作商'], ['publisher', '发行商'], ['series', '系列']]
  return <aside className={layout.sidebar}>
    <div style={{ fontSize: 28, fontWeight: 700, padding: '16px 12px 28px' }}>JAV<span style={{ color: 'var(--text-accent)' }}>DEX</span></div>
    <nav className={layout.nav}><div className={layout.browseNav}>{rows.map(([icon, label]) => <SidebarNavRow key={icon}><SidebarNavLink to={`/fixture/${icon}`}><SidebarNavIcon><NavIcon name={icon} /></SidebarNavIcon><SidebarNavLabel>{label}</SidebarNavLabel></SidebarNavLink></SidebarNavRow>)}</div>
      <SidebarNavRow><SidebarNavLink active to="/tasks"><SidebarNavIcon><NavIcon name="tasks" /></SidebarNavIcon><SidebarNavLabel>任务中心</SidebarNavLabel><span data-task-count>{data.attention}</span></SidebarNavLink></SidebarNavRow>
      <SidebarNavRow><SidebarNavLink to="/settings"><SidebarNavIcon><NavIcon name="settings" /></SidebarNavIcon><SidebarNavLabel>设置</SidebarNavLabel></SidebarNavLink></SidebarNavRow>
    </nav>
  </aside>
}
const content = <div className={layout.shell}><div className={layout.root}><Sidebar /><main className={layout.content} tabIndex={-1}><Routes>
    <Route path="/tasks" element={<TaskCenterPage />} /><Route path="/pending/*" element={<PendingCenterShell />} />
    <Route path="/settings/*" element={<Link to="/tasks">返回任务中心</Link>} />
  </Routes></main></div></div>
createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[subtitleScene ? '/tasks?tab=subtitles' : scanScene ? '/tasks?tab=scan' : '/tasks']}><BatchScrapeProvider>
  {params.get('mode') === 'remote' ? <DesktopSessionContext.Provider value={{
    session: { ...ASSUMED_LOCAL_SESSION, mode: 'remote', catalogId: 'fixture-catalog', serverId: 'fixture-server' },
    capabilities: createRemoteDesktopCapabilities(), catalogReadsEnabled: true
  }}>{content}</DesktopSessionContext.Provider> : content}
</BatchScrapeProvider></MemoryRouter></QueryClientProvider>)
