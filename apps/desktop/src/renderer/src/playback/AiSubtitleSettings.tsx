import { useEffect, useRef, useState } from 'react'
import type { AiSubtitleSnapshot } from '@shared/desktop/aiSubtitles'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import { useAiSubtitles, type AiSubtitleController } from './useAiSubtitles'
import Button from '../components/Button'
import SelectControl from '../components/SelectControl'
import { playbackTime } from './playbackTime'
import styles from './AiSubtitleSettings.module.css'
import { useLocalModels } from '../components/settings/useLocalModels'
import SubtitleTasksButton from './SubtitleTasksButton'

export default function AiSubtitleSettings({ playback, onOpenModels, controller }: {
  playback: PlaybackSnapshot
  controller?: AiSubtitleController
  onOpenModels: (sessionId: string, tab?: 'usage' | 'local') => Promise<void>
}): JSX.Element {
  const { state: models } = useLocalModels()
  const fallback = useAiSubtitles(controller ? null : playback.sessionId)
  const { state, pending, busy: commandBusy, error: commandError, enabled, execute } = controller ?? fallback
  const [navigationBusy, setBusy] = useState(false)
  const [navigationError, setError] = useState<string | null>(null)
  const busy = commandBusy || navigationBusy
  const error = commandError || navigationError
  const request = useRef({ revision: 0 })
  useEffect(() => {
    const counter = request.current
    setBusy(false); setError(null)
    return () => { counter.revision++ }
  }, [playback.sessionId])
  async function openModels(tab: 'usage' | 'local' = 'usage'): Promise<void> {
    const revision = ++request.current.revision
    setBusy(true); setError(null)
    try {
      await onOpenModels(playback.sessionId, tab)
    } catch { if (revision === request.current.revision) setError('无法打开模型设置，请先收起播放器后打开设置') }
    finally { if (revision === request.current.revision) setBusy(false) }
  }
  const saved = state?.savedSubtitle
  const liveInference = playback.source !== 'local' && state?.enabled && !state.taskId && !saved?.active
  const stopLabel = liveInference ? '停止 AI 字幕' : '关闭 AI 字幕显示'
  const savedLabel = saved?.output === 'japanese' ? '日语' : '日中双语'
  const status = !state ? '正在读取状态'
    : saved?.active ? `正在显示已保存的${savedLabel} AI 字幕`
      : saved && pending === 'start' ? '正在开启 AI 字幕'
        : !enabled && saved ? `可使用已保存的${savedLabel} AI 字幕`
    : !enabled ? state.installed ? '字幕模型与运行依赖已就绪' : '请在字幕模型设置中选择模型并下载所需文件'
      : state.taskStatus === 'queued' ? '任务排队中'
        : state.taskStatus === 'paused' ? '生成已暂停，已生成部分仍可使用'
          : state.taskStatus === 'saving' ? '正在保存完整字幕'
            : state.taskStatus === 'completed' ? '完整字幕已保存'
      : state.phase === 'preparing' ? '正在准备当前音轨'
        : state.phase === 'recognizing' ? `正在识别 ${playbackTime(state.activeStart ?? 0)} 附近的日语`
          : state.phase === 'translating' ? `正在翻译 ${playbackTime(state.activeStart ?? 0)} 附近的对白`
            : state.phase === 'error' ? '部分字幕未完成，可重试'
              : '已生成字幕可播放'
  const modelLabel = (ref: { model: string; variant: string } | undefined): string => {
    const model = models?.models.find(item => item.id === ref?.model)
    const variant = model?.variants.find(item => item.id === ref?.variant)
    return model ? `${model.name} · ${variant?.precision ?? '未选择精度'}` : '正在读取模型配置'
  }
  return <section className={styles.root} aria-label="离线 AI 日中字幕">
    <div className={styles.heading}>AI 日中字幕</div>
    <p className={styles.note}>日语识别：{modelLabel(models?.usage.subtitleRecognition)}；中文翻译：{modelLabel(models?.usage.subtitleTranslation)}。</p>
    <p className={styles.note}>音频与字幕文本留在本机。</p>
    <p className={styles.note}>首次生成需要等待，可先暂停预生成；识别与译文可能有误。</p>
    <div className={styles.actions}>
      <SubtitleTasksButton target={playback.target} label="字幕管理" onOpenLocalModels={() => void openModels('local')} />
      <Button size="sm" disabled={busy} onClick={() => void openModels()}>字幕模型设置</Button>
      <Button size="sm" disabled={busy} onClick={() => void execute({ action: 'view-log' })}>查看日志</Button>
    </div>
    {state?.supported === false && !saved ? <p className={styles.note}>当前平台无法运行内置字幕模型，请在模型设置中查看运行环境。</p> : <>
      <div className={styles.actions}>
        {(state?.installed || saved) && <Button size="sm" variant={enabled ? 'default' : 'primary'}
          disabled={!enabled && (busy || !saved && (!playback.seekable || playback.duration == null || playback.phase === 'error'))}
          onClick={() => void execute({ action: enabled ? 'stop' : 'start' })}>{enabled ? stopLabel : '开启 AI 字幕'}</Button>}
        {enabled && state?.error && <Button size="sm" disabled={busy} onClick={() => void execute({ action: 'retry' })}>重试未完成字幕</Button>}
      </div>
      <p className={styles.status} role="status" aria-live="polite">{status}</p>
      {state?.taskStatus && <p className={styles.note}>{state.taskStatus === 'completed' ? '字幕已保存，可在字幕管理中查看' : state.taskStatus === 'awaiting-save' ? '生成完成，等待保存，请打开字幕管理处理' : state.taskStatus === 'paused' ? '生成已暂停，可在任务中继续' : '可在任务中心查看和管理后台字幕任务'}</p>}
      {enabled && !saved?.active && <p className={styles.note}>已识别 {playbackTime(state?.recognizedSeconds ?? 0)} · 已翻译 {playbackTime(state?.translatedSeconds ?? 0)} / {playbackTime(playback.duration ?? 0)}</p>}
      {state?.installed && !saved?.active && <>
        <label className={styles.field}>AI 字幕显示<SelectControl value={state.display} aria-label="AI 字幕显示" disabled={busy}
          onChange={event => void execute({ action: 'display', value: event.target.value as AiSubtitleSnapshot['display'] })}>
          <option value="bilingual">中日双语</option><option value="chinese">仅中文</option><option value="japanese">仅日语</option>
        </SelectControl></label>
        <label className={styles.field}>AI 字幕字号<SelectControl value={state.fontSize} aria-label="AI 字幕字号" disabled={busy}
          onChange={event => void execute({ action: 'font-size', value: Number(event.target.value) })}>
          {[28, 34, 42, 50, 60].map(size => <option key={size} value={size}>{size}</option>)}
        </SelectControl></label>
        <div className={styles.actions}>
          <Button size="sm" disabled={busy || !enabled || !state.recognizedSeconds} onClick={() => void execute({ action: 'export' })}>导出已生成字幕</Button>
          {liveInference && <Button size="sm" disabled={busy || !enabled || state.phase === 'preparing'} onClick={() => void execute({ action: 'clear-cache' })}>清除本片缓存</Button>}
        </div>
        <p className={styles.note}>{liveInference ? '跳转后优先生成新位置，未译完时先显示日语；停止 AI 字幕后恢复此前字幕。' : '跳转后优先生成新位置；关闭显示或播放器会保留任务，生成完成后保存到资源同目录。'}</p>
      </>}
    </>}
    {(error || state?.error) && <p className={styles.error} role="alert">{error || state?.error}</p>}
  </section>
}
