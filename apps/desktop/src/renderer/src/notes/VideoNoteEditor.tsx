import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { z } from 'zod'
import { LocateFixed, Minus, Plus, RotateCcw } from 'lucide-react'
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
import { useEffect, useId, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import TextArea from '../components/TextArea'
import styles from './VideoNoteEditor.module.css'

export function NoteMarkdown({ body }: { body: string }) {
  return <div className={styles.markdown}>
    <ReactMarkdown skipHtml components={{
      p: ({ children }) => <p className={styles.paragraph}>{children}</p>,
      code: ({ children }) => <code className={styles.code}>{children}</code>,
      pre: ({ children }) => <pre className={styles.code}>{children}</pre>,
      h1: ({ children }) => <h4 className={styles.heading}>{children}</h4>,
      h2: ({ children }) => <h5 className={styles.heading}>{children}</h5>,
      h3: ({ children }) => <h6 className={styles.heading}>{children}</h6>,
      img: ({ alt }) => <span className={styles.placeholder}>〔{alt || '图片'}〕</span>,
      a: ({ children, href }) => <span className={styles.placeholder} title={href}>{children}</span>
    }}>{body}</ReactMarkdown>
  </div>
}

export interface NoteBounds {
  startMs: number | null
  endMs: number | null
  setStart(value: string): void
  setEnd(value: string): void
}

interface Props {
  onBusyChange?(busy: boolean): void
  onBounds?(bounds: NoteBounds): void
  catalogId: string
  videoId: number
  note?: VideoNote
  /** Omitted outside playback, null while the player is locating a frame. */
  positionMs?: number | null
  initialRange?: { startMs: number; endMs: number }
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
      <TextInput aria-label={label} value={value} placeholder={label === '终点' ? '留空为时间点' : '00:00'}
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

const draftSchema = z.object({
  ref: videoNoteVersionSchema.optional(),
  disc: z.int().positive().optional(), start: z.string(), end: z.string(), title: z.string(), body: z.string(),
  tags: z.object({ input: z.string(), values: z.array(z.string()) })
})

function readDraft(key: string) {
  try {
    return draftSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null')).data
  } catch { return undefined }
}

export function unfinishedClips(catalogId: string, videoId: number, resources: VideoResourceDetail[]) {
  const prefix = 'video-note:v1:' + JSON.stringify([catalogId, videoId, null]).slice(0, -1) + ','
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
      const fields = keyFields.safeParse(JSON.parse(key.slice('video-note:v1:'.length))).data
      if (!fields) continue
      const version = resource.part_number ? 'CD' + resource.part_number : resource.version_label || resource.display_name
      items.push({ key, resourceId: fields[3], initialRange: fields[4] ?? undefined,
        label: ['恢复草稿', version, [draft.start, draft.end].filter(Boolean).join('–'), draft.title].filter(Boolean).join(' · ') })
    }
  } catch { /* Storage can be disabled on this device. */ }
  return items
}

export default function VideoNoteEditor(props: Props) {
  const key = 'video-note:v1:' + JSON.stringify([props.catalogId, props.videoId, props.note?.id, props.resourceId, props.initialRange])
  return <Editor key={key} {...props} draftKey={key} />
}

function Editor({ catalogId, videoId, resourceId, resources, initialRange, positionMs, onBounds, onBusyChange, onCancel, onSaved, draftKey, note: initialNote }: Props & { draftKey: string }) {
  const [note] = useState(initialNote)
  const [draft, setDraft] = useState(() => readDraft(draftKey))
  const [ref, setRef] = useState(() => draft?.ref ?? (note && videoNoteVersionSchema.parse({
    id: note.id, revision: note.revision, generation: note.generation
  })))
  const [conflict, setConflict] = useState(false)
  const [latest, setLatest] = useState<VideoNote | null>()
  const initial = note ?? initialRange
  const firstStart = initial?.startMs == null ? '' : formatNoteTime(initial.startMs)
  const firstEnd = initial?.endMs == null ? '' : formatNoteTime(initial.endMs)
  const [disc, setDisc] = useState(draft?.disc ?? note?.resourceId ?? resourceId)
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
  const [preview, setPreview] = useState(false)
  const [body, setBody] = useState(draft?.body ?? note?.body ?? '')
  const [storageError, setStorageError] = useState(false)
  const [keepSelection, setKeepSelection] = useState(!!initialRange)
  const dirty = Boolean(keepSelection || start !== firstStart || end !== firstEnd || title !== (note?.title ?? '') || body !== (note?.body ?? '') ||
    JSON.stringify(tags.values) !== JSON.stringify(note?.tags ?? []) || tags.input)
  useEffect(() => {
    try {
      if (dirty) localStorage.setItem(draftKey, JSON.stringify({ ref, start, end, title, body, tags, disc }))
      else localStorage.removeItem(draftKey)
      setStorageError(false)
    } catch { setStorageError(true) }
  }, [draftKey, dirty, start, end, title, body, tags, disc, ref])

  function discard() {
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
  const timeValid = startMs !== null && (!end.trim() || (endMs !== null && endMs > startMs))
  const tagTooLong = values.some(tag => tag.length > TAG_NAME_MAX)
  const valid = !tagTooLong && (disc ? timeValid : Boolean(title.trim() || body.trim() || values.length))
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

  async function save(copy = false) {
    if (busy || !valid) return
    setBusy(true)
    setError('')
    try {
      const time = disc ? { resourceId: disc, startMs: startMs!, ...(endMs === null ? {} : { endMs }) } : {}
      const input = { videoId, ...time, title: title.trim(), body, tags: values }
      const result = ref && !copy
        ? await api.notes.update(catalogId, ref, {
          title: input.title, body, tags: values,
          ...(disc && startMs !== note?.startMs ? { startMs: startMs! } : {}),
          ...(disc && endMs !== note?.endMs ? { endMs } : {})
        })
        : await api.notes.create(catalogId, input)
      try { localStorage.removeItem(draftKey) } catch { setStorageError(true) }
      onSaved(result)
    } catch (cause) {
      saveError(cause)
    } finally {
      setBusy(false)
    }
  }
  return <fieldset className={styles.form} disabled={busy}>
    <EditForm className={styles.fields}>
      {note?.status === 'review' && <div className={styles.conflict}>
        资源可能已更换，请核对时间。修改时间保存后将确认新位置。
        <Button size="sm" onClick={confirmPosition} disabled={dirty || busy || conflict}>确认原位置有效</Button>
      </div>}
      {storageError && <span role="alert" className={styles.error}>本机草稿保存失败，请在关闭前保存笔记。</span>}
      {disc && resources && <EditFormField label="版本与分盘">
        <SelectControl aria-label="版本与分盘" value={disc} onChange={event => setDisc(Number(event.target.value))}>
          {groupPlayback(resources).flatMap((version, index) => version.map(row => <option key={row.id} value={row.id}>
            {[playbackTitle(version, index), row.part_number && 'CD' + row.part_number,
              row.quality, row.is_missing && '缺失'].filter(Boolean).join(' · ')}
          </option>))}
        </SelectControl>
      </EditFormField>}
      {disc && <div className={styles.times}>
        <TimeInput label="起点" value={start} change={setStart} positionMs={positionMs} />
        <TimeInput label="终点" value={end} change={setEnd} positionMs={positionMs} />
      </div>}
      {disc && (start || end) && !timeValid && <small className={styles.error}>请输入有效起点，终点需晚于起点。</small>}
      <EditFormField label="标题" htmlFor={id + '-title'}>
        <TextInput autoFocus id={id + '-title'} aria-label="笔记标题" placeholder="可选" value={title}
          onChange={event => setTitle(event.target.value)} />
      </EditFormField>
      <EditFormField label="标签" htmlFor={id + '-tags'}>
        <MetadataListInput id={id + '-tags'} label="标签" disabled={busy} value={tags} onChange={setTags} search={searchNoteTags} />
        {tagTooLong && <small role="alert" className={styles.error}>每个标签最多 {TAG_NAME_MAX} 个字符。</small>}
      </EditFormField>
      <div className={styles.writing}>
        <div className={styles.row}>
          <span>正文</span>
          <SegmentedControl aria-label="Markdown">
            <SegmentedOption selected={!preview} onClick={() => setPreview(false)}>编辑</SegmentedOption>
            <SegmentedOption selected={preview} onClick={() => setPreview(true)}>预览</SegmentedOption>
          </SegmentedControl>
        </div>
        {preview ? <div className={styles.preview} tabIndex={0} role="region" aria-label="正文预览">
          {body.trim() ? <NoteMarkdown body={body} /> : <span className={styles.placeholder}>暂无正文</span>}
        </div> : <TextArea aria-label="笔记正文" value={body} disabled={busy} rows={4}
          onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest' })}
          placeholder="写下感想，支持 Markdown" onChange={event => setBody(event.target.value)} />}
      </div>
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
            <NoteMarkdown body={latest.body} />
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
      <Button variant="primary" busy={busy} disabled={!valid || conflict} onClick={() => save()}>保存笔记</Button>
    </div>
  </fieldset>
}
