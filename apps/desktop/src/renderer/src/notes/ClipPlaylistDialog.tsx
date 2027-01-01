import { isStructuredError } from '@shared/protocol/errors'
import { hashKey, useQuery } from '@tanstack/react-query'
import { useToast } from '../components/Toast'
import styles from './VideoNoteEditor.module.css'
import type { ClipPlaylist, ClipPlaylistChange, ClipPlaylistRef, ClipRule } from '@shared/clipPlaylists'
import { useRef, useState } from 'react'
import Modal from '../components/Modal'
import TextInput from '../components/TextInput'
import TextArea from '../components/TextArea'
import { EditForm, EditFormField } from '../components/FormPrimitives'
import Button from '../components/Button'
import ImageImportField from '../components/ImageImportField'
import { useTheme } from '../components/ThemeProvider'
import { api, assetUrl } from '../api'
import { useNoteRefresh } from './noteQueries'

export type PlaylistEdit = { item: ClipPlaylist; action: 'edit' | 'copy' | 'delete'; snapshot?: boolean }

export default function ClipPlaylistDialog({ catalogId, close, edit, rule, ids }: {
  catalogId: string; close(created?: ClipPlaylistRef): void; edit?: PlaylistEdit; rule?: ClipRule; ids?: string[]
}) {
  const action = edit?.action ?? 'create'
  const [base, setBase] = useState(edit?.item)
  const [conflict, setConflict] = useState(false)
  const [latest, setLatest] = useState<ClipPlaylist | null>()
  const [saving, setSaving] = useState(false)
  const toast = useToast()
  const snapshot = useQuery({
    queryKey: ['videoNotes', catalogId, 'editPlaylist', base?.id, base?.revision],
    queryFn: async () => (await api.notes.queue({ playlistId: base!.id })).map(note => note.id),
    enabled: !!base && action !== 'delete' && (!base.rule || !!edit?.snapshot),
    gcTime: 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false
  })
  const [name, setName] = useState(edit ? edit.item.name + (action === 'copy' ? ' 副本' : '') : '')
  const [description, setDescription] = useState(edit?.item.description ?? '')
  const { privacyMode } = useTheme()
  const [file, setFile] = useState<string | null>(null)
  const [automatic, setAutomatic] = useState(false)
  const showCover = !privacyMode.privacyModeEnabled && action !== 'copy' && action !== 'delete'
  const refresh = useNoteRefresh()
  async function compare() {
    try {
      setLatest((await api.notes.playlists()).find(row => row.id === base?.id) ?? null)
    } catch (error) { toast.show((error as Error).message, 'error') }
  }
  function reedit(item: ClipPlaylist) {
    setBase(item)
    setName(item.name + (action === 'copy' ? ' 副本' : ''))
    setDescription(item.description)
    setFile(null)
    setAutomatic(false)
    setConflict(false)
    setLatest(undefined)
  }
  async function execute(copy = false) {
    setSaving(true)
    try {
      await submit(copy)
    } catch (error) {
      if (isStructuredError(error) && (error.recovery === 'reuploadThenRetry' ||
        error.code === 'INVALID_INPUT' && error.details?.field === 'uploadId')) staged.current = undefined
      if (base && (error as { code?: string }).code === 'VERSION_CONFLICT') setConflict(true)
      else toast.show((error as Error).message, 'error')
    } finally { setSaving(false) }
  }
  const staged = useRef<{ file: string; value: { uploadId: string } }>()
  const pending = useRef<{ signature: string; operationId: string }>()
  async function submit(copy = false) {
    if (showCover && file && staged.current?.file !== file) {
      staged.current = { file, value: await api.notes.stageClipCover(catalogId, { file }) }
    }
    const cover = !showCover ? undefined : file ? staged.current?.value : automatic ? null : undefined
    const fields = { rule, cover, name: name.trim(), description: description.trim() }
    const playlist = base && { id: base.id, revision: base.revision }
    const copied = snapshot.data?.length ? snapshot.data : undefined
    const change: ClipPlaylistChange = copy ? { action: 'create', ...fields, rule: edit?.snapshot ? undefined : rule ?? base?.rule ?? undefined, ids: copied } :
      !playlist || action === 'create' ? { action: 'create', ids, ...fields } :
        action === 'edit' ? { action, playlist, ...fields } :
          action === 'copy' ? { action, playlist, name: fields.name, snapshot: edit?.snapshot } : { action, playlist }
    const signature = hashKey([catalogId, change])
    if (pending.current?.signature !== signature) pending.current = { signature, operationId: crypto.randomUUID() }
    const result = await api.notes.changePlaylist(catalogId, change, pending.current.operationId)
    refresh()
    close(result)
  }
  if (action === 'delete') return <Modal title="删除片段清单" danger onCancel={() => close()}
    confirmText="删除清单" onConfirm={submit}>
    「{name}」将从所有设备直接删除，无法恢复。原笔记、附件和其他清单都会保留。
  </Modal>
  return <Modal title={rule ? action === 'create' ? '保存为智能清单' : '更新智能清单' : edit?.snapshot ? '另存为手动清单' : { create: '新建片段清单', edit: '编辑清单', copy: '复制清单' }[action]}
    hint={rule ? '仅收录符合当前筛选条件的时间段，按当前排序展示。' :
      edit?.snapshot ? '收录此刻全部匹配的时间段，以后可手动调整。' : undefined}
    layout="short-form" size="sm" confirmText={edit?.snapshot ? '另存' : { create: '创建', edit: '保存', copy: '复制' }[action]}
    busy={saving} confirmDisabled={!name.trim() || conflict} onConfirm={() => execute()} onCancel={() => close()}>
    <EditForm>
      <EditFormField label="清单名称" htmlFor="clip-name">
        <TextInput id="clip-name" value={name} autoFocus onChange={event => setName(event.target.value)} />
      </EditFormField>
      {action !== 'copy' && <EditFormField label="清单简介" htmlFor="clip-description">
        <TextArea id="clip-description" rows={3} value={description} onChange={event => setDescription(event.target.value)} />
      </EditFormField>}
      {showCover && <ImageImportField key={base?.revision + ':' + automatic} label="清单封面" previewShape="square" layout="inline"
        hint={base?.pinned && !automatic ? '已固定封面' : '默认使用笔记展示图或片段起点画面'}
        currentUrl={automatic ? null : assetUrl(base?.coverPath, 320)}
        onSourcePathChange={path => { staged.current = undefined; setFile(path) }} extraActions={base?.pinned && <Button size="sm" variant="ghost"
          onClick={() => { setAutomatic(!automatic); setFile(null) }}>
          {automatic ? '保留原封面' : '恢复自动封面'}</Button>} />}
      {conflict && <div className={styles.conflict}>
        清单已变化。已保留本次编辑，未合并其他设备的修改。
        <div className={styles.row}>
          <Button size="sm" onClick={compare}>查看最新版</Button>
          <Button size="sm" onClick={() => execute(true)} disabled={!name.trim() || saving || snapshot.isLoading ||
            !!snapshot.error || !!base?.invalidRule}>另存为新清单</Button>
        </div>
        {latest === null && <span>清单已删除</span>}
        {latest && <>
          <strong>{latest.name}</strong>
          <span>{latest.total} 段 · {latest.description}</span>
          <Button size="sm" onClick={() => reedit(latest)}>按最新版重新编辑</Button>
        </>}
      </div>}
    </EditForm>
  </Modal>
}
