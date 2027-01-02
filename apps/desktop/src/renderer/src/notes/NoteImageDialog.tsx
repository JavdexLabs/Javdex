import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Bookmark, Image, SlidersHorizontal } from 'lucide-react'
import { formatNoteTime, parseNoteTime } from '@shared/videoNoteTime'
import { api } from '../api'
import Modal from '../components/Modal'
import { EditFormField } from '../components/FormPrimitives'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import SelectControl from '../components/SelectControl'
import { useTheme } from '../components/ThemeProvider'
import playerStyles from '../playback/PlaybackPanel.module.css'
import { ShotImage } from './NoteAttachments'
import { NotePicker, type NoteChoice } from './NoteTarget'
import { noteDiscs, useFramePreview, useNotePosition, useNoteVideo } from './noteSources'
import { discardFrames, fromFrame, type Attachment } from './screenshotDrafts'
import { useNoteSource } from './TimeReference'
import { TimeInput } from './VideoNoteEditor'
import styles from './TimeReferenceDialog.module.css'

interface Props {
  catalogId: string
  videoId: number
  close(): void
  insert(frame: Attachment): void
}

// Keep the exact live frame shown in the dialog, even if playback continues.
function useLiveFrame(catalogId: string, videoId: number, sessionId?: string) {
  const [shot, setShot] = useState<Attachment>()
  const [error, setError] = useState<string>()
  const accepted = useRef<string>()
  useEffect(() => {
    setShot(undefined)
    setError(undefined)
    if (!sessionId) return
    let active = true
    let frame: Attachment | undefined
    function discard() {
      if (frame && frame.id !== accepted.current) void discardFrames(catalogId, [frame]).catch(() => {})
    }
    void api.playback.captureNote({ catalogId, sessionId, draftId: crypto.randomUUID() }).then(result => {
      frame = fromFrame(result)
      if (!active || frame.origin.videoId !== videoId) {
        discard()
        if (active) setError('播放影片已切换，请重新选择画面')
      } else setShot(frame)
    }).catch(cause => { if (active) setError(cause.message) })
    return () => { active = false; discard() }
  }, [catalogId, videoId, sessionId])
  return { shot, error, accepted }
}

export default function NoteImageDialog({ catalogId, videoId, close, insert }: Props) {
  const hidden = useTheme().privacyMode.privacyModeEnabled
  const { data: current, isPending } = useNotePosition(catalogId, videoId)
  const [selected, select] = useState<'live' | 'marker' | 'manual'>()
  const mode = selected ?? (current ? 'live' : 'manual')
  const live = useLiveFrame(catalogId, videoId, !hidden && mode === 'live' ? current?.sessionId : undefined)
  const [choice, choose] = useState<NoteChoice>({ search: '', offset: 0 })
  const [pickedLibrary, setLibrary] = useState<number>()
  const library = pickedLibrary ?? current?.libraryId
  const [resource, setResource] = useState<number>()
  const [time, setTime] = useState<string>()
  const value = time ?? formatNoteTime(current?.timeMs ?? 0)
  const detail = useNoteVideo(catalogId, videoId, library, mode === 'manual' && !isPending)
  const discs = noteDiscs(detail.data?.resources ?? [])
  const marker = choice.selected
  const preferred = resource ?? current?.resourceId
  const manualDisc = discs.find(row => !row.disabled && row.id === preferred) ?? discs.find(row => !row.disabled)
  const disc = mode === 'manual' ? manualDisc?.id :
    mode === 'marker' ? marker?.resourceId ?? undefined : undefined
  const source = useNoteSource(catalogId, videoId, disc)
  const duration = source.data?.durationMs
  const ms = mode === 'manual' ? parseNoteTime(value) : mode === 'marker' ? marker?.coverMs ?? marker?.startMs : live.shot?.origin.timeMs
  const invalid = ms == null || !!duration && ms >= duration
  const preview = useFramePreview({ catalogId, videoId, resourceId: disc },
    hidden || !source.data || invalid ? undefined : ms)
  const available = !hidden && (mode === 'live' ? !!live.shot : !!source.data && !invalid)
  const [capturing, setCapturing] = useState(false)
  function hint() {
    if (hidden) return '解除防窥后可插入图片'
    if (mode === 'marker' && !marker) return '仅显示本片的书签和片段'
    if (mode === 'manual' && !disc && !detail.isPending) return '本片暂无可用的播放资源'
    if (mode === 'manual' && ms == null) return '请输入有效时间，例如 02:15'
    if (ms != null && invalid) return '画面时间超出分盘时长'
    if (mode === 'marker' && marker?.endMs != null) return marker.coverMs == null ? '使用片段起点画面' : '使用片段封面画面'
    return '图片将插入正文光标处'
  }
  const error = mode === 'live' ? live.error : (mode === 'manual' && detail.error?.message) ||
    source.error?.message || (disc && source.data === null && '无法读取所选资源')
  function previewContent() {
    if (hidden) return '画面已隐藏'
    if (error) return <span className={styles.error} role="alert">{error}</span>
    if (mode === 'live') return live.shot
      ? <ShotImage catalogId={catalogId} shot={live.shot} alt="当前画面预览" /> : '正在读取当前画面…'
    if (!disc || invalid) return <><Image size={24} aria-hidden />{mode === 'marker' ? '选择书签或片段预览画面' : '选择分盘和时间'}</>
    if (preview) return <img src={preview} alt="插图预览" draggable={false} />
    return preview === null ? '暂无预览，仍可尝试插入' : '正在读取画面…'
  }
  const image = <div className={styles.frame}>
    {previewContent()}
    {available && ms != null && <span className={styles.frameTime}>{formatNoteTime(ms)}</span>}
  </div>
  return <Modal title="插入图片" size="md" layout="form" className={styles.dialog} showClose onCancel={close}
    actionHint={hint()} confirmText="插入正文" confirmDisabled={!available} onConfirm={async () => {
      if (!available) return
      if (mode === 'live' && live.shot) {
        live.accepted.current = live.shot.id
        insert(live.shot)
      } else if (source.data && disc && ms != null) {
        setCapturing(true)
        try {
          const shot = await api.playback.captureNote({
            catalogId, videoId, resourceId: disc, key: source.data.key, timeMs: ms, draftId: crypto.randomUUID()
          })
          insert(fromFrame(shot))
        } finally {
          setCapturing(false)
        }
      }
    }}>
    <fieldset disabled={capturing} className={styles.imageLayout}>
      <SegmentedControl aria-label="图片来源" variant="stretch">
        <SegmentedOption selected={mode === 'live'} disabled={!current} onClick={() => select('live')}>
          <Image size={14} aria-hidden />当前画面
        </SegmentedOption>
        <SegmentedOption selected={mode === 'marker'} onClick={() => select('marker')}>
          <Bookmark size={14} aria-hidden />书签与片段
        </SegmentedOption>
        <SegmentedOption selected={mode === 'manual'} onClick={() => select('manual')}>
          <SlidersHorizontal size={14} aria-hidden />手动指定
        </SegmentedOption>
      </SegmentedControl>
      {mode === 'marker' ? <div className={styles.markerFrame}>
        <NotePicker catalogId={catalogId} videoId={videoId} choice={choice} change={choose} />
        {image}
      </div> : image}
      {mode === 'manual' && <div className={styles.imageControls}>
        {duration && duration > 1 && <div className={styles.timeline}>
          <span>00:00</span>
          <input className={playerStyles.range} type="range" aria-label="图片位置" min={0} max={duration - 1}
            aria-valuetext={formatNoteTime(ms ?? 0)} step={1} value={ms ?? 0}
            style={{ '--playback-fill': Math.min(100, (ms ?? 0) * 100 / (duration - 1)) + '%' } as CSSProperties}
            onChange={e => setTime(formatNoteTime(e.target.valueAsNumber))} />
          <span>{formatNoteTime(duration)}</span>
        </div>}
        <div className={styles.imageFields}>
          {detail.data && detail.data.libraries.length > 1 && <EditFormField label="媒体库">
            <SelectControl aria-label="图片媒体库" value={library ?? detail.data.activeLibraryId}
              onChange={e => { setLibrary(Number(e.target.value)); setResource(undefined) }}>
              {detail.data.libraries.map(row => <option key={row.libraryId} value={row.libraryId}>{row.name}</option>)}
            </SelectControl>
          </EditFormField>}
          <EditFormField label="播放版本与分盘">
            <SelectControl aria-label="图片分盘" value={disc ?? ''} disabled={!disc}
              onChange={e => setResource(Number(e.target.value))}>
              {!disc && <option value="">{detail.isPending ? '正在读取…' : '暂无可用分盘'}</option>}
              {discs.map(row => <option key={row.id} value={row.id} disabled={row.disabled}>{row.label}</option>)}
            </SelectControl>
          </EditFormField>
          <TimeInput label="画面时间" value={value} change={setTime} />
        </div>
      </div>}
    </fieldset>
  </Modal>
}
