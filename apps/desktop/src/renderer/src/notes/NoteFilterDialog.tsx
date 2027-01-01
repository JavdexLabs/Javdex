import { useState, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import type { ScopedVideo } from '@shared/catalogTypes'
import { api } from '../api'
import { useDebounce } from '../hooks/useDebounce'
import { LIST_PARAM as P } from '../listView/listQueryParams'
import CatalogFilterDialog from '../components/CatalogFilterDialog'
import { FilterField, FilterFields } from '../components/FilterPanelContent'
import TextInput from '../components/TextInput'
import Button from '../components/Button'
import SelectControl from '../components/SelectControl'
import { filterParam, filterValues, noteKinds, noteStatuses } from './noteFilters'
import styles from './NotesPage.module.css'

export function FilmPicker({ choose }: { choose(film: ScopedVideo): void }) {
  const [search, setSearch] = useState('')
  const term = useDebounce(search.trim(), 180)
  const films = useQuery({
    queryKey: ['videos', 'note-film', term], enabled: !!term, gcTime: 0,
    queryFn: () => api.videos.list({ kind: 'all' }, { search: term, limit: 12 })
  })
  return <div className={styles.options}>
    <TextInput variant="filter" aria-label="按影片查找" value={search}
      placeholder="搜索片名或番号" onChange={event => setSearch(event.target.value)} />
    {term && term === search.trim() && films.data?.items.map(film => <Button key={film.id} size="sm"
      onClick={() => { choose(film); setSearch('') }}>
      {[film.code, film.title].filter(Boolean).join(' · ') || '影片 #' + film.id}
    </Button>)}
    {term && films.data?.total === 0 && <span>没有找到影片</span>}
    {films.error && <span role="alert">{films.error.message}</span>}
  </div>
}

interface Props {
  anchorRef: RefObject<HTMLButtonElement>
  params: URLSearchParams
  setFilter(key: string, value: string | null): void
  total?: number
  libraries: { id: number; name: string }[]
  close(): void
  reset(): void
}

export default function NoteFilterDialog({ params, setFilter, libraries, anchorRef, close, reset, total }: Props) {
  const detached = params.get(P.noteSection) === 'detached'
  const [tag, setTag] = useState('')
  const search = useDebounce(tag.trim(), 180)
  const tags = useQuery({ queryKey: ['videoNotes', 'tags', search], gcTime: 0,
    queryFn: () => api.notes.tags({ search, limit: 40 }) })
  function select(key: string, label: string, options: Record<string, string>) {
    return <FilterField label={label}>
      <SelectControl aria-label={label} variant="filter" value={params.get(key) || 'all'}
        onChange={e => setFilter(key, e.target.value === 'all' ? null : e.target.value)}>
        <option value="all">全部</option>
        {Object.entries(options).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </SelectControl>
    </FilterField>
  }
  function option(key: string, value: string, title: string, label = title) {
    const values = new Set(filterValues(params.get(key)))
    return <label key={value} className={styles.check}>
      <Checkbox aria-label={label} checked={values.has(value)} onChange={() => {
        if (values.has(value)) values.delete(value)
        else values.add(value)
        setFilter(key, filterParam(values))
      }} />{title}
    </label>
  }
  return <CatalogFilterDialog title="筛选笔记" unit="条笔记" onClose={close} onReset={reset} anchorRef={anchorRef} total={total}>
    <div className={styles.filters}>
      <div>
        <FilterFields>
          {select(P.noteKind, '笔记类型', noteKinds)}
          {!detached && select(P.status, '资源状态', noteStatuses)}
          {select(P.noteFavorite, '收藏', { yes: '已收藏', no: '未收藏' })}
          {select(P.noteText, '文字内容', { yes: '有文字', no: '仅标记位置' })}
          {[[P.noteFrom, '创建起日'], [P.noteUntil, '创建止日']].map(([key, label]) =>
            <FilterField key={key} label={label}><TextInput variant="filter" type="date" value={params.get(key) ?? ''}
              aria-label={label} onChange={e => setFilter(key, e.target.value || null)} /></FilterField>)}
        </FilterFields>
        {!detached && <>
        <h4>影片{params.get(P.noteVideo) && ' #' + params.get(P.noteVideo)}</h4>
        <FilmPicker choose={film => setFilter(P.noteVideo, String(film.id))} />
        <h4>媒体库</h4>
        <div className={styles.options}>{libraries.map(lib => option(P.noteLibraries, String(lib.id), lib.name))}</div>
        </>}
      </div>
      <div>
        <h4>笔记标签 · 同时包含</h4>
        <TextInput variant="filter" placeholder="搜索标签" aria-label="搜索标签" value={tag} onChange={e => setTag(e.target.value)} />
        <div className={styles.options}>
          {tags.data?.items.map(t => option(P.tags, t.name, t.name + ' · ' + t.noteCount, '标签 ' + t.name))}
          {tags.error && <span role="alert">{tags.error.message}</span>}
        </div>
      </div>
    </div>
  </CatalogFilterDialog>
}
