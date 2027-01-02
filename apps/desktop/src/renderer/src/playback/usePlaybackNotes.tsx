import { noteTypeLabel } from '../notes/noteFilters'
import NoteDeleteDialog from '../notes/NoteDeleteDialog'
import { useRememberClip } from '../notes/clipHistory'
import NotePlayback, { usePlayNotes } from '../notes/NotePlayback'
import MarkerChoices, { MarkerContent } from './MarkerChoices'
import type { VideoResourceDetail } from '@shared/videoTypes'
import PlaybackNotePanel, { type NoteView } from './PlaybackNotePanel'
import PlaybackNoteActions from './PlaybackNoteActions'
import PlaybackMarkers, { useDiscMarkers } from './PlaybackMarkers'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import { markerTime } from './MarkerHandles'
import { clipTime, clipTimes } from './playbackTime'
import VideoNoteEditor, { type NoteBounds } from '../notes/VideoNoteEditor'
import type { VideoNote, VideoNoteVersion } from '@shared/videoNotes'
import Modal from '../components/Modal'
import { formatNoteTime, noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import Button from '../components/Button'
import { useToast } from '../components/Toast'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { noteVersion, useNoteRefresh } from '../notes/noteQueries'
import styles from './PlaybackNotes.module.css'

interface Recording {
  mark: Mark
  paused: boolean
}

interface NoteEdit extends Recording {
  note?: VideoNote
  range?: { startMs: number; endMs: number }
}

interface NotePanelState {
  open: boolean
  blocked: boolean
  pendingSeek: boolean
  setOpen(open: boolean): void
}

interface Mark {
  catalogId: string
  sessionId: string
  videoId: number
  resourceId: number
  startMs: number
  part?: number
}

function discPrefix(mark: Mark) {
  return mark.part ? 'CD' + mark.part + ' · ' : ''
}

function description(mark: Mark) {
  return discPrefix(mark) + formatNoteTime(mark.startMs)
}

function useMarkerPreference() {
  const storageKey = 'playback-notes:track'
  const [value, set] = useState(() => {
    try { return localStorage.getItem(storageKey) !== 'false' }
    catch { return true }
  })
  return [value, (next: boolean) => {
    set(next)
    try { localStorage.setItem(storageKey, String(next)) } catch { /* Session-only preference. */ }
  }] as const
}

export function usePlaybackNotes(state: PlaybackSnapshot | null,
  { open: panel, blocked, pendingSeek, setOpen }: NotePanelState, part?: number, resources?: VideoResourceDetail[]) {
  const { session, catalogReadsEnabled } = useDesktopSession()
  const catalogId = session.catalogId
  const toast = useToast()
  const refresh = useNoteRefresh()
  useRememberClip(catalogReadsEnabled ? catalogId : null, state?.clip)
  const [view, setView] = useState<NoteView>({})
  const [keepMarkers, setKeepMarkers] = useMarkerPreference()
  const [deleting, setDeleting] = useState<VideoNote>()
  const play = usePlayNotes()
  const [contextMenu, setContextMenu] = useState(false)
  const [choices, setChoices] = useState<VideoNote[]>([])
  const [saved, setSaved] = useState<{ mark: Mark; ref: VideoNoteVersion }>()
  const [drag, setDrag] = useState<{ mark: Mark; endMs: number; paused: boolean; pointer: number }>()
  const [begin, setBegin] = useState<Recording>()
  const [showFeedback, setShowFeedback] = useState(false)
  const [bounds, setBounds] = useState<NoteBounds>()
  const [editing, setEditing] = useState<NoteEdit & { fromPanel: boolean }>()
  const [saving, setSaving] = useState<typeof editing>()
  const busy = !!editing && saving === editing
  const active = useRef(state?.sessionId)
  active.current = state?.sessionId
  const sequence = useRef(0)
  const editorRequest = useRef(0)
  const supported = !!state && !!catalogId && catalogReadsEnabled && state.presentation !== 'docked' && state.phase !== 'error'
  const visible = supported && !blocked
  const panelVisible = visible && panel && !state.clip?.selection
  const showTrack = visible && (panelVisible || keepMarkers)
  const markers = useDiscMarkers(showTrack ? catalogId : null, state?.target.videoId, state?.target.resourceId)
  const positionMs = Math.round((state?.position ?? -1) * 1000)
  const available = visible && state.position != null && state.resumePosition == null &&
    !state.switchingDisc && !state.seeking && ['playing', 'paused'].includes(state.phase)
  const enabled = available && !editing
  // A pending pause or bookmark read must not reopen a dismissed panel.
  useEffect(() => () => { editorRequest.current++ }, [state?.sessionId, state?.presentation, catalogId, panel, visible])
  useEffect(() => {
    if (!panel) {
      setEditing(undefined)
      setSaved(undefined)
      setView(current => current.detail ? { ...current, detail: undefined } : current)
    }
  }, [panel])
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
        setView({})
        setSaved({ mark, ref })
        setShowFeedback(true)
      }
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }
  useEffect(() => {
    setEditing(undefined)
    setDrag(undefined)
    setChoices([])
    setDeleting(undefined)
    setSaved(undefined)
    setView({})
  }, [state?.sessionId, catalogId])

  useEffect(() => {
    if (begin && (begin.mark.sessionId !== state?.sessionId || begin.mark.resourceId !== state.target.resourceId)) {
      setBegin(undefined)
    }
  }, [begin, state?.sessionId, state?.target.resourceId])

  async function openEditor(draft: NoteEdit, bookmark?: VideoNoteVersion) {
    if (!state) return
    const { mark } = draft
    const request = ++editorRequest.current
    try {
      if (!state.paused) await api.playback.control(mark.sessionId, { kind: 'pause', paused: true })
      const note = bookmark ? await api.notes.get(bookmark.id) : draft.note
      if (request !== editorRequest.current || active.current !== mark.sessionId) return
      if (bookmark && note?.resourceId !== mark.resourceId) throw new Error('原标记已变更，请重新打开')
      if (draft.range) setBegin(undefined)
      setChoices([])
      setSaved(undefined)
      setOpen(true)
      setEditing({ ...draft, note: note ?? undefined, fromPanel: panel })
    } catch (cause) {
      if (request !== editorRequest.current || active.current !== mark.sessionId) return
      toast.show((cause as Error).message, 'error')
      if (bookmark && !state.paused) {
        void api.playback.control(mark.sessionId, { kind: 'pause', paused: false }).catch(() => {})
      }
    }
  }

  function start() {
    const mark = current()
    if (mark && state) {
      setSaved(undefined)
      setView({})
      setBegin({ mark, paused: state.paused })
    }
  }

  function complete(selection = begin, endMs = current()?.startMs) {
    if (!selection || !state || endMs == null || selection.mark.sessionId !== state.sessionId) return
    const { mark } = selection
    if (endMs <= mark.startMs) { toast.show('终点需晚于起点', 'error'); return }
    return openEditor({ ...selection, range: { startMs: mark.startMs, endMs } })
  }

  function finish() {
    if (!editing || editing.mark.sessionId !== active.current) return
    if (!editing.paused) void api.playback.control(editing.mark.sessionId, { kind: 'pause', paused: false })
      .catch(cause => toast.show((cause as Error).message, 'error'))
    setEditing(undefined)
    if (!editing.fromPanel) setOpen(false)
  }

  function edit(note: VideoNote) {
    const mark = current()
    if (!state || !mark || note.videoId !== mark.videoId || note.resourceId !== mark.resourceId || note.startMs == null) return
    return openEditor({ mark: { ...mark, startMs: note.startMs }, note, paused: state.paused })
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
      await api.notes.purge(saved.mark.catalogId, saved.ref)
      setSaved(old => old === saved ? undefined : old)
      refresh()
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }
  const selectedMarker = choices.length === 1 ? choices[0] : undefined
  const audition = state?.clip?.selection
  const pendingStart = visible && state.duration && !audition && !drag && !editing &&
    begin?.mark.sessionId === state.sessionId && begin.mark.resourceId === state.target.resourceId
    ? {
      startMs: begin.mark.startMs,
      prefix: discPrefix(begin.mark),
      setStartMs(startMs: number) {
        setBegin({ ...begin, mark: { ...begin.mark, startMs } })
      }
    } : undefined
  const editingDisc = visible && !audition && editing && editing.mark.sessionId === state.sessionId && editing.mark.resourceId === state.target.resourceId
  const selection = visible && drag
    ? { startMs: Math.min(drag.mark.startMs, drag.endMs), endMs: Math.max(drag.mark.startMs, drag.endMs) }
    : editingDisc && bounds?.startMs != null && bounds.endMs != null && bounds.endMs > bounds.startMs
      ? { startMs: bounds.startMs, endMs: bounds.endMs }
      : undefined
  return {
    selection,
    pendingStart,
    catalogId,
    supported,
    editing: !!editing,
    locked: busy,
    composing: Boolean(drag || editing || begin),
    dialog: visible && deleting ? <NoteDeleteDialog ids={[deleting.id]} kind={noteTypeLabel(deleting)} label={deleting.title || noteTimes(deleting)}
      onCancel={() => setDeleting(undefined)} onConfirm={async () => {
        await api.notes.purge(catalogId, noteVersion(deleting))
        refresh()
        setDeleting(undefined)
      }} /> : visible && choices.length > 0 && <Modal title={selectedMarker ? noteTypeLabel(selectedMarker) : '选择标记'}
      onCancel={() => setChoices([])} size="sm" layout={choices.length > 8 ? 'picker' : 'content'}
      showClose hideActions={!selectedMarker} actions={selectedMarker && <>
        <Button variant="dangerGhost" onClick={() => { setDeleting(selectedMarker); setChoices([]) }}>删除{noteTypeLabel(selectedMarker)}</Button>
        <Button onClick={() => edit(selectedMarker)}>编辑{noteTypeLabel(selectedMarker)}</Button>
      </>}>
      {selectedMarker ? <div className={styles.markerInfo}>
        <MarkerContent item={selectedMarker} details />
        <NotePlayback note={selectedMarker} catalogId={catalogId} markerSessionId={state?.sessionId} close={() => setChoices([])} />
      </div> : <MarkerChoices items={choices} select={item => chooseMarker([item], contextMenu)} />}
    </Modal>,
    handles: editingDisc && !busy && state.duration ? bounds : undefined,
    track: showTrack && !!state.duration && !!markers.data?.length &&
      <PlaybackMarkers onChoose={chooseMarker} items={markers.data} duration={state.duration} positionMs={positionMs} />,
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
      if (view.detail) { setView({ ...view, detail: undefined }); return true }
      if (begin) { setBegin(undefined); return true }
      return false
    },
    shortcut(letter: string) {
      if (!enabled) return false
      if (letter === 'n') void quick()
      else if (letter === 'i' && !pendingSeek) start()
      else if (letter === 'o' && begin && !pendingSeek) void complete()
      else return false
      return true
    },
    panel: panelVisible && <>
      {(!editing || view.detail) && <PlaybackNotePanel hidden={!!editing}
        onEdit={enabled ? edit : undefined} key={state.sessionId} catalogId={catalogId} state={state}
        keepMarkers={keepMarkers} setKeepMarkers={setKeepMarkers}
        part={part} view={view} setView={setView} resources={resources ?? []} close={() => setOpen(false)}>
        <PlaybackNoteActions enabled={enabled && !(begin && pendingSeek)} bookmark={quick} start={start}
          saved={saved && { time: description(saved.mark), undo: () => void undo(),
            comment: () => void openEditor({ mark: saved.mark, paused: state.paused }, saved.ref) }}
          selection={begin && { time: discPrefix(begin.mark) + clipTime(begin.mark.startMs), canEnd: positionMs > begin.mark.startMs,
            cancel: () => setBegin(undefined), end: () => void complete() }} />
      </PlaybackNotePanel>}
      {editing && editing.mark.sessionId === state.sessionId && <>
        <div className={styles.editorHeader}>
          <strong>{bounds?.range ? '编辑片段' : '编辑书签'}</strong>
          <span>{[editing.mark.part && 'CD' + editing.mark.part, bounds?.startMs != null &&
            (bounds.range ? clipTimes({ startMs: bounds.startMs, endMs: bounds.endMs }) : noteTimes(bounds))]
            .filter(Boolean).join(' · ')}</span>
        </div>
        <VideoNoteEditor onBusyChange={pending => setSaving(current => pending ? editing : current === editing ? undefined : current)}
          audition={editingDisc && !state.clip ? (mode, startMs, endMs) => {
            void play({ mode, catalogId, notes: [], selection: { sessionId: state.sessionId, startMs, endMs } })
          } : undefined}
          onBounds={setBounds} catalogId={catalogId} videoId={editing.mark.videoId} note={editing.note}
          positionMs={!editingDisc ? undefined : state.position == null || state.seeking ? null : positionMs}
          resourceId={editing.range ? editing.mark.resourceId : undefined} initialRange={editing.range}
          onCancel={finish} onSaved={() => {
            if (editing.mark.videoId === state.target.videoId && !(view.detail && view.detail.id === editing.note?.id)) {
              setView({ resourceId: editing.mark.resourceId })
            }
            refresh()
            finish()
          }} />
      </>}
    </>,
    notice: drag && selection ? <div className={styles.notice}>选段 {clipTimes(selection)}</div> :
      visible && !editing && !panel && !pendingStart && (
        begin ? <div className={styles.notice} role="status">
          已设起点 {discPrefix(begin.mark)}{clipTime(begin.mark.startMs)} · O 设为终点 · Esc 取消
        </div> : showFeedback && saved && <div className={styles.notice} role="status">已存书签 {description(saved.mark)} · 打开书签面板可添加备注或撤销</div>
      )
  }
}
