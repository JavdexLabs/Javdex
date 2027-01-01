import MarkerChoices from './MarkerChoices'
import { useNoteMotion } from '../notes/NoteMotion'
import { useEffect, useMemo, useState, type MouseEvent, type KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { VideoNote } from '@shared/videoNotes'
import { PAGE_SIZE_MAX } from '@shared/protocol/limits'
import { noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import styles from './PlaybackNotes.module.css'

export function useDiscMarkers(catalogId: string | null, videoId?: number, resourceId?: number) {
  const { session, catalogReadsEnabled } = useDesktopSession()
  return useQuery({
    queryKey: ['videoNotes', catalogId, session.generation, 'disc', videoId, resourceId],
    enabled: !!catalogId && !!videoId && !!resourceId && catalogReadsEnabled,
    staleTime: 0, gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const rows = new Map<string, VideoNote>()
      let offset = 0
      while (!signal.aborted) {
        const page = await api.notes.list({ videoId, resourceId, sort: 'position', limit: PAGE_SIZE_MAX, offset })
        for (const note of page.items) {
          if (note.resourceId === resourceId && note.videoId === videoId && note.startMs != null) rows.set(note.id, note)
        }
        offset += page.items.length
        if (offset >= page.total || !page.items.length) break
      }
      return Array.from(rows.values())
    }
  })
}

export function atPosition(note: VideoNote, positionMs: number) {
  return note.startMs != null && positionMs >= note.startMs && positionMs < (note.endMs ?? note.startMs + 1000)
}

type Hover = { items: VideoNote[]; anchor: HTMLButtonElement; left: number }

function MarkerPreview({ hover, catalogId, select }: { hover: Hover; catalogId: string; select(note: VideoNote): void }) {
  const { items, anchor, left } = hover
  const [show, setShow] = useState(false)
  const note = items.length === 1 && items[0].status === 'available' ? items[0] : undefined
  const motion = useNoteMotion(catalogId, note, anchor)
  useEffect(() => {
    if (items.length <= 1) return
    const timer = setTimeout(() => setShow(true), 400)
    return () => clearTimeout(timer)
  }, [items])
  return items.length === 1 ? motion.overlay : show && <div className={styles.markerMenu} style={{ left }}>
    <MarkerChoices items={items} catalogId={catalogId} select={select} />
  </div>
}

export default function PlaybackMarkers({ catalogId, items, duration, positionMs, onChoose }: {
  catalogId: string
  onChoose(items: VideoNote[], context: boolean): void
  items: VideoNote[]; duration: number; positionMs: number
}) {
  const layout = useMemo(() => {
    const lanes = [0, 0, 0]
    const length = duration * 1000
    const points = new Map<number, number>()
    for (const note of items) {
      if (note.endMs == null) points.set(note.startMs!, (points.get(note.startMs!) ?? 0) + 1)
    }
    const seen = new Set<number>()
    const markers = items.filter(note => {
      if (note.endMs != null) return true
      if (seen.has(note.startMs!)) return false
      seen.add(note.startMs!)
      return true
    }).map(note => {
      const start = note.startMs!
      const free = lanes.findIndex(end => end <= start)
      const lane = free < 0 ? 2 : free
      lanes[lane] = Math.max(lanes[lane], note.endMs ?? start + 1)
      const count = note.endMs == null ? points.get(start)! : 1
      const label = [noteTimes(note), count > 1 ? count + ' 条笔记' : note.title || (note.endMs == null && note.body.slice(0, 48)), ...note.tags.map(tag => '#' + tag)].filter(Boolean).join(' · ')
      return { note, label, lane, start: Math.min(100, 100 * start / length),
        width: note.endMs == null ? undefined : 100 * (Math.min(length, note.endMs) - start) / length }
    })
    return { markers, rows: Math.max(1, lanes.filter(end => end > 0).length) }
  }, [items, duration])
  const [hover, setHover] = useState<Hover>()
  useEffect(() => { setHover(undefined) }, [items])
  function candidates(event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>, selected: VideoNote) {
    const rect = event.currentTarget?.parentElement?.getBoundingClientRect()
    const ms = duration * 1000
    const click = rect?.width && 'clientX' in event && event.clientX ? (event.clientX - rect.left) / rect.width * ms : selected.startMs!
    const tolerance = rect?.width ? ms * 3 / rect.width : 0
    return items.filter(note => note === selected || (note.startMs! <= click + tolerance &&
      (note.endMs ?? note.startMs!) >= click - tolerance))
  }
  function pick(event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>, selected: VideoNote, context: boolean) {
    event.preventDefault()
    setHover(undefined)
    onChoose(candidates(event, selected), context)
  }
  const [focused, setFocused] = useState<string>()
  const tabStop = layout.markers.find(marker => marker.note.id === focused) ?? layout.markers[0]
  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    const buttons = event.currentTarget.querySelectorAll(':scope > button')
    const index = Array.prototype.indexOf.call(buttons, event.target)
    if (index < 0) return
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : event.key === 'ArrowLeft' ? Math.max(0, index - 1)
        : event.key === 'ArrowRight' ? Math.min(buttons.length - 1, index + 1) : null
    if (next == null) return
    event.preventDefault()
    event.stopPropagation()
    const target = buttons[next] as HTMLButtonElement
    target.focus({ preventScroll: true })
  }
  return <div className={styles.track} role="group" aria-label="笔记标记轨"
    aria-description="左右方向键选择笔记，Home 和 End 移到首尾，回车播放，Shift + F10 打开预览和操作"
    onPointerLeave={() => setHover(undefined)} onKeyDown={moveFocus}>
    {layout.markers.map(({ note, label, lane, start, width }) =>
      <button type="button" key={note.id} tabIndex={note === tabStop.note ? 0 : -1}
        onPointerEnter={event => {
          if (event.buttons || event.pointerType === 'touch') return
          const rect = event.currentTarget.parentElement!.getBoundingClientRect()
          const left = Math.max(0, Math.min(rect.width - 288, event.clientX - rect.left - 144))
          setHover({ anchor: event.currentTarget, items: candidates(event, note), left })
        }}
        onPointerLeave={event => {
          if (hover?.anchor === event.currentTarget && hover.items.length === 1) setHover(undefined)
        }}
        aria-keyshortcuts="Shift+F10" onKeyDown={event => {
          if (event.key === 'F10' && event.shiftKey) pick(event, note, true)
        }}
        onFocus={() => setFocused(note.id)} onClick={event => pick(event, note, false)}
        onContextMenu={event => pick(event, note, true)} aria-label={label} title={label}
        aria-current={atPosition(note, positionMs) ? 'time' : undefined}
        className={width == null ? styles.point : styles.segment}
        style={width == null ? { left: start + '%' } : {
          left: start + '%', width: Math.max(0, width) + '%', top: lane * 100 / layout.rows + '%', height: 100 / layout.rows + '%'
        }} />)}
    {hover && <MarkerPreview key={hover.items.map(item => item.id).join()} hover={hover} catalogId={catalogId}
      select={item => { setHover(undefined); onChoose([item], false) }} />}
  </div>
}
