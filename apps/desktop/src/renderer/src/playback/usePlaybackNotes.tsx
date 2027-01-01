import NoteTrashDialog from '../notes/NoteTrashDialog'
import NoteTarget from '../notes/NoteTarget'
import { useTheme } from '../components/ThemeProvider'
import { discardFrames, frameDraftKey, fromFrame, fromSaved, rememberCaptureTarget, type CaptureTarget, type Attachment } from '../notes/screenshotDrafts'
import { ShotImage } from '../notes/NoteAttachments'
import ClipQueuePanel from './ClipQueuePanel'
import { useRememberClip } from '../notes/clipHistory'
import NotePlayback, { usePlayNotes } from '../notes/NotePlayback'
import MarkerChoices from './MarkerChoices'
import type { VideoResourceDetail } from '@shared/videoTypes'
import PlaybackNotePanel from './PlaybackNotePanel'
import PlaybackMarkers, { atPosition, useDiscMarkers } from './PlaybackMarkers'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Camera, Images, ListVideo, NotebookPen, BookmarkPlus, PanelLeftOpen, PanelRightOpen } from 'lucide-react'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import MarkerHandles, { markerTime } from './MarkerHandles'
import VideoNoteEditor, { type NoteBounds } from '../notes/VideoNoteEditor'
import type { VideoNote, VideoNoteVersion } from '@shared/videoNotes'
import Modal from '../components/Modal'
import { formatNoteTime, noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import { useToast } from '../components/Toast'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { noteVersion, useNoteRefresh } from '../notes/noteQueries'
import styles from './PlaybackNotes.module.css'

interface Recording {
  mark: Mark
  paused: boolean
  draftId: string
  shots: Attachment[]
}

interface Mark {
  catalogId: string
  sessionId: string
  videoId: number
  resourceId: number
  startMs: number
  part?: number
}

function description(mark: Mark) {
  return (mark.part ? 'CD' + mark.part + ' · ' : '') + formatNoteTime(mark.startMs)
}

function useNotePreference(key: string, initial: boolean) {
  const storageKey = 'playback-notes:' + key
  const [value, set] = useState(() => {
    try { return (localStorage.getItem(storageKey) ?? String(initial)) === 'true' }
    catch { return initial }
  })
  return [value, (next: boolean) => {
    set(next)
    try { localStorage.setItem(storageKey, String(next)) } catch { /* Session-only preference. */ }
  }] as const
}

function Summary({ label }: { label: string }) {
  const [shown, setShown] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setShown(false), 3500)
    return () => clearTimeout(timer)
  }, [])
  return shown ? <div className={styles.summary} aria-label="笔记画面提示" role="status">{label}</div> : null
}

export function usePlaybackNotes(state: PlaybackSnapshot | null, seekRange: React.RefObject<HTMLInputElement>, part?: number, resources?: VideoResourceDetail[], settingsOpen = false) {
  const { session, catalogReadsEnabled } = useDesktopSession()
  const catalogId = session.catalogId
  const toast = useToast()
  const refresh = useNoteRefresh()
  useRememberClip(catalogReadsEnabled ? catalogId : null, state?.clip)
  const [queueOpen, setQueueOpen] = useState(false)
  const showQueue = queueOpen && state?.clip?.mode === 'queue'
  useEffect(() => { if (state?.clip?.mode !== 'queue') setQueueOpen(false) }, [state?.clip?.mode])
  const [panel, setPanel] = useNotePreference('panel', false)
  const [showTrack, setTrack] = useNotePreference('track', true)
  const [showSummary, setSummary] = useNotePreference('summary', false)
  const [deleting, setDeleting] = useState<VideoNote>()
  const play = usePlayNotes()
  const [contextMenu, setContextMenu] = useState(false)
  const [choices, setChoices] = useState<VideoNote[]>([])
  const [saved, setSaved] = useState<{ mark: Mark; ref: VideoNoteVersion }>()
  const [drag, setDrag] = useState<{ mark: Mark; endMs: number; paused: boolean; pointer: number }>()
  const [begin, setBegin] = useState<Recording>()
  const { privacyMode } = useTheme()
  const [continuous, series] = useState(false)
  const [destination, setDestination] = useState<CaptureTarget>()
  const [choosing, choose] = useState(false)
  useEffect(() => { if (!continuous) setDestination(undefined) }, [continuous])
  const [confirmCancel, askCancel] = useState(false)
  const [addition, addFrame] = useState<Attachment>()
  const [recent, setRecent] = useState<Recording>()
  const afterCapture = useRef<{ draftId: string; end: number | null }>()
  const [capturing, captureBusy] = useState(false)
  const [bounds, setBounds] = useState<NoteBounds>()
  const [editing, setEditing] = useState<{ mark: Mark; note?: VideoNote; paused: boolean; draftId?: string; shots?: Attachment[]; range?: { startMs: number; endMs?: number } }>()
  const [saving, setSaving] = useState<typeof editing>()
  const busy = !!editing && saving === editing
  const active = useRef(state?.sessionId)
  active.current = state?.sessionId
  const sequence = useRef(0)
  const visible = !settingsOpen && !!state && !!catalogId && catalogReadsEnabled && state.presentation !== 'docked' && state.phase !== 'error'
  const markers = useDiscMarkers(visible && (showTrack || showSummary) ? catalogId : null, state?.target.videoId, state?.target.resourceId)
  const positionMs = Math.round((state?.position ?? -1) * 1000)
  const hits = visible && showSummary && !state.seeking && state.resumePosition == null
    ? markers.data?.filter(note => note.status === 'available' && atPosition(note, positionMs)) : undefined
  const available = visible && state.position != null && state.resumePosition == null &&
    !state.switchingDisc && !state.seeking && ['playing', 'paused'].includes(state.phase)
  const enabled = available && !editing
  const canCapture = available && !capturing && !busy && !privacyMode.privacyModeEnabled
  useEffect(() => { series(false); setRecent(undefined); askCancel(false); choose(false); setDestination(undefined) }, [state?.target.videoId, catalogId])
  useEffect(() => addFrame(undefined), [editing])
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(undefined), 6000)
    return () => clearTimeout(timer)
  }, [saved])
  function current(): Mark | null {
    if (!enabled || state.position == null) return null
    return { catalogId, sessionId: state.sessionId, videoId: state.target.videoId, resourceId: state.target.resourceId,
      startMs: Math.round(state.position * 1000), part }
  }
  async function quick() {
    const mark = current()
    if (!mark) return
    const request = ++sequence.current
    const { videoId, resourceId, startMs } = mark
    try {
      const ref = await api.notes.create(mark.catalogId, { videoId, resourceId, startMs })
      refresh()
      if (sequence.current === request) setSaved({ mark, ref })
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }
  useEffect(() => { setEditing(undefined); setDrag(undefined); setChoices([]); setDeleting(undefined) }, [state?.sessionId, catalogId])

  useEffect(() => {
    if (!begin || begin.mark.sessionId === state?.sessionId) return
    const { mark } = begin
    setBegin(undefined)
    if (begin.shots.length || capturing) return
    const { videoId, resourceId, startMs } = mark
    void api.notes.create(mark.catalogId, { videoId, resourceId, startMs }).then(() => {
      refresh()
      toast.show('已保留起点 ' + description(mark), 'success')
    }, cause => toast.show('起点保存失败 · ' + (cause as Error).message, 'error'))
  }, [begin, state?.sessionId, capturing, refresh, toast])

  async function comment() {
    if (!saved || !state) return
    const { mark, ref } = saved
    const paused = state.paused
    try {
      if (!paused) await api.playback.control(mark.sessionId, { kind: 'pause', paused: true })
      const note = await api.notes.get(ref.id)
      if (active.current !== mark.sessionId) return
      if (!note || note.deletedAt || note.resourceId !== mark.resourceId) throw new Error('原标记已变更，请重新打开')
      setEditing({ mark, paused, note })
      setSaved(undefined)
    } catch (cause) {
      toast.show((cause as Error).message, 'error')
      if (!paused && active.current === mark.sessionId) {
        void api.playback.control(mark.sessionId, { kind: 'pause', paused: false }).catch(() => {})
      }
    }
  }

  useEffect(() => {
    if (!recent || continuous || choosing) return
    const timer = setTimeout(() => setRecent(undefined), 6000)
    return () => clearTimeout(timer)
  }, [recent, continuous, choosing])
  async function editCapture(target: Recording, to = destination) {
    if (!state || active.current !== target.mark.sessionId) return
    try {
      if (!state.paused) await api.playback.control(state.sessionId, { kind: 'pause', paused: true })
      if (active.current !== target.mark.sessionId) return
      if (to) {
        setEditing({ ...target, paused: state.paused, note: to.note,
          mark: { ...target.mark, videoId: to.videoId, resourceId: to.note?.resourceId ?? 0 },
          shots: [...fromSaved(to.note), ...target.shots] })
      } else setEditing({ ...target, paused: state.paused, range: { startMs: target.mark.startMs } })
      setRecent(undefined)
      series(false)
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }

  async function capture() {
    const mark = editing?.mark ?? current()
    if (!mark || !state || !catalogId || !canCapture) return
    const group = continuous ? recent : undefined
    const draftId = editing?.draftId ?? begin?.draftId ?? group?.draftId ?? crypto.randomUUID()
    captureBusy(true)
    try {
      const frame = await api.playback.captureNote({
        catalogId, sessionId: state.sessionId, draftId, selectionStartMs: !editing ? begin?.mark.startMs : undefined
      })
      if (active.current !== state.sessionId) return
      const added = fromFrame(frame)
      if (editing) addFrame(added)
      else if (begin) {
        const updated = { ...begin, shots: [...begin.shots, added] }
        setBegin(updated)
        if (afterCapture.current?.draftId === draftId) {
          const { end } = afterCapture.current
          if (end === null) askCancel(true)
          else await complete(updated, end)
        }
      }
      else {
        const shots = [...group?.shots ?? [], added]
        setRecent({ draftId, mark: { ...group?.mark ?? { ...mark, startMs: frame.origin.timeMs }, sessionId: mark.sessionId },
          shots, paused: state.paused })
        if (destination) rememberCaptureTarget(catalogId, draftId, destination, shots)
      }
    } catch (cause) { toast.show((cause as Error).message, 'error') }
    finally { afterCapture.current = undefined; captureBusy(false) }
  }

  function changeTarget(note?: VideoNote) {
    if (!state) return
    choose(false)
    const to = { videoId: note?.videoId ?? state.target.videoId, note,
      label: note ? note.title || note.body.slice(0, 24) || noteTimes(note) : '当前影片笔记' }
    if (recent && !continuous) { void editCapture(recent, to); return }
    setDestination(to)
    setRecent(undefined)
  }
  const switchTarget = continuous && <Button size="sm" variant="ghost" aria-label="更换连续截图目标"
    disabled={capturing} onClick={() => choose(true)}>更换目标</Button>

  function start() {
    const mark = current()
    if (begin?.shots.length) { askCancel(true); return }
    if (mark && state) {
      series(false)
      setRecent(undefined)
      setBegin({ mark, paused: state.paused, draftId: crypto.randomUUID(), shots: [] })
    }
  }

  async function complete(selection = begin, endMs = current()?.startMs) {
    if (!selection || !state || endMs == null || selection.mark.sessionId !== state.sessionId) return
    const { mark } = selection
    if (endMs <= mark.startMs) { toast.show('终点需晚于起点', 'error'); return }
    try {
      if (!state.paused) await api.playback.control(mark.sessionId, { kind: 'pause', paused: true })
      if (active.current !== mark.sessionId) return
      setBegin(undefined)
      setSaved(undefined)
      setEditing({ ...selection, range: { startMs: mark.startMs, endMs } })
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }

  function endSelection() {
    if (capturing && begin) afterCapture.current = { draftId: begin.draftId, end: positionMs }
    else void complete()
  }

  function finish() {
    if (!editing || editing.mark.sessionId !== active.current) return
    if (!editing.paused) void api.playback.control(editing.mark.sessionId, { kind: 'pause', paused: false })
      .catch(cause => toast.show((cause as Error).message, 'error'))
    setEditing(undefined)
  }

  async function edit(note: VideoNote) {
    const mark = current()
    if (!state || !mark || note.resourceId !== mark.resourceId || note.startMs == null) return
    const paused = state.paused
    try {
      if (!paused) await api.playback.control(mark.sessionId, { kind: 'pause', paused: true })
      if (active.current !== mark.sessionId) return
      setEditing({ mark: { ...mark, startMs: note.startMs }, note, paused })
      setChoices([])
      setSaved(undefined)
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }

  function chooseMarker(items: VideoNote[], context: boolean) {
    if (editing) return
    if (items.length === 1 && !context && items[0].status === 'available' && catalogId) {
      setChoices([])
      void play({ catalogId, mode: 'jump', markerSessionId: state?.sessionId, notes: [noteVersion(items[0])] })
    } else {
      setChoices(items)
      setContextMenu(context)
    }
  }

  async function undo() {
    if (!saved) return
    try {
      await api.notes.trash(saved.mark.catalogId, saved.ref)
      setSaved(old => old === saved ? undefined : old)
      refresh()
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }
  const selectedMarker = choices.length === 1 ? choices[0] : undefined
  const audition = state?.clip?.selection
  const editingDisc = visible && !audition && editing && editing.mark.sessionId === state.sessionId && editing.mark.resourceId === state.target.resourceId
  const selection = visible && drag
    ? { startMs: Math.min(drag.mark.startMs, drag.endMs), endMs: Math.max(drag.mark.startMs, drag.endMs) }
    : editingDisc && bounds?.startMs != null && bounds.endMs != null && bounds.endMs > bounds.startMs
      ? { startMs: bounds.startMs, endMs: bounds.endMs }
      : undefined
  return {
    selection,
    composing: Boolean(drag || editing || begin || capturing),
    dialog: visible && choosing ? <NoteTarget catalogId={catalogId} close={() => choose(false)}
      choose={changeTarget} continuous={continuous} film={() => changeTarget()} /> : visible && confirmCancel && begin ? <Modal title="取消选段" confirmText="保留草稿" cancelText="继续选段"
      onCancel={() => askCancel(false)} onConfirm={() => { askCancel(false); setBegin(undefined) }}
      actionHint={<Button size="sm" variant="dangerGhost" onClick={async () => {
        try {
          await discardFrames(catalogId, begin.shots)
          askCancel(false)
          setBegin(undefined)
        } catch (cause) { toast.show((cause as Error).message, 'error') }
      }}>丢弃截图</Button>}>
      这段选区已有 {begin.shots.length} 张截图。保留后可从笔记中心的「未完成草稿」继续编辑。
    </Modal> : visible && deleting ? <NoteTrashDialog ids={[deleting.id]} label={deleting.title || noteTimes(deleting)}
      onCancel={() => setDeleting(undefined)} onConfirm={async () => {
        await api.notes.trash(catalogId, noteVersion(deleting))
        refresh()
        setDeleting(undefined)
      }} /> : visible && choices.length > 0 && <Modal title={selectedMarker ? '片段笔记' : '选择笔记'}
      onCancel={() => setChoices([])} size="sm" layout={choices.length > 8 ? 'picker' : 'content'}
      showClose hideActions={!selectedMarker} actions={selectedMarker && <>
        <Button variant="dangerGhost" onClick={() => { setDeleting(selectedMarker); setChoices([]) }}>删除笔记</Button>
        <Button onClick={() => edit(selectedMarker)}>编辑笔记</Button>
      </>}>
      {selectedMarker ? <div className={styles.markerInfo}>
        <strong>{selectedMarker.title || '位置标记'}</strong>
        <NotePlayback note={selectedMarker} catalogId={catalogId} markerSessionId={state?.sessionId} close={() => setChoices([])} />
        {selectedMarker.status !== 'available' && <span>{selectedMarker.status === 'review' ? '位置待确认' : '来源不可用'}</span>}
      </div> : <MarkerChoices catalogId={catalogId} items={choices} select={item => chooseMarker([item], contextMenu)} />}
    </Modal>,
    summary: hits && hits.length > 0 && <Summary key={hits.map(note => note.id).join()}
      label={hits.slice(0, 3).map(note => [note.title || formatNoteTime(note.startMs!), ...note.tags.map(tag => '#' + tag)].join(' ')).join(' · ')} />,
    handles: editingDisc && !busy && bounds && !!state?.duration &&
      <MarkerHandles bounds={bounds} duration={state.duration} range={seekRange} />,
    track: visible && showTrack && !!state.duration && !!markers.data?.length &&
      <PlaybackMarkers catalogId={catalogId} onChoose={chooseMarker} items={markers.data} duration={state.duration} positionMs={Math.round((state.position ?? -1) * 1000)} />,
    dragging: !!drag,
    pointerDown(event: PointerEvent<HTMLInputElement>) {
      if (!event.shiftKey || event.button !== 0 || !state?.duration) return
      const mark = current()
      if (!mark) return
      event.preventDefault()
      mark.startMs = markerTime(event.currentTarget, event.clientX, state.duration)
      setDrag({ mark, endMs: mark.startMs, paused: state.paused, pointer: event.pointerId })
    },
    pointerMove(event: PointerEvent<HTMLInputElement>) {
      if (!drag || event.pointerId !== drag.pointer || !state?.duration) return
      event.preventDefault()
      setDrag({ ...drag, endMs: markerTime(event.currentTarget, event.clientX, state.duration) })
    },
    pointerUp(event: PointerEvent<HTMLInputElement>) {
      if (!drag || !state?.duration || drag.pointer !== event?.pointerId) return false
      setDrag(undefined)
      const a = drag.mark.startMs
      const b = markerTime(event.currentTarget, event.clientX, state.duration)
      if (a !== b) void complete({ draftId: crypto.randomUUID(), shots: [], mark: { ...drag.mark, startMs: Math.min(a, b) }, paused: drag.paused }, Math.max(a, b))
      return true
    },
    cancelDrag() { setDrag(undefined) },
    dismiss() {
      if (drag) { setDrag(undefined); return true }
      if (editing) { if (!busy && !capturing) finish(); return true }
      if (showQueue) { setQueueOpen(false); return true }
      if (panel && !begin) { setPanel(false); return true }
      if (!begin) return false
      if (capturing) { afterCapture.current = { draftId: begin.draftId, end: null }; return true }
      if (begin.shots.length) askCancel(true)
      else setBegin(undefined)
      return true
    },
    shortcut(letter: string) {
      if (letter === 's' && canCapture) { void capture(); return true }
      if (!enabled || capturing && letter !== 'o') return false
      if (letter === 'n') void quick()
      else if (letter === 'i') start()
      else if (letter === 'o' && begin) endSelection()
      else return false
      return true
    },
    panelOpen: visible && !audition && (!!editing || panel || showQueue),
    panel: visible && showQueue && !editing && state.clip
      ? <ClipQueuePanel clip={state.clip} sessionId={state.sessionId} close={() => setQueueOpen(false)} />
      : visible && panel && !editing
      ? <PlaybackNotePanel onEdit={enabled ? edit : undefined} key={state.sessionId} catalogId={catalogId} state={state}
        showTrack={showTrack} showSummary={showSummary} toggleTrack={() => setTrack(!showTrack)} toggleSummary={() => setSummary(!showSummary)}
        resources={resources ?? []} close={() => setPanel(false)} />
      : visible && !audition && editing && editing.mark.sessionId === state.sessionId &&
      <aside className={styles.panel} aria-label="笔记编辑">
        <div className={styles.editorHeader}>
          <strong>编辑笔记</strong>
          <span>{[editing.mark.part && 'CD' + editing.mark.part, bounds?.startMs != null && noteTimes(bounds)]
            .filter(Boolean).join(' · ')}</span>
        </div>
        <VideoNoteEditor onBusyChange={pending => setSaving(current => pending ? editing : current === editing ? undefined : current)}
          audition={editingDisc && !state.clip ? (mode, startMs, endMs) => {
            void play({ mode, catalogId, notes: [], selection: { sessionId: state.sessionId, startMs, endMs } })
          } : undefined}
          storageKey={editing.draftId && editing.shots?.length ? frameDraftKey(catalogId, editing.mark.videoId, editing.draftId) : undefined}
          capture={capture} captureDisabled={!canCapture} capturePending={capturing} addition={addition}
          initialShots={editing.shots}
          onBounds={setBounds} catalogId={catalogId} videoId={editing.mark.videoId} note={editing.note}
          positionMs={!editingDisc ? undefined : state.position == null || state.seeking ? null : positionMs}
          resourceId={editing.range ? editing.mark.resourceId : undefined} initialRange={editing.range}
          onCancel={finish} onSaved={() => { refresh(); finish() }} />
      </aside>,
    actions: visible && <><IconButton label="快速标记" title="快速标记 (N)" icon={<BookmarkPlus size={18} />}
      size="control" disabled={!enabled} onClick={quick} />
      <IconButton label="截图到笔记" title="截图到笔记 (S)" icon={<Camera size={17} />} size="control"
        disabled={!canCapture} onClick={capture} />
      <IconButton label="连续截图到同一笔记" size="control" icon={<Images size={16} />}
        aria-pressed={continuous} tone={continuous ? 'accent' : 'default'} disabled={!enabled || !!begin || capturing || privacyMode.privacyModeEnabled}
        onClick={() => { setRecent(undefined); series(!continuous) }} />
      <IconButton label="设置起点" tone={begin ? 'accent' : 'default'} title="设置起点 (I)" icon={<PanelLeftOpen size={16} />} size="control"
        aria-pressed={!!begin} disabled={!enabled || capturing} onClick={start} />
      <IconButton label="设置终点" title="设置终点 (O)" icon={<PanelRightOpen size={16} />} size="control"
        disabled={!enabled || !begin} onClick={endSelection} />
      <IconButton label="笔记面板" disabled={busy} size="control" icon={<NotebookPen size={17} />}
        tone={!showQueue && (panel || editing) ? 'accent' : 'default'} aria-pressed={!showQueue && (panel || !!editing)}
        onClick={() => { setQueueOpen(false); if (editing) finish(); else setPanel(showQueue || !panel) }} />
      {state.clip?.mode === 'queue' && <IconButton label="播放队列" disabled={!!editing} size="control"
        icon={<ListVideo size={17} />} tone={showQueue ? 'accent' : 'default'} aria-pressed={showQueue}
        onClick={() => { setPanel(false); setQueueOpen(!showQueue) }} />}
    </>,
    notice: drag && selection ? <div className={styles.notice}>选段 {noteTimes(selection)}</div> : visible && begin ? <div className={styles.notice} role="status">已设起点 {description(begin.mark)}
      {begin.shots.length > 0 && <><span className={styles.captured}>
        <ShotImage catalogId={catalogId} shot={begin.shots.at(-1)!} alt="最近截图" /></span>已截图 {begin.shots.length} 张</>}
    </div>
      : visible && recent && recent.mark.sessionId === state.sessionId && !editing ?
      <div className={styles.notice} role="status">
        <span className={styles.captured}><ShotImage catalogId={catalogId} shot={recent.shots.at(-1)!} alt="最近截图" /></span>
        {continuous ? `连续截图 · ${destination?.label ?? description(recent.mark)} · 已截图 ${recent.shots.length} 张` : '已截图 ' + description(recent.mark)}
        {switchTarget || <Button size="sm" variant="ghost" aria-label="更换截图目标" onClick={() => choose(true)}>更换目标</Button>}
        <Button size="sm" disabled={capturing} onClick={() => editCapture(recent)}>编辑截图草稿</Button>
      </div> : visible && continuous && !editing ? <div className={styles.notice} role="status">
        连续截图 · {destination?.label ?? '按 S 开始记录'}{switchTarget}
      </div> : visible && saved && saved.mark.sessionId === state.sessionId && saved.mark.catalogId === catalogId &&
      <div className={styles.notice} role="status">
        已标记 {description(saved.mark)}
        <Button size="sm" onClick={comment}>补写笔记</Button>
        <Button size="sm" variant="ghost" onClick={undo}>撤销</Button>
      </div>
  }
}
