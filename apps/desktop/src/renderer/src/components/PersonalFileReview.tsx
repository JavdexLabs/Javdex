import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { mediaLibraryKeys } from '../query/queryKeys'
import { DIRECT_ID_BATCH_MAX, PAGE_SIZE_MAX } from '@shared/protocol/limits'
import type { MediaLibraryDetail, PersonalCandidate, PersonalReview } from '@shared/mediaLibraryTypes'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import { api } from '../api'
import { mediaLibraryCatalogScope } from '../query/catalogScopes'
import TextInput from './TextInput'
import SelectControl from './SelectControl'
import Button from './Button'
import { useToast } from './Toast'
import { ArrowRight, Files } from 'lucide-react'
import { UI_ICON_MD } from './iconDefaults'
import { MediaPanel } from './MediaPanel'
import { formatFileSize } from './videoResourcePresentation'
import styles from './PersonalFileReview.module.css'

export default function PersonalFileReview({
  library,
  refresh,
  disabled
}: {
  library: MediaLibraryDetail
  refresh: () => Promise<void>
  disabled: boolean
}) {
  const [mode, setMode] = useState<PersonalReview['action']>('create')
  const [chosen, setChosen] = useState<PersonalCandidate[]>([])
  const [offset, setOffset] = useState(0)
  const page = useQuery({
    queryKey: [...mediaLibraryKeys.detail(library.id), 'personalCandidates', offset],
    enabled: offset > 0,
    queryFn: () => api.mediaLibraries.get(library.id, offset)
  })
  const [search, setSearch] = useState('')
  const [target, setTarget] = useState<number>()
  const [original, setOriginal] = useState<string[] | null>()
  useEffect(() => {
    setOriginal(undefined)
    if (mode !== 'relocate' || !target) return
    let active = true
    void api.videos
      .get(mediaLibraryCatalogScope(library.id), target)
      .then((video) => {
        if (!active) return
        if (video?.id !== target) return setOriginal(null)
        setOriginal(video.resources.flatMap((r) =>
          r.kind === 'local' ? [r.display_locator] : r.strm_source_path ? [r.strm_source_path] : []
        ))
      })
      .catch(() => {
        if (active) setOriginal(null)
      })
    return () => {
      active = false
    }
  }, [target, library.id, mode])

  const [matches, setMatches] = useState<Array<{ id: number; title: string | null }>>([])
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const current = offset ? page.data : library
  const files = current?.personalCandidates ?? []
  const selected = new Set(chosen.map((file) => file.id))
  const ready = !disabled && !busy && !!chosen.length
  const count = files.length
  useEffect(() => {
    if (!count || mode === 'create') return
    let active = true
    const timer = window.setTimeout(() => {
      void api.videos
        .list(mediaLibraryCatalogScope(library.id), { search: search.trim() || undefined, limit: 100 })
        .then((result) => {
          if (active) setMatches(result.items)
        })
        .catch(() => {
          if (active) setMatches([])
        })
    }, 180)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [search, library.id, count, mode])
  async function submit(action: PersonalReview['action']) {
    setBusy(true)
    try {
      await api.mediaLibraries.reviewFiles({
        libraryId: library.id,
        action,
        fileIds: chosen.map((f) => f.id),
        ...(action === 'create' ? {} : { videoId: target })
      })
      setChosen([])
      setOffset(0)
      setTarget(undefined)
      await refresh()
      toast.show('已更新个人影片', 'success')
    } catch (e) {
      toast.show((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  if (!count && !offset && !chosen.length) return null
  const directory = (file: PersonalCandidate) =>
    [library.roots.find((root) => root.id === file.rootId)?.path, file.directory].filter(Boolean).join(' / ')
  const mapping = (original ?? []).map((old) => ({
    old,
    file: chosen.length === 1 && original?.length === 1
      ? chosen[0]
      : chosen.find((candidate) => candidate.name === old.split(/[\\/]/).pop())
  }))
  const complete = mapping.length === chosen.length && mapping.every(({ file }) => !!file)
  const canSubmit = ready && (mode === 'create' || (!!target && (mode !== 'relocate' || complete)))
  return (
    <MediaPanel
      label="待确认文件"
      icon={Files}
      hint="每次处理一部影片。可同时选择同一目录中的多个分盘。"
      actions={
        <>
          <span className={styles.count}>已选 {chosen.length} / {DIRECT_ID_BATCH_MAX}</span>
          <Button size="sm" variant="ghost" disabled={busy || !chosen.length} onClick={() => setChosen([])}>
            清空选择
          </Button>
          {(offset > 0 || current?.hasMorePersonalCandidates) && (
            <>
              <Button size="sm" disabled={!offset || busy} onClick={() => setOffset(offset - PAGE_SIZE_MAX)}>
                上一页
              </Button>
              <span>第 {offset / PAGE_SIZE_MAX + 1} 页</span>
              <Button size="sm" disabled={!current?.hasMorePersonalCandidates || busy}
                onClick={() => setOffset(offset + PAGE_SIZE_MAX)}>
                下一页
              </Button>
            </>
          )}
        </>
      }
    >
      <div className={styles.files}>
        {offset > 0 && !count && (
          <span role="status" className={styles.note}>
            {page.isError ? '读取失败，请返回上一页重试' : page.isFetching ? '正在读取…' : '本页已无待确认文件'}
          </span>
        )}
        {files.map((file) => {
          const path = directory(file)
          const checked = selected.has(file.id)
          const differentFolder = chosen.length > 0 &&
            (chosen[0].directory !== file.directory || chosen[0].rootId !== file.rootId)
          return (
            <label className={styles.file} key={file.id} data-selected={checked}
              title={differentFolder ? '一次只能选择同一目录的文件' : undefined}>
              <Checkbox
                checked={checked}
                disabled={disabled || busy || (chosen.length >= DIRECT_ID_BATCH_MAX && !checked) || differentFolder}
                onChange={() =>
                  setChosen((rows) => checked ? rows.filter((row) => row.id !== file.id) : [...rows, file])
                }
              />
              <span className={styles.name} title={file.name}>{file.name}</span>
              <span className={styles.path} title={path}><bdi>{path}</bdi></span>
              <span className={styles.size}>{file.size == null ? '大小未知' : formatFileSize(file.size)}</span>
            </label>
          )
        })}
      </div>
      <div className={styles.tools} data-create={mode === 'create'}>
        <SelectControl
          aria-label="处理方式"
          value={mode}
          disabled={busy}
          onChange={(event) => {
            setMode(event.target.value as PersonalReview['action'])
            setTarget(undefined)
          }}
        >
          <option value="create">新建影片</option>
          <option value="attach">追加文件</option>
          <option value="relocate">整片重新定位</option>
        </SelectControl>
        {mode !== 'create' && (
          <>
            <TextInput
              className={styles.search}
              aria-label="搜索本库影片"
              placeholder="搜索已有标题"
              value={search}
              disabled={busy}
              onChange={(e) => {
                setSearch(e.target.value)
                setTarget(undefined)
              }}
            />
            <SelectControl
              aria-label="本库已有影片"
              value={target ?? ''}
              disabled={busy}
              onChange={(e) => setTarget(Number(e.target.value) || undefined)}
            >
              <option value="">选择已有影片</option>
              {matches.map((v) => (
                <option key={v.id} value={v.id}>{v.title} · #{v.id}</option>
              ))}
            </SelectControl>
          </>
        )}
        <Button className={styles.submit} size="sm" variant="primary" busy={busy} disabled={!canSubmit}
          onClick={() => void submit(mode)}>
          {mode === 'create' ? '新建为一部影片' : mode === 'attach' ? '追加到同目录影片' : '确认整片重新定位'}
        </Button>
      </div>
      {mode === 'relocate' && (
        <div className={styles.preview}>
          <strong>重新定位预览</strong>
          <span className={styles.note}>须选齐整部影片的文件，原目录须在线，多盘须保留原文件名。保留影片资料、版本和盘序，移动后可能需要重设播放进度和手动字幕。</span>
          {target && original === undefined && <span role="status">正在读取原文件…</span>}
          {target && original === null && <span role="alert" className={styles.missing}>读取失败，请重新选择影片。</span>}
          {target && original?.length === 0 && <span role="status">这部影片没有可重新定位的文件。</span>}
          {target && mapping.length > 0 && (
            <div className={styles.files}>
              {mapping.map(({ old, file }) => (
                <div className={styles.mapping} key={old}>
                  <span>{old}</span>
                  <ArrowRight {...UI_ICON_MD} />
                  {file ? <span>{directory(file)} / {file.name}</span> :
                    <span className={styles.missing}>未选中对应文件</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </MediaPanel>
  )
}
