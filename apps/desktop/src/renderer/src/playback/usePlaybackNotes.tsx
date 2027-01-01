import NotePlayback, { usePlayNotes } from '../notes/NotePlayback'
import MarkerChoices from './MarkerChoices'
import type { VideoResourceDetail } from '@shared/videoTypes'
import PlaybackNotePanel from './PlaybackNotePanel'
import PlaybackMarkers, { atPosition, useDiscMarkers } from './PlaybackMarkers'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { NotebookPen, BookmarkPlus, PanelLeftOpen, PanelRightOpen } from 'lucide-react'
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
  const [panel, setPanel] = useNotePreference('panel', false)
  const [showTrack, setTrack] = useNotePreference('track', true)
  const [showSummary, setSummary] = useNotePreference('summary', false)
  const [deleting, setDeleting] = useState<VideoNote>()
  const play = usePlayNotes()
  const [contextMenu, setContextMenu] = useState(false)
  const [choices, setChoices] = useState<VideoNote[]>([])
  const [saved, setSaved] = useState<{ mark: Mark; ref: VideoNoteVersion }>()
  const [drag, setDrag] = useState<{ mark: Mark; endMs: number; paused: boolean; pointer: number }>()
  const [begin, setBegin] = useState<{ mark: Mark; paused: boolean }>()
  const [bounds, setBounds] = useState<NoteBounds>()
  const [editing, setEditing] = useState<{ mark: Mark; note?: VideoNote; paused: boolean; range?: { startMs: number; endMs: number } }>()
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
  const enabled = visible && !editing && state.position != null && state.resumePosition == null &&
    !state.switchingDisc && !state.seeking && ['playing', 'paused'].includes(state.phase)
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

  function start() {
    const mark = current()
    if (mark && state) setBegin({ mark, paused: state.paused })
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
      void play({ catalogId, mode: 'jump', notes: [noteVersion(items[0])] })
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
  const editingDisc = visible && editing && editing.mark.sessionId === state.sessionId && editing.mark.resourceId === state.target.resourceId
  const selection = visible && drag
    ? { startMs: Math.min(drag.mark.startMs, drag.endMs), endMs: Math.max(drag.mark.startMs, drag.endMs) }
    : editingDisc && bounds?.startMs != null && bounds.endMs != null && bounds.endMs > bounds.startMs
      ? { startMs: bounds.startMs, endMs: bounds.endMs }
      : undefined
  return {
    selection,
    dialog: visible && deleting ? <Modal title="删除笔记" danger confirmText="移入回收站"
      onCancel={() => setDeleting(undefined)} onConfirm={async () => {
        await api.notes.trash(catalogId, noteVersion(deleting))
        refresh()
        setDeleting(undefined)
      }}>
      「{deleting.title || noteTimes(deleting)}」将移入共享回收站，30 天内可以恢复。
    </Modal> : visible && choices.length > 0 && <Modal title={selectedMarker ? '片段笔记' : '选择笔记'}
      onCancel={() => setChoices([])} size="sm" layout={choices.length > 8 ? 'picker' : 'content'}
      showClose hideActions={!selectedMarker} actions={selectedMarker && <>
        <Button variant="dangerGhost" onClick={() => { setDeleting(selectedMarker); setChoices([]) }}>删除笔记</Button>
        <Button onClick={() => edit(selectedMarker)}>编辑笔记</Button>
      </>}>
      {selectedMarker ? <div className={styles.markerInfo}>
        <strong>{selectedMarker.title || '位置标记'}</strong>
        <NotePlayback note={selectedMarker} catalogId={catalogId} close={() => setChoices([])} />
        {selectedMarker.status !== 'available' && <span>{selectedMarker.status === 'review' ? '位置待确认' : '来源不可用'}</span>}
      </div> : <MarkerChoices items={choices} select={item => chooseMarker([item], contextMenu)} />}
    </Modal>,
    summary: hits && hits.length > 0 && <Summary key={hits.map(note => note.id).join()}
      label={hits.slice(0, 3).map(note => [note.title || formatNoteTime(note.startMs!), ...note.tags.map(tag => '#' + tag)].join(' ')).join(' · ')} />,
    handles: editingDisc && !busy && bounds && !!state?.duration &&
      <MarkerHandles bounds={bounds} duration={state.duration} range={seekRange} />,
    track: visible && showTrack && !!state.duration && !!markers.data?.length &&
      <PlaybackMarkers onChoose={chooseMarker} items={markers.data} duration={state.duration} positionMs={Math.round((state.position ?? -1) * 1000)} />,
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
      if (editing) { if (!busy) finish(); return true }
      if (panel && !begin) { setPanel(false); return true }
      if (!begin) return false
      setBegin(undefined)
      return true
    },
    shortcut(letter: string) {
      if (!enabled) return false
      if (letter === 'n') void quick()
      else if (letter === 'i') start()
      else if (letter === 'o' && begin) void complete()
      else return false
      return true
    },
    panelOpen: visible && (!!editing || panel),
    panel: visible && panel && !editing
      ? <PlaybackNotePanel onEdit={enabled ? edit : undefined} key={state.sessionId} catalogId={catalogId} state={state}
        showTrack={showTrack} showSummary={showSummary} toggleTrack={() => setTrack(!showTrack)} toggleSummary={() => setSummary(!showSummary)}
        resources={resources ?? []} close={() => setPanel(false)} />
      : visible && editing && editing.mark.sessionId === state.sessionId &&
      <aside className={styles.panel} aria-label="笔记编辑">
        <div className={styles.editorHeader}>
          <strong>编辑笔记</strong>
          <span>{[editing.mark.part && 'CD' + editing.mark.part, bounds?.startMs != null && noteTimes(bounds)]
            .filter(Boolean).join(' · ')}</span>
        </div>
        <VideoNoteEditor onBusyChange={pending => setSaving(current => pending ? editing : current === editing ? undefined : current)}
          onBounds={setBounds} catalogId={catalogId} videoId={editing.mark.videoId} note={editing.note}
          positionMs={state.position == null || state.seeking ? null : Math.round(state.position * 1000)}
          resourceId={editing.range ? editing.mark.resourceId : undefined} initialRange={editing.range}
          onCancel={finish} onSaved={() => { refresh(); finish() }} />
      </aside>,
    actions: visible && <><IconButton label="快速标记" title="快速标记 (N)" icon={<BookmarkPlus size={18} />}
      size="control" disabled={!enabled} onClick={quick} />
      <IconButton label="设置起点" tone={begin ? 'accent' : 'default'} title="设置起点 (I)" icon={<PanelLeftOpen size={16} />} size="control"
        aria-pressed={!!begin} disabled={!enabled} onClick={start} />
      <IconButton label="设置终点" title="设置终点 (O)" icon={<PanelRightOpen size={16} />} size="control"
        disabled={!enabled || !begin} onClick={() => complete()} />
      <IconButton label="笔记面板" disabled={busy} size="control" icon={<NotebookPen size={17} />}
        tone={panel || editing ? 'accent' : 'default'} aria-pressed={panel || !!editing}
        onClick={() => editing ? finish() : setPanel(!panel)} />
    </>,
    notice: drag && selection ? <div className={styles.notice}>选段 {noteTimes(selection)}</div> : visible && begin ? <div className={styles.notice} role="status">已设起点 {description(begin.mark)}</div>
      : visible && saved && saved.mark.sessionId === state.sessionId && saved.mark.catalogId === catalogId &&
      <div className={styles.notice} role="status">
        已标记 {description(saved.mark)}
        <Button size="sm" onClick={comment}>补写笔记</Button>
        <Button size="sm" variant="ghost" onClick={undo}>撤销</Button>
      </div>
  }
}
