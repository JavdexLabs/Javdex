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
import { MediaPanel, MediaRow, MediaName, MediaNote } from './MediaPanel'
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
  const [chosen, setChosen] = useState<PersonalCandidate[]>([])
  const [offset, setOffset] = useState(0)
  const page = useQuery({
    queryKey: [...mediaLibraryKeys.detail(library.id), 'personalCandidates', offset],
    enabled: offset > 0,
    queryFn: () => api.mediaLibraries.get(library.id, offset)
  })
  const [search, setSearch] = useState('')
  const [target, setTarget] = useState<number>()
  const [original, setOriginal] = useState<string[]>([])
  useEffect(() => {
    setOriginal([])
    if (!target) return
    let active = true
    void api.videos
      .get(mediaLibraryCatalogScope(library.id), target)
      .then((video) => {
        if (active && video?.id === target)
          setOriginal(
            video.resources.flatMap((r) =>
              r.kind === 'local' ? [r.display_locator] : r.strm_source_path ? [r.strm_source_path] : []
            )
          )
      })
      .catch(() => {
        if (active) setOriginal([])
      })
    return () => {
      active = false
    }
  }, [target, library.id])

  const [matches, setMatches] = useState<Array<{ id: number; title: string | null }>>([])
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const current = offset ? page.data : library
  const files = current?.personalCandidates ?? []
  const selected = new Set(chosen.map((file) => file.id))
  const ready = !disabled && !busy && !!chosen.length
  const count = files.length
  useEffect(() => {
    if (!count) return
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
  }, [search, library.id, count])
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
  return (
    <MediaPanel label="待确认文件">
      <MediaRow>
        <strong>
          待确认文件 · 已选 {chosen.length} / {DIRECT_ID_BATCH_MAX}
        </strong>
        {(offset > 0 || current?.hasMorePersonalCandidates) && (
          <>
            <Button size="sm" disabled={!offset || busy} onClick={() => setOffset(offset - PAGE_SIZE_MAX)}>
              上一页
            </Button>
            <MediaNote>第 {offset / PAGE_SIZE_MAX + 1} 页</MediaNote>
            <Button
              size="sm"
              disabled={!current?.hasMorePersonalCandidates || busy}
              onClick={() => setOffset(offset + PAGE_SIZE_MAX)}
            >
              下一页
            </Button>
          </>
        )}
        {chosen.length > 0 && (
          <Button size="sm" disabled={busy} onClick={() => setChosen([])}>
            清空选择
          </Button>
        )}
      </MediaRow>
      {offset > 0 && !count && (
        <MediaNote>
          {page.isError ? '读取失败，请返回上一页重试' : page.isFetching ? '正在读取…' : '本页已无待确认文件'}
        </MediaNote>
      )}
      <MediaNote>
        一次处理一部影片。重新定位时须选齐整部影片的文件，多盘须保留原文件名。原目录必须在线。
      </MediaNote>
      <div className={styles.files}>
        {files.map((file) => (
          <MediaRow as="label" key={file.id}>
            <Checkbox
              checked={selected.has(file.id)}
              disabled={
                disabled ||
                busy ||
                (chosen.length >= DIRECT_ID_BATCH_MAX && !selected.has(file.id)) ||
                chosen.some((f) => f.directory !== file.directory || f.rootId !== file.rootId)
              }
              onChange={() =>
                setChosen((rows) =>
                  selected.has(file.id) ? rows.filter((row) => row.id !== file.id) : [...rows, file]
                )
              }
            />
            <MediaName>
              {library.roots.find((r) => r.id === file.rootId)?.path} / {file.directory} / {file.name}
            </MediaName>
          </MediaRow>
        ))}
      </div>
      <MediaRow>
        <Button size="sm" disabled={!ready} onClick={() => void submit('create')}>
          新建为一部影片（{chosen.length}）
        </Button>
        <TextInput
          aria-label="搜索本库影片"
          placeholder="搜索已有标题"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setTarget(undefined)
          }}
        />
        <SelectControl
          aria-label="本库已有影片"
          value={target ?? ''}
          onChange={(e) => setTarget(Number(e.target.value) || undefined)}
        >
          <option value="">选择已有影片</option>
          {matches.map((v) => (
            <option key={v.id} value={v.id}>
              {v.title} · #{v.id}
            </option>
          ))}
        </SelectControl>
        <Button size="sm" disabled={!ready || !target} onClick={() => void submit('attach')}>
          追加到同目录影片
        </Button>
        <Button
          size="sm"
          disabled={!ready || !target || !original.length || original.length !== chosen.length}
          onClick={() => void submit('relocate')}
        >
          确认整片重新定位
        </Button>
      </MediaRow>
      {target && original.length > 0 && (
        <div className={styles.files}>
          <strong>重新定位预览</strong>
          {original.map((old) => {
            const file =
              chosen.length === 1 && original.length === 1
                ? chosen[0]
                : chosen.find((f) => f.name === old.split(/[\\/]/).pop())
            const root = library.roots.find((r) => r.id === file?.rootId)
            return (
              <MediaNote key={old}>
                {old} → {file ? [root?.path, file.directory, file.name].join(' / ') : '未选中对应文件'}
              </MediaNote>
            )
          })}
          <MediaNote>保留影片资料、版本和盘序。移动后可能需要重新设置播放进度和手动字幕。</MediaNote>
        </div>
      )}
    </MediaPanel>
  )
}
