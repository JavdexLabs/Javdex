import type { ClipPlaylist } from '@shared/clipPlaylists'
import type { VideoNoteQuery } from '@shared/videoNotes'
import { LIST_PARAM as P } from '../listView/listQueryParams'

export const noteKinds = { film: '全片感想', point: '书签', range: '片段' }
export const noteStatuses = { available: '正常', review: '位置待确认', missing: '缺失' }
export const noteSorts = { created: '创建时间', updated: '修改时间', video: '来源影片', duration: '片段时长' }
export const filters = [P.noteKind, P.noteFavorite, P.tags, P.noteLibraries, P.status, P.noteText, P.noteVideo, P.noteFrom, P.noteUntil,
  P.noteShots, P.noteMin, P.noteMax, P.noteHidden]
export function hiddenNoteFilters(kind: string | null): string[] {
  switch (kind) {
    case 'film': return [P.tags, P.noteMin, P.noteMax, P.noteText, P.status]
    case 'point': return [P.tags, P.noteMin, P.noteMax, P.noteFavorite, P.noteShots]
    case 'range': return [P.noteShots]
    default: return [P.noteFavorite, P.tags, P.noteMin, P.noteMax, P.noteShots, P.noteText]
  }
}

const preferences = [...filters, P.sort, P.dir, P.noteView, P.noteSize]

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

function toMs(value: string | null, min: number) {
  if (!value) return
  const ms = Math.round(Number(value) * 1000)
  return Number.isSafeInteger(ms) && ms >= min ? ms : undefined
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
  const shots = params.get(P.noteShots)
  const text = params.get(P.noteText)
  const film = detached ? 0 : Number(params.get(P.noteVideo))
  const query: VideoNoteQuery = {
    videoId: Number.isSafeInteger(film) && film > 0 ? film : undefined,
    createdFrom: dateBoundary(params.get(P.noteFrom)), createdBefore: dateBoundary(params.get(P.noteUntil), true),
    minDurationMs: toMs(params.get(P.noteMin), 0), maxDurationMs: toMs(params.get(P.noteMax), 1),
    hasScreenshots: shots === 'yes' ? true : shots === 'no' ? false : undefined,
    hasText: text === 'yes' ? true : text === 'no' ? false : undefined,
    kind, sort, status, tags, libraryIds,
    direction: params.get(P.dir) === 'asc' ? 'asc' : 'desc',
    includeHidden: params.get(P.noteHidden) === '1' || undefined,
    favorite: favorite === 'yes' ? true : favorite === 'no' ? false : undefined
  }
  const chip = (key: string, label: string) => ({ key, label, onRemove: () => set(key, null) })
  const chips = []
  if (query.includeHidden) chips.push(chip(P.noteHidden, '包含隐藏影片和已归档媒体库'))
  if (query.videoId) chips.push(chip(P.noteVideo, '影片 #' + query.videoId))
  if (query.createdFrom) chips.push(chip(P.noteFrom, '从 ' + params.get(P.noteFrom)))
  if (query.createdBefore) chips.push(chip(P.noteUntil, '至 ' + params.get(P.noteUntil)))
  if (query.hasText !== undefined) chips.push(chip(P.noteText, kind === 'point' || kind === 'range'
    ? query.hasText ? '有备注' : '无备注'
    : query.hasText ? '有文字' : '仅标记位置'))
  if (query.hasScreenshots !== undefined) chips.push(chip(P.noteShots, query.hasScreenshots ? '有截图' : '无截图'))
  if (query.minDurationMs !== undefined) chips.push(chip(P.noteMin, '至少 ' + query.minDurationMs / 1000 + ' 秒'))
  if (query.maxDurationMs !== undefined) chips.push(chip(P.noteMax, '至多 ' + query.maxDurationMs / 1000 + ' 秒'))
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

function localDate(iso: string, preceding: boolean) {
  const date = new Date(iso)
  if (preceding) date.setDate(date.getDate() - 1)
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

export function ruleSearch(item: ClipPlaylist) {
  const rule = item.rule!
  const params = new URLSearchParams({ [P.editingRule]: item.id, [P.ruleRevision]: String(item.revision), [P.noteKind]: 'range' })
  if (rule.includeHidden) params.set(P.noteHidden, '1')
  if (rule.direction) params.set(P.dir, rule.direction)
  if (rule.search) params.set(P.q, rule.search)
  if (rule.sort) params.set(P.sort, rule.sort)
  if (rule.status) params.set(P.status, rule.status)
  if (rule.videoId) params.set(P.noteVideo, String(rule.videoId))
  if (rule.tags?.length) params.set(P.tags, filterParam(rule.tags)!)
  if (rule.libraryIds?.length) params.set(P.noteLibraries, rule.libraryIds.join(','))
  if (rule.createdFrom) params.set(P.noteFrom, localDate(rule.createdFrom, false))
  if (rule.createdBefore) params.set(P.noteUntil, localDate(rule.createdBefore, true))
  if (rule.minDurationMs !== undefined) params.set(P.noteMin, String(rule.minDurationMs / 1000))
  if (rule.maxDurationMs !== undefined) params.set(P.noteMax, String(rule.maxDurationMs / 1000))
  if (rule.hasText !== undefined) params.set(P.noteText, rule.hasText ? 'yes' : 'no')
  if (rule.favorite !== undefined) params.set(P.noteFavorite, rule.favorite ? 'yes' : 'no')
  return params.toString()
}
