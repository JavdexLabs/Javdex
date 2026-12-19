import { useEffect, useId, useRef, useState } from 'react'
import { ChevronRight, CircleCheck, Download, ScrollText, Settings2, Sparkles, Trash2 } from 'lucide-react'
import type { AiSubtitleSnapshot } from '@shared/desktop/aiSubtitles'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import { useAiSubtitles, type AiSubtitleController } from './useAiSubtitles'
import Button from '../components/Button'
import SelectControl from '../components/SelectControl'
import { playbackTime } from './playbackTime'
import { useLocalModels } from '../components/settings/useLocalModels'
import IconButton from '../components/IconButton'
import Switch from '../components/Switch'
import { UI_ICON, UI_ICON_MD } from '../components/iconDefaults'
import PlaybackSettingsSection from './PlaybackSettingsSection'
import styles from './PlaybackSettings.module.css'

export default function AiSubtitleSettings({ playback, onOpenModels, controller }: {
  playback: PlaybackSnapshot
  controller?: AiSubtitleController
  onOpenModels: (sessionId: string) => Promise<void>
}): JSX.Element {
  const statusId = useId()
  const detailsId = useId()
  const [showDetails, setShowDetails] = useState(false)
  const fallback = useAiSubtitles(controller ? null : playback.sessionId)
  const subtitles = controller ?? fallback
  const { state, pending, busy: commandBusy, error: commandError, enabled, execute } = subtitles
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
  async function openModels(): Promise<void> {
    const revision = ++request.current.revision
    setBusy(true); setError(null)
    try {
      await onOpenModels(playback.sessionId)
    } catch { if (revision === request.current.revision) setError('无法打开模型设置，请先收起播放器后打开设置') }
    finally { if (revision === request.current.revision) setBusy(false) }
  }
  const saved = state?.savedSubtitle
  const liveInference = playback.source === 'direct' || (playback.source !== 'local' && !!state?.enabled && !state.taskId && !saved?.active)
  const unsupported = state?.supported === false && !saved && !enabled
  const canGenerate = playback.seekable && playback.duration != null && playback.phase !== 'opening' && playback.phase !== 'error'
  const canStart = !!saved || !!state?.installed && !unsupported && canGenerate
  const generating = enabled && !saved?.active && !(saved && pending === 'start')
  const stopLabel = liveInference ? '停止 AI 字幕' : '关闭 AI 字幕显示'
  return <PlaybackSettingsSection icon={Sparkles} title="AI 日中字幕" label="离线 AI 日中字幕" trailing={
    <Switch aria-label="AI 日中字幕" aria-describedby={statusId}
      title={enabled ? stopLabel : '开启 AI 字幕'} checked={enabled}
      disabled={pending === 'stop' || !enabled && (busy || !canStart)}
      onChange={() => void execute({ action: enabled ? 'stop' : 'start' })} />
  }>
    <p className={styles.status} role="status" id={statusId}>
      {saved && <CircleCheck {...UI_ICON_MD} />}{subtitleStatus(subtitles, canGenerate)}
    </p>
    {(error || state?.error) && <p className={styles.error} role="alert">{error || state?.error}</p>}
    {enabled && state?.error && <Button size="sm" disabled={busy}
      onClick={() => void execute({ action: 'retry' })}>重试未完成字幕</Button>}
    {generating && state && <GenerationProgress state={state} duration={playback.duration} />}
    {!unsupported && state?.installed && !saved?.active && <>
      <div className={styles.fields}>
        <label>显示语言<SelectControl value={state.display} aria-label="AI 字幕显示" disabled={busy}
          onChange={event => void execute({ action: 'display', value: event.target.value as AiSubtitleSnapshot['display'] })}>
          <option value="bilingual">中日双语</option><option value="chinese">仅中文</option><option value="japanese">仅日语</option>
        </SelectControl></label>
        <label>AI 字号<SelectControl value={state.fontSize} aria-label="AI 字幕字号" disabled={busy}
          onChange={event => void execute({ action: 'font-size', value: Number(event.target.value) })}>
          {[...new Set([28, 34, 42, 50, 60, state.fontSize])].sort((a, b) => a - b).map(size => <option key={size} value={size}>{size}</option>)}
        </SelectControl></label>
      </div>
      {generating && <div className={styles.actions}>
        <Button size="sm" disabled={busy || !state.recognizedSeconds} aria-label="导出已生成字幕"
          onClick={() => void execute({ action: 'export' })}><Download {...UI_ICON_MD} />导出字幕</Button>
        {liveInference && <Button size="sm" disabled={busy || state.phase === 'preparing'} aria-label="清除本片缓存"
          onClick={() => void execute({ action: 'clear-cache' })}><Trash2 {...UI_ICON_MD} />清除缓存</Button>}
      </div>}
    </>}
    <div className={styles.tools}>
      <button type="button" className={styles.disclosure} aria-expanded={showDetails} aria-controls={detailsId}
        onClick={() => setShowDetails(value => !value)}>
        <ChevronRight {...UI_ICON_MD} />模型与生成说明
      </button>
      <IconButton label="查看日志" icon={<ScrollText {...UI_ICON} />} disabled={busy}
        onClick={() => void execute({ action: 'view-log' })} />
      <IconButton label="字幕模型设置" icon={<Settings2 {...UI_ICON} />} disabled={busy}
        onClick={() => void openModels()} />
    </div>
    <div hidden={!showDetails} className={styles.details} id={detailsId}>
      {showDetails && <ModelDetails />}
      <p>音频与字幕文本留在本机。首次生成时可暂停播放，让字幕先生成。识别和翻译可能有误。</p>
      <p>{liveInference ? '跳转后优先处理新位置，翻译完成前先显示日语。停止 AI 字幕后恢复原字幕。'
        : '跳转后优先处理新位置。关闭显示或播放器后，任务仍会在后台生成字幕，完成后保存到资源同目录。可在任务中心查看进度。'}</p>
    </div>
  </PlaybackSettingsSection>
}

function subtitleStatus({ state, enabled, pending }: AiSubtitleController, canGenerate: boolean): string {
  if (!state) return '正在读取字幕状态…'
  const saved = state.savedSubtitle
  if (saved) {
    const language = saved.output === 'japanese' ? '日语' : '日中双语'
    if (saved.active) return `正在显示已保存的${language} AI 字幕`
    if (pending === 'start') return '正在加载已保存的字幕…'
    if (!enabled) return `可使用已保存的${language} AI 字幕`
  }
  if (!enabled) {
    if (!state.supported) return '当前平台不支持生成字幕，可在模型设置中查看运行环境。'
    if (!state.installed) return '请在字幕模型设置中选择并下载模型。'
    return canGenerate ? '模型已就绪，开启后自动生成字幕。' : '生成字幕需要已知时长且可定位的影片。'
  }
  switch (state.taskStatus) {
    case 'queued': return '正在排队，稍后开始生成'
    case 'paused': return '生成已暂停，可在任务中心继续'
    case 'saving': return '正在保存字幕'
    case 'awaiting-save': return '等待保存，请在字幕管理中处理'
    case 'partial': return '字幕已保存，有缺段，可在任务中心补齐或标为成功'
    case 'completed': return '字幕已保存，可在字幕管理中查看'
    case 'failed': return '部分字幕未完成'
  }
  if (pending === 'start') return '正在准备当前音轨'
  switch (state.phase) {
    case 'preparing': return '正在准备当前音轨'
    case 'recognizing': return `正在识别 ${playbackTime(state.activeStart ?? 0)} 附近的日语`
    case 'translating': return `正在翻译 ${playbackTime(state.activeStart ?? 0)} 附近的对白`
    case 'error': return '部分字幕未完成'
    default: return '已生成字幕可播放'
  }
}

function ModelDetails(): JSX.Element {
  const { state: models, error: modelsError } = useLocalModels()
  const modelLabel = (ref: { model: string; variant: string } | undefined): string => {
    if (!models) return modelsError ? '读取失败' : '读取中…'
    const model = models.models.find(item => item.id === ref?.model)
    const variant = model?.variants.find(item => item.id === ref?.variant)
    return model ? `${model.name} · ${variant?.precision ?? '未选择精度'}` : '未选择'
  }
  return <dl>
    <dt>日语识别</dt><dd>{modelLabel(models?.usage.subtitleRecognition)}</dd>
    <dt>中文翻译</dt><dd>{modelLabel(models?.usage.subtitleTranslation)}</dd>
  </dl>
}

function GenerationProgress({ state, duration }: { state: AiSubtitleSnapshot; duration: number | null }): JSX.Element {
  const total = state.duration ?? duration
  return <div className={styles.progress} role="group" aria-label="AI 字幕生成进度">
    {([['已识别', state.recognizedSeconds], ['已翻译', state.translatedSeconds]] as const).map(([label, seconds]) =>
      <div key={label}>
        <span>{label}</span>
        {total != null && total > 0 && <progress aria-label={label} max={total} value={Math.min(seconds, total)} />}
        <span>{playbackTime(seconds)}</span>
      </div>)}
    {total != null && total > 0 && <span>影片时长 {playbackTime(total)}</span>}
  </div>
}
