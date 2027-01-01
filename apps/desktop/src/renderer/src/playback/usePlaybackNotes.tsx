import NoteTrashDialog from '../notes/NoteTrashDialog'
import { useTheme } from '../components/ThemeProvider'
import { fromFrame, type Attachment } from '../notes/screenshotDrafts'
import ClipQueuePanel from './ClipQueuePanel'
import { useRememberClip } from '../notes/clipHistory'
import NotePlayback, { usePlayNotes } from '../notes/NotePlayback'
import MarkerChoices from './MarkerChoices'
import type { VideoResourceDetail } from '@shared/videoTypes'
import PlaybackNotePanel, { type NoteView } from './PlaybackNotePanel'
import PlaybackNoteActions from './PlaybackNoteActions'
import PlaybackMarkers, { atPosition, useDiscMarkers } from './PlaybackMarkers'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { NotebookPen } from 'lucide-react'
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
  const [view, setView] = useState<NoteView>({ film: false })
  const toggle = useRef<HTMLButtonElement>(null)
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
  const [addition, addFrame] = useState<Attachment>()
  const [showFeedback, setShowFeedback] = useState(false)
  const [capturing, captureBusy] = useState(false)
  const [bounds, setBounds] = useState<NoteBounds>()
  const [editing, setEditing] = useState<Recording & { note?: VideoNote; draftId?: string; range?: { startMs: number; endMs: number } }>()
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
  const timed = !!editing?.range || editing?.note?.resourceId != null
  const canCapture = available && editing?.draftId && !timed && !capturing && !busy && !privacyMode.privacyModeEnabled
  useEffect(() => addFrame(undefined), [editing])
  useEffect(() => {
    if (!showFeedback) return
    if (panel || !visible || begin || editing) {
      setShowFeedback(false)
      return
    }
    const timer = setTimeout(() => setShowFeedback(false), 6000)
    return () => clearTimeout(timer)
  }, [showFeedback, saved, panel, visible, begin, editing])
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
      if (sequence.current === request && active.current === mark.sessionId) {
        setView({ film: false })
        setSaved({ mark, ref })
        setShowFeedback(true)
        setQueueOpen(false)
      }
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }
  useEffect(() => {
    setEditing(undefined)
    setDrag(undefined)
    setChoices([])
    setDeleting(undefined)
    setSaved(undefined)
    setView({ film: false })
  }, [state?.sessionId, catalogId])

  useEffect(() => {
    if (!begin || begin.mark.sessionId === state?.sessionId) return
    const { mark } = begin
    setBegin(undefined)
    const { videoId, resourceId, startMs } = mark
    void api.notes.create(mark.catalogId, { videoId, resourceId, startMs }).then(() => {
      refresh()
      toast.show('已保留起点 ' + description(mark), 'success')
    }, cause => toast.show('起点保存失败 · ' + (cause as Error).message, 'error'))
  }, [begin, state?.sessionId, refresh, toast])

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

  async function capture() {
    if (!canCapture || !editing?.draftId || !state || !catalogId || editing.mark.sessionId !== state.sessionId) return
    captureBusy(true)
    try {
      const frame = await api.playback.captureNote({ catalogId, sessionId: state.sessionId, draftId: editing.draftId })
      if (active.current === state.sessionId) addFrame(fromFrame(frame))
    } catch (cause) { toast.show((cause as Error).message, 'error') }
    finally { captureBusy(false) }
  }

  function start() {
    const mark = current()
    if (mark && state) {
      setQueueOpen(false)
      setSaved(undefined)
      setView({ film: false })
      setBegin({ mark, paused: state.paused })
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

  function closePanel() {
    setQueueOpen(false)
    setSaved(undefined)
    setPanel(false)
    toggle.current?.focus({ preventScroll: true })
  }

  function finish() {
    if (!editing || editing.mark.sessionId !== active.current) return
    if (!editing.paused) void api.playback.control(editing.mark.sessionId, { kind: 'pause', paused: false })
      .catch(cause => toast.show((cause as Error).message, 'error'))
    setEditing(undefined)
  }

  async function edit(note?: VideoNote) {
    const mark = current()
    if (!state || !mark || capturing || (note && note.videoId !== mark.videoId) ||
      (note?.resourceId != null && (note.resourceId !== mark.resourceId || note.startMs == null))) return
    const paused = state.paused
    try {
      if (!paused) await api.playback.control(mark.sessionId, { kind: 'pause', paused: true })
      if (active.current !== mark.sessionId) return
      setEditing({ mark: { ...mark, startMs: note?.startMs ?? mark.startMs }, note, paused,
        draftId: note?.resourceId == null ? crypto.randomUUID() : undefined })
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
  const editingDisc = visible && !audition && editing && timed && editing.mark.sessionId === state.sessionId && editing.mark.resourceId === state.target.resourceId
  const selection = visible && drag
    ? { startMs: Math.min(drag.mark.startMs, drag.endMs), endMs: Math.max(drag.mark.startMs, drag.endMs) }
    : editingDisc && bounds?.startMs != null && bounds.endMs != null && bounds.endMs > bounds.startMs
      ? { startMs: bounds.startMs, endMs: bounds.endMs }
      : undefined
  return {
    selection,
    composing: Boolean(drag || editing || begin || capturing),
    dialog: visible && deleting ? <NoteTrashDialog ids={[deleting.id]} label={deleting.title || noteTimes(deleting)}
      onCancel={() => setDeleting(undefined)} onConfirm={async () => {
        await api.notes.trash(catalogId, noteVersion(deleting))
        refresh()
        setDeleting(undefined)
      }} /> : visible && choices.length > 0 && <Modal title={selectedMarker ? selectedMarker.endMs == null ? '书签' : '片段' : '选择笔记'}
      onCancel={() => setChoices([])} size="sm" layout={choices.length > 8 ? 'picker' : 'content'}
      showClose hideActions={!selectedMarker} actions={selectedMarker && <>
        <Button variant="dangerGhost" onClick={() => { setDeleting(selectedMarker); setChoices([]) }}>删除笔记</Button>
        <Button onClick={() => edit(selectedMarker)}>编辑笔记</Button>
      </>}>
      {selectedMarker ? <div className={styles.markerInfo}>
        <strong>{selectedMarker.title || selectedMarker.body.slice(0, 48) || noteTimes(selectedMarker)}</strong>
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
      if (a !== b) void complete({ mark: { ...drag.mark, startMs: Math.min(a, b) }, paused: drag.paused }, Math.max(a, b))
      return true
    },
    cancelDrag() { setDrag(undefined) },
    dismiss() {
      if (drag) { setDrag(undefined); return true }
      if (editing) { if (!busy && !capturing) finish(); return true }
      if (showQueue) { setQueueOpen(false); return true }
      if (begin) setBegin(undefined)
      else if (panel) closePanel()
      else return false
      return true
    },
    shortcut(letter: string) {
      if (!enabled || capturing) return false
      if (letter === 'n') void quick()
      else if (letter === 'i') start()
      else if (letter === 'o' && begin) void complete()
      else return false
      return true
    },
    panelOpen: visible && !audition && (!!editing || panel),
    panel: visible && showQueue && !editing && state.clip
      ? <ClipQueuePanel clip={state.clip} sessionId={state.sessionId} close={() => setQueueOpen(false)} />
      : visible && panel && !editing && !audition
      ? <PlaybackNotePanel onEdit={enabled && !capturing ? edit : undefined} key={state.sessionId} catalogId={catalogId} state={state}
        showTrack={showTrack} showSummary={showSummary} setTrack={setTrack} setSummary={setSummary}
        part={part} view={view} setView={setView} openQueue={state.clip?.mode === 'queue' ? () => setQueueOpen(true) : undefined}
        resources={resources ?? []} close={closePanel}>
        <PlaybackNoteActions enabled={enabled} bookmark={quick} start={start} writeFilm={() => edit()}
          saved={saved && { time: description(saved.mark), comment: () => void comment(), undo: () => void undo() }}
          selection={begin && { time: description(begin.mark), canEnd: positionMs > begin.mark.startMs,
            cancel: () => setBegin(undefined), end: () => void complete() }} />
      </PlaybackNotePanel>
      : visible && !audition && editing && editing.mark.sessionId === state.sessionId &&
      <aside className={styles.panel} aria-label="笔记编辑">
        <div className={styles.editorHeader}>
          <strong>{!timed ? '全片感想' : bounds?.range ? '编辑片段' : '编辑书签'}</strong>
          <span>{timed ? [editing.mark.part && 'CD' + editing.mark.part, bounds?.startMs != null && noteTimes(bounds)]
            .filter(Boolean).join(' · ') : '不关联播放时间'}</span>
        </div>
        <VideoNoteEditor onBusyChange={pending => setSaving(current => pending ? editing : current === editing ? undefined : current)}
          audition={editingDisc && !state.clip ? (mode, startMs, endMs) => {
            void play({ mode, catalogId, notes: [], selection: { sessionId: state.sessionId, startMs, endMs } })
          } : undefined}
          capture={timed ? undefined : capture} captureDisabled={!canCapture} capturePending={capturing} addition={addition}
          playerResourceId={state.target.resourceId}
          onBounds={setBounds} catalogId={catalogId} videoId={editing.mark.videoId} note={editing.note}
          positionMs={timed && !editingDisc ? undefined : state.position == null || state.seeking ? null : positionMs}
          resourceId={editing.range ? editing.mark.resourceId : undefined} initialRange={editing.range}
          onCancel={finish} onSaved={() => {
            if (editing.mark.videoId === state.target.videoId) {
              setView(timed ? { film: false, resourceId: editing.mark.resourceId } : { film: true })
            }
            refresh()
            finish()
          }} />
      </aside>,
    actions: visible && <IconButton ref={toggle} label="笔记面板" disabled={busy || !!audition || !!editing && capturing} size="control"
      icon={<NotebookPen size={17} />} tone={!audition && (panel || editing) ? 'accent' : 'default'}
      aria-expanded={!audition && (panel || !!editing)} aria-pressed={!audition && (panel || !!editing)}
      onClick={() => {
        if (editing) finish()
        if (panel || editing) closePanel()
        else setPanel(true)
      }} />,
    notice: drag && selection ? <div className={styles.notice}>选段 {noteTimes(selection)}</div> :
      visible && !editing && (!panel || showQueue) && (
        begin ? <div className={styles.notice} role="status">
          已设起点 {description(begin.mark)} · O 设为终点 · Esc 取消
        </div> : showFeedback && saved && <div className={styles.notice} role="status">已存书签 {description(saved.mark)} · 打开笔记面板可添加备注或撤销</div>
      )
  }
}
