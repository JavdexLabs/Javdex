import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import { useQueryClient } from '@tanstack/react-query'
import NoteAssociations from './NoteAssociations'
import ClipCoverField from './ClipCoverField'
import { clipTime } from '../playback/playbackTime'
import { isStructuredError } from '@shared/protocol/errors'
import { parseTimeReference } from '@shared/noteTimeReference'
import { TimeLink, useNoteSource, type ReferenceEdit } from './TimeReference'
import TimeReferenceDialog from './TimeReferenceDialog'
import imageStyles from './NoteAttachments.module.css'
import { FrameViewer, ShotImage } from './NoteAttachments'
import { useTheme } from '../components/ThemeProvider'
import {
  draftPrefix, readDraft, writeDraft, imageMarkup, editorText, inlineFrames, discardFrames, fromSaved, prepareShots, saveAttempt,
  type SaveAttempt, type Attachment
} from './screenshotDrafts'
import type { ClipPlaylistRef } from '@shared/clipPlaylists'
import CollectRange from './CollectRange'
import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { ClockPlus, ImagePlus, LocateFixed, Minus, Plus, RotateCcw } from 'lucide-react'
import { TAG_NAME_MAX } from '@shared/protocol/limits'
import { formatNoteTime, noteTimes, parseNoteTime } from '@shared/videoNoteTime'
import type { VideoResourceDetail } from '@shared/videoTypes'
import IconButton from '../components/IconButton'
import SelectControl from '../components/SelectControl'
import NoteImageDialog from './NoteImageDialog'
import { videoNoteVersionSchema, type VideoNote, type VideoNoteVersion } from '@shared/videoNotes'
import { api } from '../api'
import Button from '../components/Button'
import { EditForm, EditFormField } from '../components/FormPrimitives'
import TextInput from '../components/TextInput'
import MetadataListInput from '../components/MetadataListInput'
import { metadataListValues, type MetadataListDraft } from '../components/metadataListDraft'
import { memo, useCallback, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import ReactMarkdown from 'react-markdown'
import TextArea from '../components/TextArea'
import styles from './VideoNoteEditor.module.css'

export const NoteMarkdown = memo(function NoteMarkdown({ body, catalogId, shots, note, edit, display }: {
  body: string; catalogId?: string; shots?: Attachment[]; note?: VideoNote
  edit?(value: ReferenceEdit): void; display?(index: number): void
}) {
  const [viewer, view] = useState<number>()
  const hidden = useTheme().privacyMode.privacyModeEnabled
  return <div className={styles.markdown}>
    <ReactMarkdown skipHtml urlTransform={url => parseTimeReference(url) || /^attachments\/[0-9a-f-]+\.jpg$/.test(url) ? url : ''} components={{
      p: ({ children }) => <p className={styles.paragraph}>{children}</p>,
      code: ({ children }) => <code className={styles.code}>{children}</code>,
      pre: ({ children }) => <pre className={styles.code}>{children}</pre>,
      h1: ({ children }) => <h4 className={styles.heading}>{children}</h4>,
      h2: ({ children }) => <h5 className={styles.heading}>{children}</h5>,
      h3: ({ children }) => <h6 className={styles.heading}>{children}</h6>,
      img: ({ alt, src }) => {
        const index = shots?.findIndex(item => src === 'attachments/' + item.id + '.jpg') ?? -1
        const shot = shots?.[index]
        if (!shot || !catalogId) return <span className={styles.placeholder}>〔{alt || '图片'}〕</span>
        return hidden ? null : <button className={imageStyles.inline} type="button"
          aria-label={'查看截图 ' + (index + 1)} title={formatNoteTime(shot.origin.timeMs)} onClick={() => view(index)}>
          <ShotImage catalogId={catalogId} shot={shot} alt={alt || shot.caption || '截图'} />
        </button>
      },
      a: ({ children, href, node }) => {
        const value = parseTimeReference(href)
        const from = node?.position?.start.offset
        const to = node?.position?.end.offset
        return value && catalogId ? <TimeLink catalogId={catalogId} value={value}
          edit={edit && from != null && to != null ? sourceLibrary => edit({
            value, label: typeof children === 'string' ? children : '', from, to, sourceLibrary
          }) : undefined}>{children}</TimeLink> :
          <span className={styles.placeholder}>{children}</span>
      }
    }}>{body}</ReactMarkdown>
    {viewer !== undefined && shots && catalogId && <FrameViewer catalogId={catalogId} shots={shots}
      note={note} initial={viewer} close={() => view(undefined)} display={display} />}
  </div>
})

type StepClip = (edge: 'start' | 'end', ms: number) => void

export interface NoteBounds {
  range: boolean
  startMs: number | null
  endMs: number | null
  step: RefObject<StepClip>
  setStart(value: string): void
  setEnd(value: string): void
}

interface Props {
  orphan?: boolean
  initialShots?: Attachment[]
  audition?(mode: 'once' | 'loop', startMs: number, endMs: number): void
  onBusyChange?(busy: boolean): void
  onBounds?(bounds: NoteBounds): void
  catalogId: string
  videoId: number
  note?: VideoNote
  /** Omitted outside playback, null while the player is locating a frame. */
  positionMs?: number | null
  range?: boolean
  initialRange?: { startMs: number; endMs?: number }
  storageKey?: string
  resourceId?: number
  resources?: VideoResourceDetail[]
  onCancel(): void
  onSaved(saved: VideoNoteVersion): void
}

export async function searchNoteTags(search: string) {
  const { items } = await api.notes.tags({ search, limit: 20 })
  return items.map(tag => ({
    key: String(tag.id), name: tag.name, description: `${tag.videoCount} 部影片 · ${tag.noteCount} 个片段`
  }))
}

export function TimeInput({ label, value, change, positionMs, placeholder, boundary }: {
  label: string; value: string; change(time: string): void; positionMs?: number | null; placeholder?: string
  boundary?: { edge: 'start' | 'end'; step: RefObject<StepClip> }
}) {
  const time = parseNoteTime(value)
  const [typed, setTyped] = useState<string>()
  const display = boundary && time != null && typed !== value ? clipTime(time) : value
  function nudge(delta: number) {
    if (time === null) return
    setTyped(undefined)
    const next = Math.max(0, time + delta)
    if (boundary?.step.current) boundary.step.current(boundary.edge, next)
    else change(formatNoteTime(next))
  }
  const fromPlayer = '用当前位置作为' + label
  return <div className={styles.time}>
    <span>{label}</span>
    <div className={styles.stepper}>
      <TextInput aria-label={label} value={display} placeholder={placeholder ?? (label.endsWith('终点') ? '可选' : '00:00')}
        aria-invalid={!!value && time === null} onBlur={() => setTyped(undefined)} onChange={e => {
          if (boundary) setTyped(e.target.value)
          change(e.target.value)
        }} />
      <IconButton label={label + '前移 0.1 秒'} icon={<Minus size={14} />} disabled={!time}
        onClick={() => nudge(-100)} />
      <IconButton label={label + '后移 0.1 秒'} icon={<Plus size={14} />} disabled={time === null}
        onClick={() => nudge(100)} />
    </div>
    {positionMs !== undefined && <Button className={styles.current} size="sm" variant="ghost" aria-label={fromPlayer}
      title={fromPlayer} disabled={positionMs === null} onClick={() => { if (positionMs !== null) change(formatNoteTime(positionMs)) }}>
      <LocateFixed size={14} aria-hidden />当前
    </Button>}
  </div>
}

export default function VideoNoteEditor(props: Props) {
  const client = useQueryClient()
  const { catalogId } = props
  useEffect(() => () => {
    void client.invalidateQueries({ queryKey: ['videoNotes', catalogId, 'drafts'] })
  }, [client, catalogId])
  const key = props.storageKey ?? draftPrefix + JSON.stringify([props.catalogId, props.videoId, props.note?.id, props.resourceId, props.initialRange, !!(props.range || props.initialRange?.endMs != null)])
  return <EditSession key={key} {...props} draftKey={key} />
}

// Keep the conflicting local branch recoverable even if the user closes the window mid-comparison.
function EditSession({ draftKey, ...props }: Props & { draftKey: string }) {
  const [latest, setLatest] = useState<VideoNote>()
  const [revising, revise] = useState(false)
  if (!latest || !revising) return <Editor {...props} key={draftKey} draftKey={draftKey} comparison={latest}
    reedit={value => { setLatest(value); revise(true) }} />
  const key = draftPrefix + JSON.stringify([props.catalogId, latest.videoId, latest.id, null, null, 'revision', latest.revision])
  return <Editor {...props} key={key} draftKey={key} videoId={latest.videoId!} note={latest}
    initialShots={undefined}
    back={() => revise(false)} reedit={setLatest} onSaved={result => {
      try {
        const local = localStorage.getItem(draftKey)
        if (local) {
          const copy = draftPrefix + JSON.stringify([props.catalogId, props.videoId, latest.id, null, null, 'conflict', crypto.randomUUID()])
          localStorage.setItem(copy, local)
          localStorage.removeItem(draftKey)
          localStorage.removeItem(draftKey + ':attempt')
        }
      } catch { /* Leave the original draft untouched if there is no space for a second key. */ }
      props.onSaved(result)
    }} />
}

function Editor({ orphan, initialShots, audition, catalogId, videoId, resourceId, resources, initialRange, range: createRange, positionMs, onBounds, onBusyChange, onCancel, onSaved, draftKey, note: initialNote, back, comparison, reedit }: Props & {
  draftKey: string; back?(): void; comparison?: VideoNote; reedit(note: VideoNote): void
}) {
  const [note] = useState(initialNote)
  const [draft, setDraft] = useState(() => readDraft(draftKey))
  const [ref, setRef] = useState(() => draft?.ref ?? (note && videoNoteVersionSchema.parse({
    id: note.id, revision: note.revision, generation: note.generation
  })))
  const [disc, setDisc] = useState(draft?.disc ?? note?.resourceId ?? resourceId)
  const film = !disc
  const [frames, setFrames] = useState<Attachment[]>(() => {
    if (!film) return []
    return draft ? [...draft.shots, ...draft.removed] : initialShots ?? fromSaved(note)
  })
  const [text, setText] = useState(() => editorText(draft?.body ?? note?.body ?? initialShots?.map(imageMarkup).join('\n\n') ?? '', frames))
  const { body, shots, removed, uses } = useMemo(() => inlineFrames(text, frames), [text, frames])
  const textarea = useRef<HTMLTextAreaElement>(null)
  const caret = useRef<number>()
  const [preview, setPreview] = useState(false)
  useLayoutEffect(() => {
    const position = caret.current
    if (position == null || preview) return
    caret.current = undefined
    textarea.current?.focus()
    textarea.current?.setSelectionRange(position, position)
  }, [text, preview])
  function insert(markup: string) {
    const input = textarea.current
    const from = input?.selectionStart ?? text.length
    const to = input?.selectionEnd ?? from
    caret.current = from + markup.length
    setText(current => current.slice(0, from) + markup + current.slice(to))
    setPreview(false)
  }
  const [pickingImage, pickImage] = useState(false)
  const hidden = useTheme().privacyMode.privacyModeEnabled
  function insertFrame(frame: Attachment) {
    pickImage(false)
    setFrames(current => [...current, frame])
    insert(imageMarkup(frame, frames.length))
  }
  const shotsChanged = film && JSON.stringify(shots) !== JSON.stringify(fromSaved(note))
  const [conflict, setConflict] = useState(!!comparison || !!orphan)
  const [latest, setLatest] = useState<VideoNote | null | undefined>(orphan ? null : comparison)
  const initial = note ?? initialRange
  const firstStart = initial?.startMs == null ? '' : formatNoteTime(initial.startMs)
  const firstEnd = initial?.endMs == null ? '' : formatNoteTime(initial.endMs)
  const source = useNoteSource(catalogId, videoId, disc ?? undefined)
  const [basis, setBasis] = useState(draft?.basis)
  const acceptSource = useCallback(() => {
    if (source.data) {
      const { resourceId, key, offsetMs } = source.data
      setBasis({ resourceId, key, offsetMs })
    }
  }, [source.data])
  useEffect(() => {
    if (basis?.resourceId !== disc) acceptSource()
  }, [acceptSource, basis, disc])
  const changed = !!source.data && basis?.resourceId === disc && !!basis &&
    (basis.key !== source.data.key || basis.offsetMs !== source.data.offsetMs)
  const correction = changed && source.data && basis ? source.data.offsetMs - basis.offsetMs : undefined
  const [start, setStart] = useState(draft?.start ?? firstStart)
  const range = !film && (note ? note.endMs != null : createRange ?? draft?.range ?? !!firstEnd)
  const kind = film ? '笔记' : range ? '片段' : '书签'
  const [cover, setCover] = useState<number | null>(draft ? draft.coverMs ?? null : note?.coverMs ?? null)
  const [endInput, setEnd] = useState(draft?.end ?? firstEnd)
  const end = range ? endInput : ''
  const id = useId()
  const [title, setTitle] = useState(draft?.title ?? note?.title ?? '')
  const [tags, setTags] = useState<MetadataListDraft>(draft?.tags ?? { input: '', values: note?.tags ?? [] })
  const [error, setError] = useState('')
  const [busy, setSaving] = useState(false)
  const feedback = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error || latest !== undefined) feedback.current?.scrollIntoView({ block: 'nearest' })
  }, [error, latest])
  function setBusy(value: boolean) {
    setSaving(value)
    onBusyChange?.(value)
  }
  const [referencing, reference] = useState<ReferenceEdit | 'new'>()
  const [collecting, collect] = useState(false)
  const [storageError, setStorageError] = useState(false)
  const [keepSelection, setKeepSelection] = useState(!!initialRange)
  const dirty = Boolean(keepSelection || shotsChanged || removed.some(shot => shot.draftId) ||
    start !== firstStart || end !== firstEnd || cover !== (note?.coverMs ?? null) ||
    title !== (note?.title ?? '') || body !== (note?.body ?? '') ||
    JSON.stringify(tags.values) !== JSON.stringify(note?.tags ?? []) || tags.input)
  const stored = useRef(!!draft)
  useEffect(() => {
    try {
      if (dirty) writeDraft(draftKey, { ref, start, end, range, coverMs: cover, title, body, tags, disc, shots, removed, basis })
      else if (stored.current) localStorage.removeItem(draftKey)
      stored.current = dirty
      setStorageError(false)
    } catch { setStorageError(true) }
  }, [draftKey, dirty, start, end, range, cover, title, body, tags, disc, ref, shots, removed, basis])

  const pending = useRef<SaveAttempt>()
  function clearAttempt() {
    pending.current = undefined
    try { localStorage.removeItem(draftKey + ':attempt') }
    catch { setStorageError(true) }
  }
  function discard() {
    clearAttempt()
    void discardFrames(catalogId, [...shots, ...removed]).catch(cause => setError(cause.message))
    const saved = film ? fromSaved(note) : []
    setFrames(saved)
    setKeepSelection(false)
    setDraft(undefined)
    setStart(firstStart)
    setCover(note?.coverMs ?? null)
    setEnd(firstEnd)
    setTitle(note?.title ?? '')
    setText(editorText(note?.body ?? '', saved))
    setTags({ input: '', values: note?.tags ?? [] })
    setRef(note && { id: note.id, revision: note.revision, generation: note.generation })
    setConflict(false)
    setLatest(undefined)
    setError('')
    setDisc(note?.resourceId ?? resourceId)
  }
  const values = range ? metadataListValues(tags) : []
  const startMs = parseNoteTime(start)
  const endMs = parseNoteTime(end)
  const step = useRef<StepClip>(null)
  const coverMs = cover != null && startMs != null && endMs != null && cover >= startMs && cover < endMs ? cover : null
  useEffect(() => {
    onBounds?.({ range, startMs, endMs, setStart, setEnd, step })
  }, [range, startMs, endMs, onBounds])
  const suggested = correction
  const offsetButton = !!suggested && (changed || start === firstStart && end === firstEnd) && startMs != null &&
    <Button size="sm" disabled={startMs + suggested < 0 || busy || conflict} onClick={() => {
      acceptSource()
      setStart(formatNoteTime(startMs + suggested))
      if (endMs != null) setEnd(formatNoteTime(endMs + suggested))
      if (coverMs != null) setCover(coverMs + suggested)
    }}>应用偏移 {suggested > 0 ? '+' : ''}{suggested / 1000} 秒</Button>
  const timeValid = startMs !== null && (!range || (endMs !== null && endMs > startMs))
  const showTimeError = !timeValid && Boolean(end || (start && startMs === null))
  const tagTooLong = values.some(tag => tag.length > TAG_NAME_MAX)
  const valid = !changed && !(basis && source.isLoading) && !tagTooLong && (disc ? timeValid : Boolean(title.trim() || body.trim()))
  function saveError(cause: unknown) {
    if (ref && (cause as { code?: string }).code === 'VERSION_CONFLICT') setConflict(true)
    setError((cause as Error).message)
  }
  async function confirmPosition() {
    if (!ref || dirty || busy) return
    setBusy(true)
    try {
      onSaved(await api.notes.update(catalogId, ref, { confirmPosition: true }))
    } catch (cause) {
      saveError(cause)
    } finally { setBusy(false) }
  }

  async function showLatest() {
    if (!note) return
    try { setLatest(await api.notes.get(note.id)) }
    catch (cause) { setError((cause as Error).message) }
  }

  async function save(copy = false, destinations?: ClipPlaylistRef[]) {
    if (busy || !valid) return
    setBusy(true)
    setError('')
    try {
      const time = disc ? { resourceId: disc, startMs: startMs!, ...(endMs === null ? {} : { endMs }) } : {}
      const input = { videoId, ...time, title: film || range ? title.trim() : '', body, tags: values, ...(coverMs != null && { coverMs }) }
      const { operationId: op, playlists } = await saveAttempt(draftKey, { ref, copy, input, shots }, pending, destinations)
      const screenshots = film && (shotsChanged || (copy || !ref) && shots.length) ? await prepareShots(catalogId, shots, op) : undefined
      const result = ref && !copy
        ? await api.notes.update(catalogId, ref, {
          title: input.title, body, tags: values, ...(playlists && { playlists }), ...(screenshots && { screenshots }),
          ...(coverMs !== (note?.coverMs ?? null) && { coverMs }),
          ...(disc && startMs !== note?.startMs ? { startMs: startMs! } : {}),
          ...(disc && endMs !== note?.endMs ? { endMs } : {})
        }, op)
        : await api.notes.create(catalogId, { ...input, ...(playlists && { playlists }), ...(screenshots && { screenshots }) }, op)
      try {
        localStorage.removeItem(draftKey)
        clearAttempt()
        await discardFrames(catalogId, [...shots, ...removed])
      } catch { setStorageError(true) }
      onSaved(result)
    } catch (cause) {
      // Keep uncertain writes replayable. A definitive rejection needs fresh uploads or revisions.
      if (isStructuredError(cause) && (cause.recovery === 'reuploadThenRetry' || cause.code === 'VERSION_CONFLICT' ||
        cause.code === 'INVALID_INPUT' && cause.details?.field === 'uploadId')) {
        clearAttempt()
      }
      saveError(cause)
    } finally {
      setBusy(false)
    }
  }
  const canReuse = !ref && coverMs == null && !title.trim() && !body.trim() && !values.length
  return <fieldset className={styles.form} disabled={busy}>
    <EditForm className={styles.fields}>
      {back && <div className={styles.row}>正在编辑最新版，原草稿留在本机。
        <Button size="sm" onClick={back}>回到本机草稿</Button>
      </div>}
      {changed ? <div className={styles.conflict} role="alert">
        草稿位置待确认，原片或时间基准已变化。请应用偏移或手动核对时间。
        {offsetButton}
        <Button size="sm" onClick={acceptSource}>确认所填时间</Button>
      </div> : note?.status === 'review' && <div className={styles.conflict}>
        资源可能已更换，请核对时间。修改时间保存后将确认新位置。
        {offsetButton}
        <Button size="sm" onClick={confirmPosition} disabled={dirty || busy || conflict}>确认原位置有效</Button>
      </div>}
      {storageError && <span role="alert" className={styles.error}>本机草稿保存失败，请在关闭前保存{kind}。</span>}
      {disc && <div className={styles.timing}>
        <div className={styles.mode}>
          <span>{range ? '选好起点和终点，可单独回放。' : '记住一个位置，方便跳回来。'}</span>
        </div>
        <div className={styles.times}>
          <TimeInput label={range ? '起点' : '位置'} value={start} change={setStart} positionMs={positionMs}
            boundary={range && onBounds ? { edge: 'start', step } : undefined} />
          {range && <TimeInput label="终点" value={end} change={setEnd} positionMs={positionMs} placeholder="输入结束时间"
            boundary={onBounds ? { edge: 'end', step } : undefined} />}
        </div>
        {showTimeError && <small role="alert" className={styles.error}>
          {startMs == null ? '请输入播放时间，例如 02:15。' : '请输入有效的终点，需晚于起点。'}
        </small>}
      </div>}
      {disc && audition && startMs !== null && endMs !== null && endMs > startMs && <div className={styles.row}>
        <Button size="sm" variant="ghost" onClick={() => audition('once', startMs, endMs)}>仅播放此段</Button>
        <Button size="sm" variant="ghost" onClick={() => audition('loop', startMs, endMs)}>循环播放</Button>
      </div>}
      {disc && resources && <EditFormField label="版本与分盘">
        <SelectControl aria-label="版本与分盘" value={disc} onChange={event => {
          setDisc(Number(event.target.value))
          setCover(null)
        }}>
          {groupPlayback(resources).flatMap((version, index) => version.map(row => <option key={row.id} value={row.id}>
            {[playbackTitle(version, index), row.part_number && 'CD' + row.part_number,
              row.quality, row.is_missing && '缺失'].filter(Boolean).join(' · ')}
          </option>))}
        </SelectControl>
      </EditFormField>}
      {disc && range && startMs != null && endMs != null && timeValid && <ClipCoverField catalogId={catalogId}
        videoId={videoId} resourceId={disc} startMs={startMs} endMs={endMs} positionMs={positionMs}
        coverMs={coverMs} change={setCover} />}
      {(film || range) && <EditFormField label="标题" htmlFor={id + '-title'}>
        <TextInput autoFocus id={id + '-title'} aria-label={kind + '标题'} placeholder="可选" value={title}
          onChange={event => setTitle(event.target.value)} />
      </EditFormField>}
      {range && <EditFormField label="标签" htmlFor={id + '-tags'}>
        <MetadataListInput id={id + '-tags'} label="标签" disabled={busy} value={tags} onChange={setTags} search={searchNoteTags} />
        {tagTooLong && <small role="alert" className={styles.error}>每个标签最多 {TAG_NAME_MAX} 个字符。</small>}
      </EditFormField>}
      {film ? <>
        <div className={styles.writing}>
          <div className={styles.toolbar}>
            <span>正文</span>
            <IconButton label="插入时间引用" icon={<ClockPlus size={15} />} onClick={() => reference('new')} />
            <IconButton label="插入图片" icon={<ImagePlus size={15} />} disabled={hidden}
              title={hidden ? '解除防窥后可插入图片' : '插入图片'} onClick={() => pickImage(true)} />
            <SegmentedControl aria-label="Markdown">
              <SegmentedOption selected={!preview} onClick={() => setPreview(false)}>编辑</SegmentedOption>
              <SegmentedOption selected={preview} onClick={() => setPreview(true)}>预览</SegmentedOption>
            </SegmentedControl>
          </div>
          {preview ? <div className={styles.preview} tabIndex={0} role="region" aria-label="正文预览">
            {body.trim() ? <NoteMarkdown body={body} catalogId={catalogId} shots={shots} edit={reference}
              display={index => setFrames(frames.map(frame => ({ ...frame, display: frame.id === shots[index].id })))} />
              : <span className={styles.placeholder}>暂无正文</span>}
          </div> : <TextArea ref={textarea} aria-label="笔记正文" value={text} disabled={busy} rows={4}
            onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest' })}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.key !== 'Backspace' && event.key !== 'Delete') return
              const input = event.currentTarget
              if (input.selectionStart !== input.selectionEnd) return
              const image = uses.find(use => (event.key === 'Backspace' ? use.to : use.from) === input.selectionStart)
              if (image) input.setSelectionRange(image.from, image.to)
            }}
            placeholder="写下笔记，支持 Markdown" onChange={event => setText(event.target.value)} />}
        </div>
        <NoteAssociations catalogId={catalogId} body={body} />
      </> : <EditFormField label="备注" htmlFor={id + '-memo'}>
        <TextArea id={id + '-memo'} aria-label="备注" autoFocus={!range} rows={range ? 3 : 2} value={body}
          placeholder={range ? '可选，记下这段内容值得回看的原因' : '可选，例如「从这里继续看」'}
          onChange={event => setText(event.target.value)} />
      </EditFormField>}
      {error && <div ref={conflict ? undefined : feedback} role="alert" className={styles.error}>{error}</div>}
      {conflict && <div ref={feedback} className={styles.conflict}>
        <div className={styles.row}>
          {note && <Button size="sm" onClick={showLatest}>查看最新版</Button>}
          <Button size="sm" disabled={!valid || (latest === null && shots.some(shot => shot.fromNoteId))} busy={busy} onClick={() => save(true)}>另存为新{kind}</Button>
        </div>
        {latest === null && <span>原{kind}已删除，本机草稿仍可复制或另存。
          {shots.some(shot => shot.fromNoteId) && '原画面已失效，请从正文中删除。本机新插入的画面会保留。'}</span>}
        {latest && <>
          <div className={styles.latest}>
            <span>{[latest.versionLabel, latest.partNumber && 'CD' + latest.partNumber,
              noteTimes(latest)].filter(Boolean).join(' · ')}</span>
            {latest.title && <strong>{latest.title}</strong>}
            {latest.tags.length > 0 && <span>{latest.tags.join(' · ')}</span>}
            {latest.startMs == null ? <NoteMarkdown body={latest.body} shots={fromSaved(latest)} catalogId={catalogId} /> : <span>{latest.body}</span>}
            {latest.videoId && <Button size="sm" onClick={() => reedit(latest)}>按最新版重新编辑</Button>}
          </div>
        </>}
      </div>}
    </EditForm>
    <div className={styles.actions}>
      {dirty && <div className={styles.draft}>
        {!storageError && <span>{draft ? '已恢复本机草稿' : '本机草稿'}</span>}
        <IconButton label="丢弃草稿" icon={<RotateCcw size={14} />} onClick={discard} />
      </div>}
      <Button disabled={busy} onClick={onCancel}>取消</Button>
      {disc && endMs !== null && <Button disabled={!valid || conflict || busy} onClick={() => collect(true)}>
        {canReuse ? '加入清单' : '保存并加入清单'}
      </Button>}
      <Button variant="primary" busy={busy} disabled={!valid || conflict} onClick={() => save()}>保存{kind}</Button>
    </div>
    {film && pickingImage && <NoteImageDialog catalogId={catalogId} videoId={videoId}
      insert={insertFrame} close={() => pickImage(false)} />}
    {film && referencing && <TimeReferenceDialog catalogId={catalogId} videoId={videoId} close={() => reference(undefined)}
      initial={referencing === 'new' ? undefined : referencing}
      insert={markup => {
        if (referencing === 'new') insert(markup)
        else setText(editorText(body.slice(0, referencing.from) + markup + body.slice(referencing.to), frames))
      }} />}
    {collecting && disc && startMs !== null && endMs !== null && <CollectRange catalogId={catalogId} videoId={videoId}
      disc={disc} startMs={startMs} endMs={endMs} canReuse={canReuse} close={() => collect(false)}
      save={async lists => { collect(false); await save(false, lists) }}
      reuse={source => {
        try { localStorage.removeItem(draftKey) } catch { setStorageError(true) }
        onSaved(source)
      }} />}
  </fieldset>
}
