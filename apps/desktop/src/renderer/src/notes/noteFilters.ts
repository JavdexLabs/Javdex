import type { VideoNoteQuery } from '@shared/videoNotes'
import { LIST_PARAM as P } from '../listView/listQueryParams'

export const noteKinds = { film: '影片笔记', point: '时间点', range: '时间段' }
export const noteStatuses = { available: '正常', review: '位置待确认', missing: '缺失' }
export const noteSorts = { created: '创建时间', updated: '修改时间', video: '按影片分组', duration: '片段时长' }
export const filters = [P.noteKind, P.noteFavorite, P.tags, P.noteLibraries, P.status, P.noteText, P.noteVideo, P.noteFrom, P.noteUntil]
const preferences = [...filters, P.sort, P.noteView]

export function preferenceParams(params: URLSearchParams) {
  const saved = new URLSearchParams()
  for (const key of preferences) if (params.get(key)) saved.set(key, params.get(key)!)
  return saved.toString()
}

// Commas separate the selected names. A shared vocabulary entry may contain a literal comma.
export function filterValues(value: string | null) {
  return value?.split(',').filter(Boolean).map(name => name.replaceAll('%2C', ',').replaceAll('%25', '%'))
}

export function filterParam(values: Iterable<string>) {
  return Array.from(values, name => name.replaceAll('%', '%25').replaceAll(',', '%2C')).join(',') || null
}

function choice<T extends Record<string, string>>(values: T, value: string | null) {
  return value && Object.hasOwn(values, value) ? value as keyof T : undefined
}

function dateBoundary(date: string | null, after = false) {
  if (!date || !/^\d{4}-\d\d-\d\d$/.test(date)) return
  const local = new Date(date + 'T00:00:00')
  if (Number.isNaN(local.getTime())) return
  if (after) local.setDate(local.getDate() + 1)
  return local.toISOString()
}

export function noteFilters(params: URLSearchParams, set: (key: string, value: string | null) => void,
  libraries?: { id: number; name: string }[]) {
  const detached = params.get(P.noteSection) === 'detached'
  const kind = choice(noteKinds, params.get(P.noteKind))
  const sort = choice(noteSorts, params.get(P.sort)) ?? 'created'
  const status = detached ? undefined : choice(noteStatuses, params.get(P.status))
  const favorite = params.get(P.noteFavorite)
  const tags = filterValues(params.get(P.tags))
  const libraryIds = detached ? undefined : params.get(P.noteLibraries)?.split(',').map(Number).filter(id => Number.isSafeInteger(id) && id > 0)
  const text = params.get(P.noteText)
  const film = detached ? 0 : Number(params.get(P.noteVideo))
  const query: VideoNoteQuery = {
    videoId: Number.isSafeInteger(film) && film > 0 ? film : undefined,
    createdFrom: dateBoundary(params.get(P.noteFrom)), createdBefore: dateBoundary(params.get(P.noteUntil), true),
    hasText: text === 'yes' ? true : text === 'no' ? false : undefined,
    kind, sort, status, tags, libraryIds,
    favorite: favorite === 'yes' ? true : favorite === 'no' ? false : undefined
  }
  const chip = (key: string, label: string) => ({ key, label, onRemove: () => set(key, null) })
  const chips = []
  if (query.videoId) chips.push(chip(P.noteVideo, '影片 #' + query.videoId))
  if (query.createdFrom) chips.push(chip(P.noteFrom, '从 ' + params.get(P.noteFrom)))
  if (query.createdBefore) chips.push(chip(P.noteUntil, '至 ' + params.get(P.noteUntil)))
  if (query.hasText !== undefined) chips.push(chip(P.noteText, query.hasText ? '有文字' : '仅标记位置'))
  if (kind) chips.push(chip(P.noteKind, noteKinds[kind]))
  if (query.favorite !== undefined) chips.push(chip(P.noteFavorite, query.favorite ? '已收藏' : '未收藏'))
  if (status) chips.push(chip(P.status, noteStatuses[status]))
  for (const tag of tags ?? []) {
    chips.push({ key: 'tag-' + tag, label: '#' + tag, onRemove: () => set(P.tags, filterParam(tags!.filter(t => t !== tag))) })
  }
  for (const id of libraryIds ?? []) {
    chips.push({ key: 'lib-' + id, label: libraries?.find(library => library.id === id)?.name ?? '媒体库 ' + id, onRemove: () =>
      set(P.noteLibraries, libraryIds!.filter(lib => lib !== id).join(',') || null) })
  }
  return { query, chips, grid: params.get(P.noteView) === 'grid' }
}
