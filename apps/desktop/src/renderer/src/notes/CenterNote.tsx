import { useState, type HTMLAttributes, type ReactNode } from 'react'
import { BookOpen, Bookmark, ImageOff, Play, X } from 'lucide-react'
import { formatNoteTime, noteTimes } from '@shared/videoNoteTime'
import type { VideoNote, VideoNoteVersion } from '@shared/videoNotes'
import { api } from '../api'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import TextInput from '../components/TextInput'
import { useTheme } from '../components/ThemeProvider'
import { useToast } from '../components/Toast'
import { SavedAttachments } from './NoteAttachments'
import { useNoteMotion } from './NoteMotion'
import { usePlayNotes } from './NotePlayback'
import NoteThumbnail from './NoteThumbnail'
import { noteKinds } from './noteFilters'
import { noteVersion, useNoteRefresh } from './noteQueries'
import styles from './CenterNote.module.css'

export interface CenterOptions {
  global?: boolean
  start?(note: VideoNote): void
  pin?(source: { frame: string }): void
  leading?(note: VideoNote, title: string, index: number): ReactNode
  dropTarget?(id: string): HTMLAttributes<HTMLElement>
  mixed: boolean
  updated: boolean
  filterTag?(tag: string): void
}

interface Props {
  catalogId: string
  note: VideoNote
  options: CenterOptions
  grid?: boolean
  index: number
  selected?: boolean
  select?(shift: boolean): void
  selecting: boolean
  onFilm?(note: VideoNote): void
  checkbox: ReactNode
  children: ReactNode
  actions: ReactNode
}

function BookmarkMemo({ catalogId, note, playable, jump }: Pick<Props, 'catalogId' | 'note'> & {
  playable: boolean; jump(): void
}) {
  const [draft, setDraft] = useState<{ ref: VideoNoteVersion; text: string }>()
  const [busy, setBusy] = useState(false)
  const refresh = useNoteRefresh()
  const toast = useToast()
  async function save() {
    if (busy || !draft?.text.trim()) return
    setBusy(true)
    try {
      await api.notes.update(catalogId, draft.ref, { body: draft.text.trim() })
      refresh()
      setDraft(undefined)
      toast.show('已更新书签备注', 'success')
    } catch (error) { toast.show((error as Error).message, 'error') }
    finally { setBusy(false) }
  }
  if (draft) return <div className={styles.write}>
    <TextInput autoFocus placeholder="写一句备注" aria-label="书签备注" value={draft.text} disabled={busy}
      onChange={e => setDraft({ ...draft, text: e.target.value })}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
        if (e.key !== 'Enter' && e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') setDraft(undefined)
        else void save()
      }} />
    <Button size="sm" variant="primary" busy={busy} disabled={!draft.text.trim()} aria-label="保存备注" onClick={save}>保存</Button>
    <IconButton icon={<X size={14} />} label="取消补写" disabled={busy} onClick={() => setDraft(undefined)} />
  </div>
  const memo = [note.title, note.body.trim()].filter(Boolean).join(' · ')
  if (!memo && playable) return <button className={styles.add} type="button"
    onClick={() => setDraft({ ref: noteVersion(note), text: '' })}>添加备注</button>
  return <button type="button" className={styles.headline} disabled={!playable} onClick={jump} title={memo}>
    {memo || '书签'}
  </button>
}

function shortDate(value: string) {
  const time = new Date(value)
  if (Number.isNaN(time.getTime())) return ''
  const day = new Date()
  const clock = time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (day.toDateString() === time.toDateString()) return '今天 ' + clock
  const sameYear = day.getFullYear() === time.getFullYear()
  day.setDate(day.getDate() - 1)
  if (day.toDateString() === time.toDateString()) return '昨天 ' + clock
  return time.toLocaleDateString('zh-CN', { year: sameYear ? undefined : 'numeric', month: 'long', day: 'numeric' })
}

export default function CenterNote({ note, catalogId, options, grid, index, selected, selecting, select, onFilm, checkbox, children, actions }: Props) {
  const { privacyMode } = useTheme()
  const play = usePlayNotes()
  const { startMs, endMs, status, screenshots } = note
  const film = startMs == null
  const clip = endMs != null
  const point = !film && !clip
  const kind = film ? 'film' : clip ? 'range' : 'point'
  const playable = !film && status === 'available'
  const motion = useNoteMotion(catalogId, playable ? note : undefined)
  const source = [note.versionLabel, note.partNumber && 'CD' + note.partNumber].filter(Boolean).join(' · ')
  const name = [note.code, note.videoTitle].filter(Boolean).join(' · ') || '未命名影片'
  const stamp = (options.updated ? note.updatedAt : note.createdAt)
  const times = noteTimes(note)
  const cover = !privacyMode.privacyModeEnabled && (clip || (grid && (point || !!screenshots?.length)))
  const warning = status === 'detached' ? '失去关联'
    : status === 'missing' ? '来源缺失' : status === 'review' ? '位置待确认' : ''
  function start(mode: 'jump' | 'once') {
    if (playable) void play({ catalogId, mode, notes: [noteVersion(note)] })
  }
  const jump = () => start('jump')
  const once = () => options.start ? options.start(note) : start('once')
  const position = !film && <div className={styles.position}>
    <button type="button" {...motion.hover} className={styles.clock} disabled={!playable}
      title={['从起点播放', source, times].filter(Boolean).join(' · ')} aria-label={playable ? '从起点播放' : undefined} onClick={jump}>
      {point && <Play size={11} fill="currentColor" aria-hidden />}{times}
    </button>
    {motion.overlay}
  </div>
  const tags = !!note.tags.length && <div className={styles.tags}>
    {note.tags.map(tag => <button key={tag} type="button" title={'#' + tag} className={styles.tag}
      disabled={!options.filterTag} onClick={() => options.filterTag?.(tag)}>#{tag}</button>)}
  </div>
  const title = note.title || (clip ? note.body.trim().split('\n')[0] || times : !note.body && screenshots?.length
    ? '截图 · ' + formatNoteTime(screenshots[0].origin.timeMs) : '')
  return <article {...options.dropTarget?.(note.id)} onContextMenu={event => {
      if (!clip || selecting) return
      const trigger = event.currentTarget.querySelector<HTMLButtonElement>('[data-clip-tools] button[aria-haspopup="menu"]')
      if (!trigger) return
      event.preventDefault()
      trigger.focus()
      if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click()
    }} onClickCapture={event => {
      if (!select || !clip || !(selecting || event.shiftKey)) return
      const target = event.target as HTMLElement
      if (target.closest('label, input, [data-clip-tools], [role="menu"]')) return
      event.preventDefault()
      event.stopPropagation()
      select(event.shiftKey)
    }} onClick={event => {
      if (clip && playable && !selecting && !(event.target as HTMLElement).closest('button, input, a, label')) once()
    }} data-motion-row="" className={styles.row} data-grid={grid || undefined}
    data-selected={selected || undefined} data-selecting={selecting || undefined} data-cover={cover || undefined}>
    {options.leading && <div className={styles.order}>{options.leading(note, title, index)}</div>}
    {checkbox && <div className={styles.select}>{checkbox}</div>}
    {cover ? <div className={styles.cover}>
      {film ? <SavedAttachments catalogId={catalogId} note={note} mode="cover" /> :
        playable ? <NoteThumbnail key={note.revision} note={note} catalogId={catalogId}
          pin={options.pin && { label: '设为清单封面 ' + title, save: options.pin }}
          playLabel={options.start && '从此段播放'} onPlay={clip ? once : jump} /> :
          <ImageOff size={20} aria-hidden />}
      {clip && startMs != null && <span className={styles.duration}>{formatNoteTime(endMs - startMs)}</span>}
    </div> : !grid && options.mixed && !clip && <span className={styles.symbol}>
      {point ? <Bookmark size={16} aria-hidden /> : <BookOpen size={16} aria-hidden />}
    </span>}
    <div className={styles.content}>
      <div className={styles.heading}>
        {point && !grid && position}
        {point ? <BookmarkMemo note={note} catalogId={catalogId} playable={playable} jump={jump} /> :
          clip ? <button type="button" disabled={!playable} className={styles.headline} onClick={once}
            title={title}>{title}</button> : title && <strong title={title} className={styles.headline}>{title}</strong>}
        {film && !!screenshots?.length && <SavedAttachments mode="count" catalogId={catalogId} note={note} />}
        {warning && <span className={styles.warning}>{warning}</span>}
      </div>
      {(film || (clip && !grid && note.title !== note.body)) && children}
      <div className={styles.meta} data-grid={grid || undefined}>
        {options.mixed && <span className={styles.type}>{noteKinds[kind]}</span>}
        <div className={styles.origin}>
          <button type="button" title={name} className={styles.film} disabled={!note.videoId || !onFilm}
            onClick={() => onFilm?.(note)}>{name}</button>
          {source && <span className={styles.source} title={source}>{source}</span>}
        </div>
        {(clip || grid) && position}
        {!grid && tags}
      </div>
      {grid && tags}
    </div>
    <div className={styles.actions} data-clip-tools="">
      {!grid && stamp && <time className={styles.date} dateTime={stamp}
        title={new Date(stamp).toLocaleString('zh-CN')}>{shortDate(stamp)}</time>}
      {motion.button && <span className={styles.motion}>{motion.button}</span>}
      {actions}
    </div>
  </article>
}
