import NoteAssociations from './NoteAssociations'
import { isStructuredError } from '@shared/protocol/errors'
import { parseTimeReference } from '@shared/noteTimeReference'
import { TimeLink, useNoteSource, type ReferenceEdit } from './TimeReference'
import TimeReferenceDialog from './TimeReferenceDialog'
import imageStyles from './NoteAttachments.module.css'
import NoteAttachments, { AttachmentPicker, ShotImage } from './NoteAttachments'
import {
  draftPrefix, readDraft, writeDraft, imageMarkup, discardFrames, fromSaved, prepareShots, saveAttempt,
  type SaveAttempt, type Attachment
} from './screenshotDrafts'
import type { ClipPlaylistRef } from '@shared/clipPlaylists'
import CollectRange from './CollectRange'
import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { z } from 'zod'
import { Camera, ClockPlus, ImagePlus, LocateFixed, Minus, Plus, RotateCcw } from 'lucide-react'
import { TAG_NAME_MAX } from '@shared/protocol/limits'
import { formatNoteTime, noteTimes, parseNoteTime } from '@shared/videoNoteTime'
import type { VideoResourceDetail } from '@shared/videoTypes'
import IconButton from '../components/IconButton'
import SelectControl from '../components/SelectControl'
import { videoNoteVersionSchema, type VideoNote, type VideoNoteVersion } from '@shared/videoNotes'
import { api } from '../api'
import Button from '../components/Button'
import { EditForm, EditFormField } from '../components/FormPrimitives'
import TextInput from '../components/TextInput'
import MetadataListInput from '../components/MetadataListInput'
import { metadataListValues, type MetadataListDraft } from '../components/metadataListDraft'
import { memo, useCallback, useEffect, useLayoutEffect, useId, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import TextArea from '../components/TextArea'
import styles from './VideoNoteEditor.module.css'

export const NoteMarkdown = memo(function NoteMarkdown({ body, catalogId, shots, edit }: {
  body: string; catalogId?: string; shots?: Attachment[]; edit?(value: ReferenceEdit): void
}) {
  return <div className={styles.markdown}>
    <ReactMarkdown skipHtml urlTransform={url => parseTimeReference(url) || /^attachments\/[0-9a-f-]+\.jpg$/.test(url) ? url : ''} components={{
      p: ({ children }) => <p className={styles.paragraph}>{children}</p>,
      code: ({ children }) => <code className={styles.code}>{children}</code>,
      pre: ({ children }) => <pre className={styles.code}>{children}</pre>,
      h1: ({ children }) => <h4 className={styles.heading}>{children}</h4>,
      h2: ({ children }) => <h5 className={styles.heading}>{children}</h5>,
      h3: ({ children }) => <h6 className={styles.heading}>{children}</h6>,
      img: ({ alt, src }) => {
        const shot = shots?.find(item => src === 'attachments/' + item.id + '.jpg')
        return shot && catalogId ? <span className={imageStyles.inline}>
          <ShotImage catalogId={catalogId} shot={shot} alt={shot.caption || alt || '截图'} />
        </span> : <span className={styles.placeholder}>〔{alt || '图片'}〕</span>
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
  </div>
})

export interface NoteBounds {
  startMs: number | null
  endMs: number | null
  setStart(value: string): void
  setEnd(value: string): void
}

interface Props {
  capture?(): void
  captureDisabled?: boolean
  capturePending?: boolean
  addition?: Attachment
  initialShots?: Attachment[]
  audition?(mode: 'once' | 'loop', startMs: number, endMs: number): void
  onBusyChange?(busy: boolean): void
  onBounds?(bounds: NoteBounds): void
  catalogId: string
  videoId: number
  note?: VideoNote
  /** Omitted outside playback, null while the player is locating a frame. */
  positionMs?: number | null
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
    key: String(tag.id), name: tag.name, description: `${tag.videoCount} 部影片 · ${tag.noteCount} 条笔记`
  }))
}

export function TimeInput({ label, value, change, positionMs }: {
  label: string; value: string; change(time: string): void; positionMs?: number | null
}) {
  const time = parseNoteTime(value)
  const fromPlayer = '用当前位置作为' + label
  return <div className={styles.time}>
    <span>{label}</span>
    <div className={styles.stepper}>
      <TextInput aria-label={label} value={value} placeholder={label.endsWith('终点') ? '留空为时间点' : '00:00'}
        aria-invalid={!!value && time === null} onChange={e => change(e.target.value)} />
      <IconButton label={label + '前移 0.1 秒'} icon={<Minus size={14} />} disabled={!time}
        onClick={() => change(formatNoteTime(Math.max(0, time! - 100)))} />
      <IconButton label={label + '后移 0.1 秒'} icon={<Plus size={14} />} disabled={time === null}
        onClick={() => change(formatNoteTime(time! + 100))} />
    </div>
    {positionMs !== undefined && <Button className={styles.current} size="sm" variant="ghost" aria-label={fromPlayer}
      title={fromPlayer} disabled={positionMs === null} onClick={() => { if (positionMs !== null) change(formatNoteTime(positionMs)) }}>
      <LocateFixed size={14} aria-hidden />当前
    </Button>}
  </div>
}

export function unfinishedClips(catalogId: string, videoId: number, resources: VideoResourceDetail[]) {
  const prefix = draftPrefix + JSON.stringify([catalogId, videoId, null]).slice(0, -1) + ','
  const keyFields = z.tuple([z.string(), z.number(), z.null(), z.int().positive(),
    z.object({ startMs: z.int(), endMs: z.int() }).nullable()])
  const items = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(prefix)) continue
      const draft = readDraft(key)
      const resource = resources.find(row => row.id === draft?.disc)
      if (!draft || draft.ref || !resource) continue
      const fields = keyFields.safeParse(JSON.parse(key.slice(draftPrefix.length))).data
      if (!fields) continue
      const version = resource.part_number ? 'CD' + resource.part_number : resource.version_label || resource.display_name
      items.push({ key, resourceId: fields[3], initialRange: fields[4] ?? undefined,
        label: ['恢复草稿', version, [draft.start, draft.end].filter(Boolean).join('–'), draft.title].filter(Boolean).join(' · ') })
    }
  } catch { /* Storage can be disabled on this device. */ }
  return items
}

export default function VideoNoteEditor(props: Props) {
  const key = props.storageKey ?? draftPrefix + JSON.stringify([props.catalogId, props.videoId, props.note?.id, props.resourceId, props.initialRange])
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

function Editor({ capture, captureDisabled, capturePending, addition, initialShots, audition, catalogId, videoId, resourceId, resources, initialRange, positionMs, onBounds, onBusyChange, onCancel, onSaved, draftKey, note: initialNote, back, comparison, reedit }: Props & {
  draftKey: string; back?(): void; comparison?: VideoNote; reedit(note: VideoNote): void
}) {
  const [note] = useState(initialNote)
  const [draft, setDraft] = useState(() => readDraft(draftKey))
  const [ref, setRef] = useState(() => draft?.ref ?? (note && videoNoteVersionSchema.parse({
    id: note.id, revision: note.revision, generation: note.generation
  })))
  const [shots, setShots] = useState<Attachment[]>(() => draft?.shots ?? initialShots ?? fromSaved(note))
  const lastFrame = useRef(addition)
  useLayoutEffect(() => {
    if (addition && lastFrame.current !== addition) {
      lastFrame.current = addition
      setShots(previous => previous.some(item => item.id === addition.id) ? previous : [...previous, addition])
    }
  }, [addition])
  const [attachmentSession, resetAttachments] = useState(0)
  const [removed, setRemoved] = useState<Attachment[]>(draft?.removed ?? [])
  const textarea = useRef<HTMLTextAreaElement>(null)
  function insert(text: string) {
    const input = textarea.current
    const from = input?.selectionStart ?? body.length
    const to = input?.selectionEnd ?? from
    setBody(body.slice(0, from) + text + body.slice(to))
    setPreview(false)
    requestAnimationFrame(() => {
      textarea.current?.focus()
      textarea.current?.setSelectionRange(from + text.length, from + text.length)
    })
  }
  const shotsChanged = JSON.stringify(shots) !== JSON.stringify(fromSaved(note))
  const [conflict, setConflict] = useState(!!comparison)
  const [latest, setLatest] = useState<VideoNote | null | undefined>(comparison)
  const initial = note ?? initialRange
  const firstStart = initial?.startMs == null ? '' : formatNoteTime(initial.startMs)
  const firstEnd = initial?.endMs == null ? '' : formatNoteTime(initial.endMs)
  const [disc, setDisc] = useState(draft?.disc ?? note?.resourceId ?? resourceId)
  const source = useNoteSource(catalogId, videoId, disc ?? undefined)
  const [basis, setBasis] = useState(() => {
    if (draft) return draft.basis
    const origin = !note && initialShots?.[0]?.origin
    if (origin && origin.resourceId === disc) {
      const { resourceId, key, offsetMs } = origin
      return { resourceId, key, offsetMs }
    }
    return undefined
  })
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
  const [end, setEnd] = useState(draft?.end ?? firstEnd)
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
  const [picking, pick] = useState(false)
  const [referencing, reference] = useState<ReferenceEdit | 'new'>()
  const [collecting, collect] = useState(false)
  const [preview, setPreview] = useState(false)
  const [body, setBody] = useState(draft?.body ?? note?.body ?? '')
  const [storageError, setStorageError] = useState(false)
  const [keepSelection, setKeepSelection] = useState(!!initialRange)
  const dirty = Boolean(keepSelection || shotsChanged || removed.some(shot => shot.draftId) ||
    start !== firstStart || end !== firstEnd || title !== (note?.title ?? '') || body !== (note?.body ?? '') ||
    JSON.stringify(tags.values) !== JSON.stringify(note?.tags ?? []) || tags.input)
  const stored = useRef(!!draft)
  useEffect(() => {
    try {
      if (dirty) writeDraft(draftKey, { ref, start, end, title, body, tags, disc, shots, removed, basis })
      else if (stored.current) localStorage.removeItem(draftKey)
      stored.current = dirty
      setStorageError(false)
    } catch { setStorageError(true) }
  }, [draftKey, dirty, start, end, title, body, tags, disc, ref, shots, removed, basis])

  const pending = useRef<SaveAttempt>()
  function clearAttempt() {
    pending.current = undefined
    try { localStorage.removeItem(draftKey + ':attempt') }
    catch { setStorageError(true) }
  }
  function discard() {
    clearAttempt()
    void discardFrames(catalogId, [...shots, ...removed]).catch(cause => setError(cause.message))
    resetAttachments(value => value + 1)
    setRemoved([])
    setShots(fromSaved(note))
    setKeepSelection(false)
    setDraft(undefined)
    setStart(firstStart)
    setEnd(firstEnd)
    setTitle(note?.title ?? '')
    setBody(note?.body ?? '')
    setTags({ input: '', values: note?.tags ?? [] })
    setRef(note && { id: note.id, revision: note.revision, generation: note.generation })
    setConflict(false)
    setLatest(undefined)
    setError('')
    setDisc(note?.resourceId ?? resourceId)
  }
  const values = metadataListValues(tags)
  const startMs = parseNoteTime(start)
  const endMs = parseNoteTime(end)
  useEffect(() => {
    onBounds?.({ startMs, endMs, setStart, setEnd })
  }, [startMs, endMs, onBounds])
  const suggested = changed ? correction : note?.reviewOffsetMs
  const offsetButton = !!suggested && (changed || start === firstStart && end === firstEnd) && startMs != null &&
    <Button size="sm" disabled={startMs + suggested < 0 || busy || conflict} onClick={() => {
      acceptSource()
      setStart(formatNoteTime(startMs + suggested))
      if (endMs != null) setEnd(formatNoteTime(endMs + suggested))
    }}>应用偏移 {suggested > 0 ? '+' : ''}{suggested / 1000} 秒</Button>
  const timeValid = startMs !== null && (!end.trim() || (endMs !== null && endMs > startMs))
  const tagTooLong = values.some(tag => tag.length > TAG_NAME_MAX)
  const valid = !changed && !(basis && source.isLoading) && !tagTooLong && (disc ? timeValid : Boolean(title.trim() || body.trim() || values.length || shots.length))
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
    if (busy || capturePending || !valid) return
    setBusy(true)
    setError('')
    try {
      const time = disc ? { resourceId: disc, startMs: startMs!, ...(endMs === null ? {} : { endMs }) } : {}
      const input = { videoId, ...time, title: title.trim(), body, tags: values }
      const { operationId: op, playlists } = await saveAttempt(draftKey, { ref, copy, input, shots }, pending, destinations)
      const screenshots = shotsChanged || (copy || !ref) && shots.length ? await prepareShots(catalogId, shots, op) : undefined
      const result = ref && !copy
        ? await api.notes.update(catalogId, ref, {
          title: input.title, body, tags: values, ...(playlists && { playlists }), ...(screenshots && { screenshots }),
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
  const canReuse = !ref && !shots.length && !title.trim() && !body.trim() && !values.length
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
      {storageError && <span role="alert" className={styles.error}>本机草稿保存失败，请在关闭前保存笔记。</span>}
      <EditFormField label="标题" htmlFor={id + '-title'}>
        <TextInput autoFocus id={id + '-title'} aria-label="笔记标题" placeholder="可选" value={title}
          onChange={event => setTitle(event.target.value)} />
      </EditFormField>
      <div className={styles.writing}>
        <div className={styles.toolbar}>
          <span>正文</span>
          <IconButton label="插入时间引用" icon={<ClockPlus size={15} />} onClick={() => reference('new')} />
          {capture && <IconButton label="截取当前画面" icon={<Camera size={15} />}
            disabled={captureDisabled} onClick={capture} />}
          <IconButton label="插入附件" icon={<ImagePlus size={15} />} disabled={!shots.length} onClick={() => pick(true)} />
          <SegmentedControl aria-label="Markdown">
            <SegmentedOption selected={!preview} onClick={() => setPreview(false)}>编辑</SegmentedOption>
            <SegmentedOption selected={preview} onClick={() => setPreview(true)}>预览</SegmentedOption>
          </SegmentedControl>
        </div>
        {preview ? <div className={styles.preview} tabIndex={0} role="region" aria-label="正文预览">
          {body.trim() ? <NoteMarkdown body={body} catalogId={catalogId} shots={shots} edit={reference} /> : <span className={styles.placeholder}>暂无正文</span>}
        </div> : <TextArea ref={textarea} aria-label="笔记正文" value={body} disabled={busy} rows={4}
          onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest' })}
          placeholder="写下感想，支持 Markdown" onChange={event => setBody(event.target.value)} />}
      </div>
      <NoteAttachments key={attachmentSession} videoId={videoId} catalogId={catalogId} shots={shots} setShots={setShots} body={body} setBody={setBody}
        remove={shot => setRemoved(current => [...current, shot])} insert={shot => insert(imageMarkup(shot))} />
      <EditFormField label="标签" htmlFor={id + '-tags'}>
        <MetadataListInput id={id + '-tags'} label="标签" disabled={busy} value={tags} onChange={setTags} search={searchNoteTags} />
        {tagTooLong && <small role="alert" className={styles.error}>每个标签最多 {TAG_NAME_MAX} 个字符。</small>}
      </EditFormField>
      {disc && <div className={styles.times}>
        <TimeInput label="起点" value={start} change={setStart} positionMs={positionMs} />
        <TimeInput label="终点" value={end} change={setEnd} positionMs={positionMs} />
      </div>}
      {disc && audition && startMs !== null && endMs !== null && endMs > startMs && <div className={styles.row}>
        <Button size="sm" variant="ghost" onClick={() => audition('once', startMs, endMs)}>仅播放此段</Button>
        <Button size="sm" variant="ghost" onClick={() => audition('loop', startMs, endMs)}>循环播放</Button>
      </div>}
      {disc && (start || end) && !timeValid && <small className={styles.error}>请输入有效起点，终点需晚于起点。</small>}
      {disc && resources && <EditFormField label="版本与分盘">
        <SelectControl aria-label="版本与分盘" value={disc} onChange={event => setDisc(Number(event.target.value))}>
          {groupPlayback(resources).flatMap((version, index) => version.map(row => <option key={row.id} value={row.id}>
            {[playbackTitle(version, index), row.part_number && 'CD' + row.part_number,
              row.quality, row.is_missing && '缺失'].filter(Boolean).join(' · ')}
          </option>))}
        </SelectControl>
      </EditFormField>}
      <NoteAssociations catalogId={catalogId} noteId={note?.id} body={body} shots={shots} />
      {error && <div ref={conflict ? undefined : feedback} role="alert" className={styles.error}>{error}</div>}
      {conflict && <div ref={feedback} className={styles.conflict}>
        <div className={styles.row}>
          <Button size="sm" onClick={showLatest}>查看最新版</Button>
          <Button size="sm" disabled={!valid} busy={busy} onClick={() => save(true)}>另存为新笔记</Button>
        </div>
        {latest === null && <span>原笔记已删除</span>}
        {latest && <>
          <div className={styles.latest}>
            <span>{[latest.deletedAt && '已移入回收站', latest.versionLabel, latest.partNumber && 'CD' + latest.partNumber,
              noteTimes(latest)].filter(Boolean).join(' · ')}</span>
            {latest.title && <strong>{latest.title}</strong>}
            {latest.tags.length > 0 && <span>{latest.tags.join(' · ')}</span>}
            <NoteMarkdown body={latest.body} shots={latest.screenshots} catalogId={catalogId} />
            {!!latest.screenshots?.length && <span>截图附件 · {latest.screenshots.length}</span>}
            {latest.videoId && !latest.deletedAt && <Button size="sm" onClick={() => reedit(latest)}>按最新版重新编辑</Button>}
          </div>
        </>}
      </div>}
    </EditForm>
    <div className={styles.actions}>
      {dirty && <div className={styles.draft}>
        {!storageError && <span>{draft ? '已恢复本机草稿' : '本机草稿'}</span>}
        <IconButton label="丢弃草稿" icon={<RotateCcw size={14} />} onClick={discard} disabled={capturePending} />
      </div>}
      <Button disabled={busy || capturePending} onClick={onCancel}>取消</Button>
      {disc && endMs !== null && <Button disabled={!valid || conflict || busy || capturePending} onClick={() => collect(true)}>
        {canReuse ? '加入清单' : '保存并加入清单'}
      </Button>}
      <Button variant="primary" busy={busy} disabled={!valid || conflict || capturePending} onClick={() => save()}>保存笔记</Button>
    </div>
    {picking && <AttachmentPicker catalogId={catalogId} shots={shots} close={() => pick(false)}
      choose={shot => { insert(imageMarkup(shot)); pick(false) }} />}
    {referencing && <TimeReferenceDialog catalogId={catalogId} videoId={videoId} resourceId={disc}
      positionMs={positionMs} startMs={startMs} endMs={endMs} close={() => reference(undefined)}
      initial={referencing === 'new' ? undefined : referencing}
      insert={markup => {
        if (referencing === 'new') insert(markup)
        else setBody(body.slice(0, referencing.from) + markup + body.slice(referencing.to))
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
