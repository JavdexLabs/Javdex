import React from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import '../../apps/desktop/src/renderer/src/styles/global.css'
import { applyTheme } from '../../apps/desktop/src/renderer/src/theme'
import layout from '../../apps/desktop/src/renderer/src/components/Layout.module.css'
import { DesktopSessionContext } from '../../apps/desktop/src/renderer/src/desktop/DesktopSessionContext'
import SubtitleTasksButton from '../../apps/desktop/src/renderer/src/playback/SubtitleTasksButton'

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
    const added = { path: 'D:/Subtitles/自选字幕/较长的文件夹名称用于检查路径换行/ABC-123.zh-Hans.ass', name: 'ABC-123.zh-Hans.ass', source: 'linked', available: true, error: null }
    if (!files.some(file => file.path === added.path)) files = [...files, added]
    return { files, error: null }
  },
  prepareSubtitles: async () => {
    window.preparations++
    if (window.modelUnavailable) return { duration: null, audio: [], subtitles: [], existingFiles: {},
      error: 'AI 模型尚未准备，请先安装模型', requiresModelSetup: true }
    return { duration: 90, audio: window.audioTracks, subtitles: ['ABC-123.zh.srt'], existingFiles: window.existingOutputs ?? {}, error: null }
  },
  subtitleTaskCommand: async command => {
    window.subtitleCommands.push(command)
    if (command.action === 'enqueue') tasks = [{ ...command, id: 'fixture', title: '演示影片与较长的资源名称，用于检查窄窗口布局',
      status: 'awaiting-save', duration: 90, recognizedSeconds: 90, translatedSeconds: 90, outputName: null,
      error: '同名字幕已存在，请另存或在保存对话框中确认替换' }]
    if (command.action === 'retry-save') tasks = tasks.map(task => ({ ...task, status: 'completed', error: null, outputName: 'ABC-123.zh-ja.ai.ass' }))
    if (command.action === 'remove') tasks = []
    return { tasks, error: null }
  }
} }
applyTheme(params.get('theme') || 'slate')
const { VideoDetailSecondaryMeta } = await import('../../apps/desktop/src/renderer/src/components/VideoDetailMeta')
const content = <div className={layout.shell}><div className={layout.root}>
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
