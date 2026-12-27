import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import type { SubtitleFilesSnapshot, SubtitleFileView, SubtitleOutput } from '@shared/desktop/subtitleTasks'
import type { NativePlayback } from './nativePlayback'
import type { PlaybackSource } from './playbackSource'
import { atomicWrite } from '../utils/atomicWrite'
import { assertSubtitleFileOwner, discoverSubtitleFiles, subtitlePending } from '@library/sidecarSubtitles'
import { inspectSubtitleOutput, normalizeSubtitlePath as normalize, subtitleOutputPath } from './aiSubtitles/subtitleFiles'
import type { SubtitleStorage } from './aiSubtitles/subtitleStorage'
import { remoteSubtitleContent } from './subtitleEncoding'
import { createSubtitlePlaybackFiles, maxLocalSubtitleBytes } from './subtitlePlaybackFiles'

type SavedAiSubtitle = { file: string; output: SubtitleOutput }
type SavedAiSubtitleSelection = SavedAiSubtitle & { track: number; previous: number | null }

const choiceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('off') }),
  z.object({ kind: z.literal('file'), file: z.string() }),
  z.object({ kind: z.literal('track'), id: z.number(), title: z.string().nullable(), language: z.string().nullable() })
])
type Choice = z.infer<typeof choiceSchema>
const entrySchema = z.object({ files: z.array(z.string()).max(128), choice: choiceSchema.optional() })
interface Dependencies {
  filename: string
  native: NativePlayback
  playback(): PlaybackSnapshot | null
  source(id: string): PlaybackSource
  validate(source: PlaybackSource): Promise<void>
  readSidecars?: SubtitleStorage['readSaved']
  localStrm?: { enabled(): boolean; anchor(source: PlaybackSource): Promise<string> }
  add(id: string, filename: string, select: boolean): void
  select(id: string, track: number | null): void
  sidecarRemoved?(file: string): Promise<boolean>
}
export function createSubtitleDiscovery(deps: Dependencies) {
  let entries: Record<string, z.infer<typeof entrySchema>> = Object.create(null)
  let storageError: string | null = null, notice: string | null = null
  let session: string | null = null, intent = 0, loading = false, closed = false
  let explicitSession: string | null = null
  let manualIntent: number | undefined
  let loaded = new Set<string>()
  let playbackFiles = createSubtitlePlaybackFiles()
  const deleting = new Set<string>()
  let savedAiFile: SavedAiSubtitle | null = null
  let pending: { choice: Choice; intent: number; deadline: number } | null = null
  let writes = Promise.resolve(), refreshPromise: Promise<void> | null = null
  let refreshSession: string | null = null
  let sidecarRead: AbortController | undefined
  let sidecarDirectory: string | undefined
  const downloaded = new Map<string, { revision: string; file: string; output?: SubtitleOutput }>()
  let cleanup = Promise.resolve()
  const ready = (async () => {
    try {
      if ((await fs.stat(deps.filename)).size > 8 * 1024 * 1024) throw new Error('字幕选择记录过大')
      entries = z.record(z.string(), entrySchema).parse(JSON.parse(await fs.readFile(deps.filename, 'utf8')))
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') storageError = '字幕选择记录无法读取，原文件已保留'
    }
  })()
  const persist = (): Promise<void> => {
    if (storageError) return Promise.resolve()
    const body = JSON.stringify(entries)
    writes = writes.then(() => atomicWrite(deps.filename, body)).catch(() => { storageError = '字幕选择无法保存，请检查磁盘权限和空间' })
    return writes
  }
  type Track = { id: number; type: string; selected?: boolean; 'external-filename'?: string; title?: string; lang?: string }
  const tracks = (): Track[] => {
    try {
      const values: Track[] = JSON.parse(deps.native.read()['track-list'] ?? '[]')
      for (const track of values) {
        const file = track['external-filename']
        if (track.type === 'sub' && file) track['external-filename'] = playbackFiles.original(file)
      }
      return values
    } catch { return [] }
  }
  const isLocal = (source: PlaybackSource): boolean => source.mode === 'local' || source.mode === 'strm' && deps.localStrm?.enabled() === true
  async function anchor(source: PlaybackSource): Promise<string> {
    if (source.mode === 'local') return source.locator
    if (source.mode === 'strm' && deps.localStrm?.enabled()) return deps.localStrm.anchor(source)
    throw new Error('此资源的字幕文件位于服务端')
  }
  const unique = (files: string[]): string[] => [...new Map(files.map(file => [normalize(file), file])).values()]
  async function fileError(file: string): Promise<string | null> {
    if (!path.isAbsolute(file) || !['.srt', '.ass'].includes(path.extname(file).toLowerCase())) return '仅支持本机 SRT / ASS 字幕文件'
    try {
      const stat = await fs.stat(file)
      if (!stat.isFile()) return '不是字幕文件'
      if (await subtitlePending(file)) return '字幕尚未保存完成，请核对后刷新'
      if (stat.size > maxLocalSubtitleBytes) return '字幕文件超过 32 MiB'
      await fs.access(file, fs.constants.R_OK)
      return null
    } catch { return '文件不存在或无法读取' }
  }
  async function fileRevision(source: PlaybackSource, file: string): Promise<string | undefined> {
    const media = await anchor(source)
    if (normalize(file) === normalize(media)) return undefined
    const inspected = await inspectSubtitleOutput(file)
    if (!inspected?.revision) return undefined
    const actual = await fs.realpath(file)
    return createHash('sha256').update(JSON.stringify([source.resumeKey, normalize(file), normalize(actual), inspected.revision,
      ...(source.mode === 'strm' ? [normalize(media)] : [])])).digest('hex')
  }
  async function files(source: PlaybackSource, includeDeleteRevisions = true, mediaPath?: string): Promise<SubtitleFilesSnapshot> {
    if (closed || !isLocal(source)) throw new Error('字幕文件管理需要本机资源')
    await ready; await deps.validate(source)
    const media = mediaPath ?? await anchor(source)
    let found: string[] = [], error = storageError
    try { found = await discoverSubtitleFiles(media) }
    catch { error = error ?? '无法读取影片目录，请检查目录是否可访问' }
    const linked = entries[source.resumeKey]?.files ?? []
    const linkedKeys = new Set(linked.map(file => normalize(file)))
    const candidates = unique([...linked, ...found])
    if (candidates.length > 128) error = error ?? '最多显示并加载 128 个字幕文件'
    const result: SubtitleFileView[] = []
    for (const file of candidates.slice(0, 128)) {
      const isLinked = linkedKeys.has(normalize(file))
      let unavailable = await fileError(file)
      if (!unavailable && !isLinked) {
        try {
          if (normalize(path.dirname(await fs.realpath(file))) !== normalize(path.dirname(media))) unavailable = '字幕不在影片目录内'
        } catch { unavailable = '文件不存在或无法读取' }
      }
      const deleteRevision = includeDeleteRevisions && !unavailable ? await fileRevision(source, file).catch(() => undefined) : undefined
      result.push({ path: file, deleteRevision, name: path.basename(file), source: isLinked ? 'linked' : 'directory', available: !unavailable, error: unavailable })
    }
    await deps.validate(source)
    if (closed) throw new Error('字幕管理已关闭')
    return { files: result, error }
  }
  async function deleteFile(source: PlaybackSource, revision: string,
    removeOutput: (file: string, remove: () => Promise<void>) => Promise<void>): Promise<void> {
    const snapshot = await files(source)
    const selected = snapshot.files.find(file => file.deleteRevision === revision)
    if (!selected) throw new Error('字幕文件或影片资源已变化，请刷新列表后重新确认')
    const filename = selected.path, key = normalize(filename)
    if (deleting.has(key)) throw new Error('字幕文件正在删除')
    deleting.add(key)
    try {
      await removeOutput(filename, async () => {
        await deps.validate(source)
        if (closed) throw new Error('字幕管理已关闭')
        if (selected.source === 'directory') await assertSubtitleFileOwner(await anchor(source), filename)
        const current = await fileRevision(source, filename).catch(() => undefined)
        if (current !== revision) throw new Error('字幕文件已变化，请刷新列表后重新确认')
        if (closed) throw new Error('字幕管理已关闭')
        await fs.unlink(filename)
      })
    } finally { deleting.delete(key) }
  }
  async function unload(file: string): Promise<void> {
    const files = playbackFiles
    await deps.native.removeSubtitleFile?.(files.playbackPath(file))
    await files.forget(file)
    if (files === playbackFiles) loaded.delete(normalize(file))
  }
  async function fileRemoved(filename: string): Promise<void> {
    const key = normalize(filename)
    await ready
    let changed = false
    for (const [resource, entry] of Object.entries(entries)) {
      const files = entry.files.filter(file => normalize(file) !== key)
      const clearChoice = entry.choice?.kind === 'file' && normalize(entry.choice.file) === key
      if (files.length === entry.files.length && !clearChoice) continue
      changed = true
      if (!files.length && (!entry.choice || clearChoice)) delete entries[resource]
      else entries[resource] = { files, choice: clearChoice ? undefined : entry.choice }
    }
    if (changed) await persist()
    const playback = deps.playback()
    if (!playback || closed || playback.phase === 'error' || !isLocal(deps.source(playback.sessionId))) return
    if (pending?.choice.kind === 'file' && normalize(pending.choice.file) === key) pending = null
    const selected = tracks().some(track => track.type === 'sub' && track.selected && track['external-filename']
      && normalize(track['external-filename']) === key)
    if (selected) { intent++; explicitSession = playback.sessionId }
    loaded.delete(key)
    if (savedAiFile && normalize(savedAiFile.file) === key) savedAiFile = null
    try {
      await unload(filename)
      await refreshPromise
      if (deps.playback()?.sessionId === playback.sessionId && !closed) await requestRefresh()
    } catch {
      if (deps.playback()?.sessionId === playback.sessionId && !closed) notice = '字幕文件已删除，重新打开影片可刷新字幕轨道'
    }
  }
  async function associateFiles(source: PlaybackSource, filenames: string[]): Promise<void> {
    if (closed || !isLocal(source)) throw new Error('字幕文件管理需要本机资源')
    await ready
    if (storageError) throw new Error(storageError)
    const added = unique(filenames)
    if (added.length > 128) throw new Error('每次最多关联 128 个字幕文件')
    for (const file of added) {
      const error = await fileError(file)
      if (error) throw new Error(`${path.basename(file)}：${error}`)
    }
    // Recheck after file inspection/native selection; never attach to a changed resource.
    await deps.validate(source)
    if (source.mode === 'strm') await anchor(source)
    if (closed) throw new Error('字幕管理已关闭')
    if (added.some(file => deleting.has(normalize(file)))) throw new Error('字幕文件正在删除')
    const previous = entries[source.resumeKey]
    const combined = unique([...(previous?.files ?? []), ...added])
    if (combined.length > 128) throw new Error('每个影片资源最多关联 128 个字幕文件')
    const next = { ...previous, files: combined }
    entries[source.resumeKey] = next
    await persist()
    if (storageError) {
      if (entries[source.resumeKey] === next) {
        if (previous) entries[source.resumeKey] = previous
        else delete entries[source.resumeKey]
      }
      throw new Error(storageError)
    }
  }
  async function refresh(preserveSelection: boolean): Promise<void> {
    const playback = deps.playback()
    if (!playback || closed || playback.source === 'direct') return
    resetSession(playback.sessionId)
    const id = playback.sessionId, source = deps.source(id), epoch = intent
    if (!isLocal(source) && !deps.readSidecars) return
    loading = true
    const controller = new AbortController()
    sidecarRead = controller
    const valid = (): boolean => !closed && !controller.signal.aborted && deps.playback()?.sessionId === id
    const sidecars = isLocal(source) ? null : await deps.readSidecars!(source, AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]), downloaded)
    if (!valid()) return
    const media = sidecars ? null : await anchor(source)
    const snapshot = media ? await files(source, false, media) : null
    const entry = entries[source.resumeKey]
    const candidates = snapshot?.files.filter(file => file.available).map(file => file.path) ?? []
    const missing = snapshot?.files.filter(file => !file.available).map(file => file.name) ?? []
    let replacement: string | undefined
    const seen = new Set<string>()
    for (const track of sidecars ?? []) {
      if (track.file) {
        if (await fileError(track.file)) missing.push(track.name)
        else candidates.push(track.file)
        continue
      }
      const previous = downloaded.get(track.name)
      if (track.error) { missing.push(track.name); continue }
      seen.add(track.name)
      if (previous?.revision === track.revision) { candidates.push(previous.file); continue }
      if (track.content === undefined || !/^[^/\\\p{Cc}]+\.(srt|ass)$/iu.test(track.name)) continue
      if (!sidecarDirectory) {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-subtitles-'))
        if (!valid()) { await fs.rmdir(directory); return }
        sidecarDirectory = directory
      }
      const revision = createHash('sha256').update(JSON.stringify([track.name, track.revision])).digest('hex')
      const name = process.platform === 'win32' && /[<>:"|?*]|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\./i.test(track.name)
        ? `subtitle${path.extname(track.name)}` : track.name
      const file = path.join(sidecarDirectory, revision, name)
      await atomicWrite(file, remoteSubtitleContent(track.content, track.name))
      if (!valid()) return
      if (previous) {
        const detachedAi = await deps.sidecarRemoved?.(previous.file)
        if (!valid()) return
        if (!detachedAi && tracks().some(track => track.selected && track.type === 'sub' && track['external-filename'] &&
            normalize(track['external-filename']) === normalize(previous.file))) replacement = file
        await deps.native.removeSubtitleFile?.(previous.file)
        if (!valid()) return
        loaded.delete(normalize(previous.file))
        await fs.rm(previous.file, { force: true })
      }
      downloaded.set(track.name, { revision: track.revision, file, output: track.output })
      candidates.push(file)
    }
    if (sidecars) {
      for (const [name, previous] of downloaded) {
        if (seen.has(name) || !valid()) continue
        await deps.sidecarRemoved?.(previous.file)
        if (!valid()) return
        await deps.native.removeSubtitleFile?.(previous.file)
        if (!valid()) return
        downloaded.delete(name)
        loaded.delete(normalize(previous.file))
        await fs.rm(previous.file, { force: true })
      }
    }
    const downloadedPaths = new Set(Array.from(downloaded.values(), track => track.file))
    for (const file of candidates) {
      if (!valid()) return
      const key = normalize(file)
      if (deleting.has(key)) continue
      try {
        // A sidecar removed outside the player can be saved again at the same path.
        if (loaded.has(key)) {
          if (!preserveSelection || downloadedPaths.has(file) || !await playbackFiles.changed(file)) continue
          if (!valid() || deleting.has(key)) continue
          const detachedAi = await deps.sidecarRemoved?.(file)
          if (!valid() || deleting.has(key)) continue
          if (!detachedAi && tracks().some(track => track.type === 'sub' && track.selected &&
              track['external-filename'] && normalize(track['external-filename']) === key)) replacement = file
          await unload(file)
          if (!valid()) return
        }
        await deps.validate(source)
        if (!valid()) return
        if (deleting.has(key)) continue
        const playbackFile = downloadedPaths.has(file) ? file : await playbackFiles.prepare(file)
        if (!valid()) return
        if (loaded.has(key) || deleting.has(key)) continue
        deps.add(id, playbackFile, replacement === file && epoch === intent && epoch !== manualIntent)
        loaded.add(key)
      } catch { missing.push(path.basename(file)) }
    }
    if (!valid()) return
    savedAiFile = findSavedAiFile(candidates, media)
    notice = missing.length ? `部分字幕不可用：${missing.join('、')}` : snapshot?.error ?? null
    if (preserveSelection || epoch !== intent || explicitSession === id || replacement) return
    // Only restore once. Explicit commands invalidate the pending selection.
    if (entry?.choice) pending = { choice: entry.choice, intent: epoch, deadline: Date.now() + 5000 }
    else if (!playback.tracks.some(track => track.type === 'sub' && track.selected)) {
      const preferred = candidates.find(file => /\.(zh(?:-[a-z]+)?|chs|cht|chi|zho)(\.|$)/i.test(path.basename(file))) ?? candidates[0]
      if (preferred) pending = { choice: { kind: 'file', file: preferred }, intent: epoch, deadline: Date.now() + 5000 }
    }
  }
  function requestRefresh(preserveSelection = false): Promise<void> {
    const id = deps.playback()?.sessionId ?? null
    if (refreshPromise) {
      if (refreshSession === id) return refreshPromise
      return refreshPromise.then(() => {
        if (deps.playback()?.sessionId === id) return requestRefresh(preserveSelection)
      })
    }
    refreshSession = id
    refreshPromise = refresh(preserveSelection).catch(cause => {
      if (!closed && deps.playback()?.sessionId === id) notice = cause instanceof Error ? cause.message : '字幕发现失败'
    })
      .finally(() => { refreshPromise = null; refreshSession = null })
    return refreshPromise
  }
  function resetSession(id: string | null): void {
    if (session === id) return
    sidecarRead?.abort()
    cleanup = Promise.allSettled([cleanup, playbackFiles.close()]).then(() => {})
    playbackFiles = createSubtitlePlaybackFiles()
    if (sidecarDirectory) {
      const directory = sidecarDirectory
      cleanup = Promise.allSettled([cleanup, refreshPromise]).then(() => fs.rm(directory, { recursive: true, force: true })).catch(() => {})
      sidecarDirectory = undefined
    }
    downloaded.clear()
    session = id; intent++; loading = false; loaded = new Set(); savedAiFile = null; pending = null; notice = null
  }
  function findSavedAiFile(candidates: string[], media: string | null): SavedAiSubtitle | null {
    const available = new Map(candidates.map(file => [normalize(file), file]))
    for (const output of ['bilingual', 'japanese'] as const) {
      for (const extension of ['.ass', '.srt']) {
        const file = media ? available.get(normalize(subtitleOutputPath(media, output).replace(/\.ass$/, extension)))
          : [...downloaded.values()].find(track => track.output === output && path.extname(track.file).toLowerCase() === extension
            && available.has(normalize(track.file)) && loaded.has(normalize(track.file)))?.file
        if (file && !deleting.has(normalize(file)) && loaded.has(normalize(file))) return { file, output }
      }
    }
    return null
  }
  function savedAiSubtitle(id: string): SavedAiSubtitle | null {
    return !closed && session === id && deps.playback()?.sessionId === id ? savedAiFile : null
  }
  async function selectSavedAiSubtitle(id: string, saved: SavedAiSubtitle, signal: AbortSignal): Promise<SavedAiSubtitleSelection> {
    const source = deps.source(id)
    if (!await fs.lstat(saved.file).then(stat => stat.isFile(), () => false) || await fileError(saved.file)) {
      throw new Error('已保存的 AI 字幕文件不可读取，请刷新字幕列表后重试')
    }
    await deps.validate(source)
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      const playback = deps.playback()
      if (closed || playback?.sessionId !== id || playback.phase === 'error') throw new Error('播放会话已变化')
      const currentTracks = tracks()
      const track = currentTracks.find(track => track.type === 'sub' && track['external-filename']
        && normalize(track['external-filename']) === normalize(saved.file))
      if (track && playback.tracks.some(item => item.type === 'sub' && item.id === track.id)) {
        const previous = currentTracks.find(item => item.type === 'sub' && item.selected)?.id ?? null
        if (!track.selected) deps.select(id, track.id)
        return { ...saved, track: track.id, previous }
      }
      await delay(50, undefined, { signal })
    }
    throw new Error('播放器未能加载已保存的 AI 字幕')
  }
  function remember(choice: Choice, added?: string): void {
    intent++; pending = null
    const playback = deps.playback()
    if (!playback || closed) return
    explicitSession = playback.sessionId
    const source = deps.source(playback.sessionId)
    if (!isLocal(source)) return
    void ready.then(() => {
      if (choice.kind === 'file' && deleting.has(normalize(choice.file))) return
      const previous = entries[source.resumeKey] ?? { files: [] }
      entries[source.resumeKey] = { files: unique([...previous.files, ...(added ? [added] : [])]).slice(-128), choice }
      void persist()
    })
  }
  return {
    refresh: requestRefresh,
    async refreshOnline(id: string): Promise<void> {
      // Wait for a scan that may have read the directory before publication.
      await refreshPromise
      if (!closed && deps.playback()?.sessionId === id) await requestRefresh(true)
    },
    selectedSidecar(media?: string): string | null {
      const file = tracks().find(track => track.type === 'sub' && track.selected)?.['external-filename']
      if (!file) return null
      if (media) return normalize(path.dirname(file)) === normalize(path.dirname(media)) ? path.basename(file) : null
      for (const [name, entry] of downloaded) if (normalize(entry.file) === normalize(file)) return name
      return null
    },
    async selectOnlineSidecar(id: string, name: string, media: string | undefined, validate: () => Promise<void>): Promise<void> {
      if (closed || deps.playback()?.sessionId !== id) throw new Error('播放会话已变化')
      resetSession(id)
      // A later manual, AI or online selection wins, even while the server is validating the source.
      const epoch = ++intent
      pending = null
      await validate()
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const state = deps.playback()
        if (closed || epoch !== intent || state?.sessionId !== id || state.phase === 'error') throw new Error('播放会话或字幕选择已变化')
        const file = media ? path.join(path.dirname(media), name) : downloaded.get(name)?.file
        const track = file && tracks().find(item => item.type === 'sub' && item['external-filename']
          && normalize(item['external-filename']) === normalize(file))
        if (file && track && state.tracks.some(item => item.type === 'sub' && item.id === track.id)) {
          if (deleting.has(normalize(file))) throw new Error('字幕文件正在删除')
          deps.select(id, track.id)
          remember({ kind: 'file', file })
          return
        }
        await delay(50)
      }
      throw new Error('暂未找到该字幕轨道，请刷新同目录字幕后重试')
    },
    async refreshSaved(id: string, filename?: string): Promise<void> {
      await refreshPromise
      if (closed || deps.playback()?.sessionId !== id) return
      if (filename && loaded.has(normalize(filename))) {
        const epoch = intent
        const key = normalize(filename)
        const detachedAi = await deps.sidecarRemoved?.(filename)
        if (closed || deps.playback()?.sessionId !== id) return
        const selected = !detachedAi && tracks().some(track => track.type === 'sub' && track.selected && track['external-filename']
          && normalize(track['external-filename']) === key)
        await unload(filename)
        if (closed || deps.playback()?.sessionId !== id) return
        const playbackFile = await playbackFiles.prepare(filename)
        if (closed || deps.playback()?.sessionId !== id || loaded.has(key) || deleting.has(key)) return
        deps.add(id, playbackFile, selected && epoch === intent && epoch !== manualIntent)
        loaded.add(key)
      }
      await requestRefresh()
    },
    savedAiSubtitle,
    selectSavedAiSubtitle,
    restoreSavedAiSubtitle(id: string, selection: SavedAiSubtitleSelection): void {
      const playback = deps.playback()
      if (closed || playback?.sessionId !== id || playback.phase === 'error') return
      const current = tracks().find(track => track.type === 'sub' && track.selected)?.id ?? null
      if (current !== selection.track || current === selection.previous) return
      const previous = playback.tracks.some(track => track.type === 'sub' && track.id === selection.previous) ? selection.previous : null
      deps.select(id, previous)
    },
    files,
    deleteFile,
    fileRemoved,
    associateFiles,
    associate: (source: PlaybackSource, file: string) => associateFiles(source, [file]),
    notice: () => notice ?? storageError,
    selected(id: number | null): void {
      if (id === null) { remember({ kind: 'off' }); return }
      const track = tracks().find(track => track.type === 'sub' && track.id === id)
      if (!track || id === Number.MAX_SAFE_INTEGER) { intent++; pending = null; explicitSession = deps.playback()?.sessionId ?? null; return }
      const file = track['external-filename']
      remember(file ? { kind: 'file', file } : { kind: 'track', id, title: track.title ?? null, language: track.lang ?? null })
    },
    async manual(id: string, file: string): Promise<boolean> {
      if (closed || deps.playback()?.sessionId !== id) throw new Error('播放会话已变化')
      resetSession(id)
      const epoch = ++intent
      manualIntent = epoch
      pending = null
      const valid = (): boolean => !closed && epoch === intent && deps.playback()?.sessionId === id
      let playbackFile: string
      try {
        const error = await fileError(file)
        if (!valid()) return false
        if (error) throw new Error(error)
        const changed = await playbackFiles.changed(file)
        if (!valid()) return false
        if (changed) {
          await unload(file)
          if (!valid()) return false
        }
        playbackFile = await playbackFiles.prepare(file)
      } catch (cause) {
        if (!valid()) return false
        throw cause
      } finally { if (manualIntent === epoch) manualIntent = undefined }
      if (!valid()) return false
      const key = normalize(file)
      if (deleting.has(key)) throw new Error('字幕文件正在删除')
      const existing = tracks().find(track => track.type === 'sub' && track['external-filename']
        && normalize(track['external-filename']) === key)
      if (existing) deps.select(id, existing.id)
      else deps.add(id, playbackFile, true)
      loaded.add(key)
      remember({ kind: 'file', file }, file)
      return true
    },
    suppressSelection(): void { intent++; pending = null; explicitSession = deps.playback()?.sessionId ?? null },
    tick(state: PlaybackSnapshot | null): void {
      if (closed) return
      resetSession(state?.sessionId ?? null)
      if (!state || state.source === 'direct' || state.phase === 'opening' || state.phase === 'error') return
      if (!deps.readSidecars && !isLocal(deps.source(state.sessionId))) return
      if (!loading && !refreshPromise) { loading = true; void requestRefresh() }
      // A scan can start after the file picker closes but before conversion finishes.
      if (!pending || pending.intent !== intent || manualIntent === intent) return
      const choice = pending.choice
      const match = choice.kind === 'off' ? null : tracks().find(track => track.type === 'sub' && (choice.kind === 'file'
        ? track['external-filename'] && normalize(track['external-filename']) === normalize(choice.file)
        : track.id === choice.id && (track.title ?? null) === choice.title && (track.lang ?? null) === choice.language))
      if (choice.kind === 'off' || match) { pending = null; intent++; deps.select(state.sessionId, match?.id ?? null) }
      else if (Date.now() > pending.deadline) { pending = null; notice = '上次选择的字幕不可用，请重新选择' }
    },
    async close(): Promise<void> { closed = true; resetSession(null); await ready; await refreshPromise; await cleanup; await writes }
  }
}
