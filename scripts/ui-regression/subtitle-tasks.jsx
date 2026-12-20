import React from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import '../../apps/desktop/src/renderer/src/styles/global.css'
import { applyTheme } from '../../apps/desktop/src/renderer/src/theme'
import layout from '../../apps/desktop/src/renderer/src/components/Layout.module.css'
import { DesktopSessionContext } from '../../apps/desktop/src/renderer/src/desktop/DesktopSessionContext'

window.React = React
window.subtitleCommands = []
window.preparations = 0
window.audioTracks = [{ index: 1, label: '日语音轨' }, { index: 2, label: '第二音轨' }]
window.associations = []
window.subtitleDeletions = []
window.staleSubtitleDeletion = false
window.cancelAssociation = false
window.modelUnavailable = false
const params = new URLSearchParams(location.search)
const remote = params.get('mode') === 'remote'
const target = { libraryId: 1, videoId: 2, resourceId: 3 }
const resource = { kind: 'local', library_id: 1, video_id: 2, id: 3, is_primary: true, display_locator: 'D:/Media/ABC-123.mp4', display_name: 'ABC-123.mp4' }
if (remote) Object.assign(resource, { kind: 'web', strm_source_path: 'ABC-123.strm', display_locator: 'https://example.invalid/media', display_name: 'ABC-123.strm' })
let tasks = []
let files = [
  { path: 'D:/Media/ABC-123.zh.srt', name: 'ABC-123.zh.srt', source: 'directory', deleteRevision: 'a'.repeat(64), available: true, error: null },
  { path: 'D:/Subtitles/手动收集/ABC-123.ja.ass', name: 'ABC-123.ja.ass', source: 'linked', deleteRevision: 'b'.repeat(64), available: true, error: null },
  { path: 'D:/Subtitles/旧目录/ABC-123.en.srt', name: 'ABC-123.en.srt', source: 'linked', available: false, error: '文件不存在或无法读取' }
]
window.api = { playback: {
  batchSubtitleContext: async () => 'a'.repeat(64),
  batchSubtitlePreview: async (_token, _libraryId, videoId) => ({
    videoId, code: 'DEMO-' + videoId, resourceId: videoId, signature: 'b'.repeat(64),
    resources: [{ id: videoId, name: 'DEMO-' + videoId + '.mp4', primary: true }],
    audio: window.audioTracks, suggestedAudio: 1, jobs: [],
    existingFiles: videoId <= 2 ? { bilingual: { name: 'DEMO-' + videoId + '.zh-ja.ai.ass', revision: 'c'.repeat(64) } } : {}
  }),
  batchSubtitleSubmit: async (_token, _libraryId, output, items) => {
    window.subtitleCommands.push(...items.map(item => ({ ...item, output })))
    return items.map(({ videoId }) => ({ videoId, outcome: 'queued', message: '已加入队列' }))
  },
  subtitleTasks: async requested => {
    window.subtitleTaskTarget = requested
    return { tasks, error: null }
  },
  subtitleFiles: async requested => {
    window.subtitleFileTarget = requested
    return remote ? { files: files.slice(0, 1).map(file => ({ ...file, path: file.name })), error: null, serverSide: true }
      : { files, error: null }
  },
  deleteSubtitleFile: async (target, revision) => {
    if (window.staleSubtitleDeletion) throw new Error('字幕文件已变化，请刷新列表后重新确认')
    window.subtitleDeletions.push({ target, revision })
    if (!files.some(file => file.deleteRevision === revision)) throw new Error('未列出的文件')
    files = files.filter(file => file.deleteRevision !== revision)
    return { files, error: null }
  },
  associateSubtitleFiles: async target => {
    window.associations.push(target)
    if (window.cancelAssociation) return null
    if (remote) return {
      ...await window.api.playback.subtitleFiles(target),
      associations: [
        { name: 'ABC-123.zh.srt', status: 'saved', message: '已关联' },
        { name: 'ABC-123.ja.ass', status: 'conflict', message: '同名字幕已存在或已变化，请刷新后核对' },
        { name: '字幕'.repeat(80) + '.srt', status: 'failed', message: '请选择 4 MiB 以内的非空 SRT / ASS 文件' },
        { name: 'ABC-123.en.ass', status: 'uncertain', message: '保存结果待核对，请恢复原共享后用相同内容重试' }
      ]
    }
    const added = { path: 'D:/Subtitles/自选字幕/较长的文件夹名称用于检查路径换行/ABC-123.zh-Hans.ass', name: 'ABC-123.zh-Hans.ass', source: 'linked', available: true, error: null }
    if (!files.some(file => file.path === added.path)) files = [...files, added]
    return { files, error: null }
  },
  cancelSubtitleInspection: async id => {
    window.cancelledInspection = id
    window.releaseInspection?.()
  },
  prepareSubtitles: async (_target, id) => {
    window.preparations++
    if (window.delayInspection) {
      window.pendingInspection = id
      await new Promise(resolve => { window.releaseInspection = resolve })
    }
    if (window.modelUnavailable) return { duration: null, audio: [], subtitles: [], existingFiles: {},
      error: 'AI 模型尚未准备，请先安装模型', requiresModelSetup: true }
    return { duration: 90, audio: window.audioTracks, subtitles: ['ABC-123.zh.srt'], existingFiles: window.existingOutputs ?? {}, error: null }
  },
  subtitleTaskCommand: async command => {
    window.subtitleCommands.push(command)
    if (command.action === 'enqueue') tasks = [{ ...command, id: 'fixture', title: '演示影片与较长的资源名称，用于检查窄窗口布局',
      status: 'awaiting-save', duration: 90, recognizedSeconds: 90, translatedSeconds: 90, outputName: null,
      error: '影片目录暂不可写，请重试或另存' }]
    if (command.action === 'retry-save') tasks = tasks.map(task => ({ ...task, status: 'completed', error: null, outputName: 'ABC-123.zh-ja.ai.ass' }))
    if (command.action === 'remove') tasks = []
    return { tasks, error: null }
  }
} }
applyTheme(params.get('theme') || 'slate')
const { default: BatchSubtitleModal } = await import('../../apps/desktop/src/renderer/src/playback/BatchSubtitleModal')
const { default: SubtitleTasksButton } = await import('../../apps/desktop/src/renderer/src/playback/SubtitleTasksButton')
const { VideoDetailSecondaryMeta } = await import('../../apps/desktop/src/renderer/src/components/VideoDetailMeta')
const content = params.get('scene') === 'batch'
  ? <BatchSubtitleModal libraryId={1} videoIds={[1, 2, 3]} onClose={() => {}} />
  : <div className={layout.shell}><div className={layout.root}>
  <aside className={layout.sidebar} aria-hidden="true" />
  <main className={layout.main}>
    <VideoDetailSecondaryMeta video={{ resources: [resource] }} onAddResource={() => {}} onRemoveResource={() => {}} />
    {remote && <SubtitleTasksButton target={target} label="播放设置中的字幕管理" />}
  </main>
</div></div>
createRoot(document.getElementById('root')).render(
  <MemoryRouter>
    <Routes>
      <Route path="/" element={remote ? <DesktopSessionContext.Provider value={{ session: { mode: 'remote', state: 'available' }, capabilities: {}, catalogReadsEnabled: true }}>
        {content}
      </DesktopSessionContext.Provider> : content} />
      <Route path="/settings/models/local" element={<main><h1>本地模型</h1></main>} />
    </Routes>
  </MemoryRouter>
)
