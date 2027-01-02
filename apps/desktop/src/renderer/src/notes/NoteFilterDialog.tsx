import { useState, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import type { VideoNoteQuery } from '@shared/videoNotes'
import type { ScopedVideo } from '@shared/catalogTypes'
import { api } from '../api'
import { useDebounce } from '../hooks/useDebounce'
import { LIST_PARAM as P } from '../listView/listQueryParams'
import CatalogFilterDialog from '../components/CatalogFilterDialog'
import { FilterField } from '../components/FilterPanelContent'
import { Bookmark, NotebookPen, Scissors, Tags } from 'lucide-react'
import { UI_ICON } from '../components/iconDefaults'
import layout from '../components/CatalogFilterDialog.module.css'
import columns from '../components/CatalogFilterColumns.module.css'
import TextInput from '../components/TextInput'
import Button from '../components/Button'
import SelectControl from '../components/SelectControl'
import { filterParam, filterValues, hiddenNoteFilters, noteStatuses } from './noteFilters'
import styles from './NotesPage.module.css'

export function FilmPicker({ choose, autoFocus }: { choose(film: ScopedVideo): void; autoFocus?: boolean }) {
  const [search, setSearch] = useState('')
  const term = useDebounce(search.trim(), 180)
  const films = useQuery({
    queryKey: ['videos', 'note-film', term], enabled: !!term, gcTime: 0,
    queryFn: () => api.videos.list({ kind: 'all' }, { search: term, limit: 12 })
  })
  return <div className={styles.options}>
    <TextInput variant="filter" aria-label="按影片查找" value={search} autoFocus={autoFocus}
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
  global?: boolean
  section?: VideoNoteQuery['section']
  anchorRef: RefObject<HTMLButtonElement>
  params: URLSearchParams
  setFilter(key: string, value: string | null): void
  total?: number
  libraries: { id: number; name: string }[]
  close(): void
  reset(): void
}

export default function NoteFilterDialog({ global, section = 'active', params, setFilter, libraries, anchorRef, close, reset, total }: Props) {
  const kind = global ? params.get(P.noteKind) : section === 'active' ? 'range' : null
  const label = kind === 'range' ? '片段' : kind === 'point' ? '书签' : '笔记'
  const Icon = kind === 'range' ? Scissors : kind === 'point' ? Bookmark : NotebookPen
  const hidden = hiddenNoteFilters(kind)
  const showTags = !hidden.includes(P.tags)
  const [tag, setTag] = useState('')
  const search = useDebounce(tag.trim(), 180)
  const tags = useQuery({ enabled: showTags, queryKey: ['videoNotes', 'tags', search], gcTime: 0,
    queryFn: () => api.notes.tags({ search, limit: 40 }) })
  function select(key: string, label: string, options: Record<string, string>) {
    if (hidden.includes(key)) return null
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
  return <CatalogFilterDialog title={'筛选' + label} unit={(label === '笔记' ? '条' : '个') + label} onClose={close} onReset={reset} anchorRef={anchorRef} total={total}>
    <div className={columns.columns}>
      <section className={showTags ? columns.criteria : `${columns.criteria} ${styles.basicFilters}`} aria-label={label + '条件'}>
        <div className={layout.heading}><h3><Icon {...UI_ICON} />{label}信息</h3></div>
        <div className={columns.fields}>
          {!global && section === 'active' && select(P.status, '资源状态', noteStatuses)}
          {kind === 'point' ? select(P.noteText, '书签备注', { yes: '有备注', no: '无备注' })
            : select(P.noteText, '片段备注', { yes: '有备注', no: '无备注' })}
          {select(P.noteShots, '笔记截图', { yes: '有截图', no: '无截图' })}
          {!hidden.includes(P.noteMin) && [[P.noteMin, '最短时长（秒）'], [P.noteMax, '最长时长（秒）']].map(([key, label]) =>
            <FilterField key={key} label={label}><TextInput variant="filter" type="number" step="0.001"
              min={key === P.noteMin ? 0 : 0.001} value={params.get(key) ?? ''} aria-label={label}
              onChange={event => setFilter(key, event.target.value || null)} /></FilterField>)}
          {[[P.noteFrom, '创建起日'], [P.noteUntil, '创建止日']].map(([key, label]) =>
            <FilterField key={key} label={label}><TextInput variant="filter" type="date" value={params.get(key) ?? ''}
              aria-label={label} onChange={e => setFilter(key, e.target.value || null)} /></FilterField>)}
        </div>
        {section !== 'detached' && <>
          {section === 'active' && <label className={styles.check}>
            <Checkbox checked={params.get(P.noteHidden) === '1'} aria-label="包含隐藏影片和已归档媒体库"
              onChange={() => setFilter(P.noteHidden, params.has(P.noteHidden) ? null : '1')} />
            包含隐藏影片和已归档媒体库
          </label>}
          <div className={layout.caption}>影片{params.get(P.noteVideo) && ' #' + params.get(P.noteVideo)}</div>
          <FilmPicker choose={film => setFilter(P.noteVideo, String(film.id))} />
          <div className={layout.caption}>媒体库</div>
          <div className={styles.options}>{libraries.map(lib => option(P.noteLibraries, String(lib.id), lib.name))}</div>
        </>}
      </section>
      {showTags && <section className={columns.tags} aria-label="片段标签">
        <div className={layout.heading}>
          <h3><Tags {...UI_ICON} />片段标签</h3>
          <span>同时包含所选标签</span>
        </div>
        <TextInput variant="filter" placeholder="搜索标签" aria-label="搜索标签" value={tag} onChange={e => setTag(e.target.value)} />
        <div className={styles.tagOptions}>
          {tags.data?.items.map(t => option(P.tags, t.name, t.name + ' · ' + t.noteCount, '标签 ' + t.name))}
          {tags.data && !tags.data.items.length && <span>暂无匹配的标签</span>}
          {tags.error && <span role="alert">{tags.error.message}</span>}
        </div>
      </section>}
    </div>
  </CatalogFilterDialog>
}
