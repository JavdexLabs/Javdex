import { useEffect, useRef, useState } from 'react'
import { Captions, Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, Clock3, Download,
  FileVideo, Info, Languages, Search } from 'lucide-react'
import { Link } from 'react-router-dom'
import { subtitleLanguages, subtitleProviderNames, type OnlineCandidate, type OnlineSaveAction, type OnlineSaveResult,
  type OnlineSubtitleContext, type OnlineSubtitlePlayback, type SubtitleProvider, type SubtitleVariant } from '@shared/desktop/onlineSubtitles'
import type { PlaybackTarget } from '@shared/desktop/playback'
import { api } from '../api'
import Button from '../components/Button'
import EmptyState from '../components/EmptyState'
import Modal from '../components/Modal'
import SelectControl from '../components/SelectControl'
import Spinner from '../components/Spinner'
import { UI_ICON, UI_ICON_MD, UI_ICON_SM } from '../components/iconDefaults'
import SettingsActionLabel from '../components/settings/SettingsActionLabel'
import TextInput from '../components/TextInput'
import { settingsPath } from '../settings/settingsRoutes'
import { emptyFilters, filteredResults } from './onlineSubtitleResults'
import { playbackTime } from './playbackTime'
import styles from './OnlineSubtitlePanel.module.css'

interface Props {
  target: PlaybackTarget
  active: boolean
  removedFile?: { name: string }
  onSaved(): void
  onClose(): void
  onSettings?: () => void
  onGenerate(): void
}
interface SourceResult { rows?: OnlineCandidate[]; error?: string }
interface ActionState { busy?: boolean; result?: OnlineSaveResult; error?: string; expanded?: boolean }
interface DetailState { open: boolean; busy?: boolean; error?: string }
const reason = (error: unknown) => error instanceof Error ? error.message : '请求失败，请重试'

export default function OnlineSubtitlePanel(props: Props) {
  const { target, active, onSettings, onClose } = props
  const [context, setContext] = useState<OnlineSubtitleContext>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let stopped = false, id: string | undefined
    const release = (value: string) => { void api.playback.closeOnlineSubtitles(value).catch(() => {}) }
    void api.playback.openOnlineSubtitles(target).then(value => {
      if (stopped) return release(value.id)
      id = value.id
      setContext(value)
    }).catch(cause => { if (!stopped) setError(reason(cause)) })
    return () => { stopped = true; if (id) release(id) }
  }, [target, attempt])
  return <section aria-label="在线字幕" className={styles.root} hidden={!active}>
    {error ? <EmptyState variant="fill" title="无法读取片源" description={error}>
      <Button size="sm" onClick={() => { setError(''); setAttempt(n => n + 1) }}>重新读取</Button></EmptyState>
      : !context ? <EmptyState variant="fill" loading title="正在读取片源…" />
        : context.providers.length === 0 ? <EmptyState variant="fill" icon={<Captions />} title="未开启在线字幕来源"
          description="在播放器设置中开启迅雷或字幕猫，即可搜索字幕。">
          {onSettings ? <Button size="sm" onClick={onSettings}>前往设置</Button>
            : <Link draggable={false} onClick={onClose} to={settingsPath('storage', 'player') + '#online-subtitles'}>前往设置</Link>}
        </EmptyState> : <SearchPanel {...props} context={context} />}
  </section>
}

function SearchPanel({ context, active, onGenerate, onSaved, removedFile }: Props & { context: OnlineSubtitleContext }) {
  const [keyword, setKeyword] = useState(context.code)
  const [submitted, setSubmitted] = useState('')
  const [results, setResults] = useState<Partial<Record<SubtitleProvider, SourceResult>>>({})
  const [filters, setFilters] = useState(emptyFilters)
  const [showOthers, setShowOthers] = useState(false)
  const [details, setDetails] = useState<Record<string, DetailState>>({})
  const [actions, setActions] = useState<Record<string, ActionState>>({})
  const [playback, setPlayback] = useState<OnlineSubtitlePlayback | null>(null)
  const [conflictId, setConflictId] = useState<string>()
  const sequence = useRef(0)
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!removedFile) return
    setActions(previous => Object.fromEntries(Object.entries(previous).filter(([, { result }]) =>
      result?.status !== 'saved' || result.name !== removedFile.name)))
  }, [removedFile])
  const hasSaved = Object.values(actions).some(action => action.result?.status === 'saved')
  useEffect(() => {
    if (!active || !hasSaved) return
    let stopped = false
    const check = () => api.playback.onlineSubtitlePlayback(context.id)
      .then(value => { if (!stopped) setPlayback(value) })
      .catch(() => { if (!stopped) setPlayback(null) })
    void check()
    const timer = setInterval(() => void check(), 1000)
    return () => { stopped = true; clearInterval(timer) }
  }, [active, hasSaved, context.id])

  async function query(provider: SubtitleProvider, text: string) {
    const epoch = sequence.current
    setResults(previous => ({ ...previous, [provider]: {} }))
    try {
      const rows = await api.playback.searchOnlineSubtitles(context.id, provider, text)
      if (epoch === sequence.current) setResults(previous => ({ ...previous, [provider]: { rows } }))
    } catch (cause) {
      if (epoch === sequence.current) setResults(previous => ({ ...previous, [provider]: { error: reason(cause) } }))
    }
  }
  function search() {
    const text = keyword.trim()
    if (!text) return
    sequence.current++
    setSubmitted(text); setResults({}); setShowOthers(false); setActions({}); setDetails({}); setConflictId(undefined)
    if (scroll.current) scroll.current.scrollTop = 0
    for (const provider of context.providers) void query(provider, text)
  }
  async function expand(row: OnlineCandidate) {
    const id = row.id
    const epoch = sequence.current
    if (row.variants) {
      setDetails(prev => ({ ...prev, [id]: { open: !prev[id]?.open } }))
      return
    }
    setDetails(prev => ({ ...prev, [id]: { open: true, busy: true } }))
    try {
      const variants = await api.playback.onlineSubtitleLanguages(context.id, id)
      if (epoch !== sequence.current) return
      setResults(prev => ({ ...prev, subtitlecat: { rows: prev.subtitlecat?.rows?.map(r => r.id === id ? { ...r, variants } : r) } }))
      setDetails(prev => ({ ...prev, [id]: { open: true } }))
    } catch (cause) {
      if (epoch === sequence.current) setDetails(prev => ({ ...prev, [id]: { open: true, error: reason(cause) } }))
    }
  }
  async function run(id: string, action: OnlineSaveAction | 'use') {
    const epoch = sequence.current
    const previous = actions[id]?.result
    const update = (data: ActionState) => {
      if (epoch === sequence.current) setActions(prev => ({ ...prev, [id]: data }))
    }
    update({ busy: true, result: previous })
    try {
      if (action === 'use') {
        if (!playback) throw new Error('播放会话已结束')
        await api.playback.useOnlineSubtitle(context.id, id, playback.sessionId)
        update({ result: previous })
        return
      }
      const result = await api.playback.saveOnlineSubtitle(context.id, id, action)
      if (result.status === 'saved') onSaved()
      if (epoch !== sequence.current) return
      // Another concurrent download must never replace a confirmation in progress.
      if (result.status === 'conflict') setConflictId(current => current ?? id)
      update({ result: result.status === 'cancelled' ? previous : result })
    } catch (cause) { update({ result: previous, error: reason(cause) }) }
  }
  function fileMessage(file: SubtitleVariant) {
    const state = actions[file.id]
    return state?.error || (state?.result && 'message' in state.result ? state.result.message : '')
  }
  function fileDetails(file: SubtitleVariant) {
    return actions[file.id]?.expanded && <div className={styles.error}>{fileMessage(file)}</div>
  }
  function fileAction(file: SubtitleVariant) {
    const { id } = file
    const { busy, error, result, expanded } = actions[id] ?? {}
    const saved = result?.status === 'saved'
    const selected = saved && playback?.selected === result.name
    const message = fileMessage(file)
    const summary = error ? '操作失败' : result?.status === 'uncertain' ? '待核对' : '无法写入'
    const action = result?.status === 'uncertain' ? 'verify' : result?.status === 'unavailable' ? 'save-as' : saved ? 'use' : 'download'
    return <div className={styles.action}>
      {message && <Button size="sm" variant="ghost" aria-expanded={!!expanded} aria-label={summary + '，查看详情'} title={message}
        onClick={() => setActions(prev => ({ ...prev, [id]: { ...prev[id], expanded: !expanded } }))}>
        <span className={styles.error} role="alert">{summary}</span>{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </Button>}
      {saved && !message && <span role="status" className={styles.saved} title={result.name}><Check size={14} />
        {selected ? '使用中' : result.existing ? '已存在' : '已下载'}</span>}
      {result?.status === 'exported' ? <span className={styles.muted}>已另存到本机，未关联</span>
        : (!saved || playback && !selected) &&
        <Button size="sm" busy={busy} className={styles.fileButton}
          onClick={() => result?.status === 'conflict' ? setConflictId(id) : void run(id, action)}>
          <SettingsActionLabel reserve="另存到本机">
            {action === 'verify' ? '核对并重试' : action === 'save-as' ? '另存到本机' : action === 'use' ? '立即使用'
              : result?.status === 'conflict' ? '处理冲突' : error ? '重试' : <span className={styles.download}><Download size={14} />下载</span>}
          </SettingsActionLabel>
        </Button>}
    </div>
  }
  const all = context.providers.flatMap(provider => results[provider]?.rows ?? [])
  const candidate = conflictId && all.find(row => row.variants?.some(file => file.id === conflictId))
  const conflict = conflictId && actions[conflictId]?.result
  const pending = submitted && context.providers.some(provider => !results[provider]?.rows && !results[provider]?.error)
  const empty = submitted && context.providers.every(provider => results[provider]?.rows?.length === 0)
  const rows = filteredResults(all, context, filters)
  const hidden = rows.filter(item => item.otherDisc).length
  const visible = showOthers ? rows : rows.filter(item => !item.otherDisc)
  return <>
    <div className={styles.target}>
      <FileVideo {...UI_ICON} /><strong title={context.version}>{context.version}</strong>
      {context.disc && <span>CD{context.disc}</span>}<bdi title={context.name}>{context.name}</bdi>
    </div>
    <form className={styles.query} onSubmit={event => { event.preventDefault(); search() }}>
      <TextInput type="search" aria-label="字幕关键词" placeholder="输入番号或片名" maxLength={160} autoComplete="off" autoFocus={active}
        spellCheck={false} value={keyword} onChange={event => setKeyword(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault() }} />
      <Button variant="primary" type="submit" disabled={!keyword.trim()}><Search {...UI_ICON} />搜索</Button>
    </form>
    <div className={styles.filters}>
      <SelectControl aria-label="字幕来源" value={filters.provider} onChange={e => setFilters({ ...filters, provider: e.target.value })}>
        <option value="">全部来源</option>
        {context.providers.map(key => <option key={key} value={key}>{subtitleProviderNames[key]}</option>)}
      </SelectControl>
      <SelectControl aria-label="字幕语言" value={filters.language} onChange={e => setFilters({ ...filters, language: e.target.value })}>
        <option value="">全部语言</option>
        {Object.entries(subtitleLanguages).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </SelectControl>
      <SelectControl aria-label="字幕格式" value={filters.format} onChange={e => setFilters({ ...filters, format: e.target.value })}>
        <option value="">全部格式</option><option value="srt">SRT</option><option value="ass">ASS</option>
      </SelectControl>
    </div>
    <div className={styles.results}>
      <div className={styles.progress} aria-live="polite">
        <strong className={styles.count}>{submitted ? `显示 ${visible.length} 条` : '搜索来源'}</strong>
        {context.providers.map(provider => {
          const result = results[provider]
          const name = subtitleProviderNames[provider]
          if (result?.error) return <div key={provider} className={styles.failure}>
            <details>
              <summary><CircleAlert {...UI_ICON_MD} />{name}失败<ChevronDown {...UI_ICON_SM} className={styles.chevron} /></summary>
              <div className={styles.error}>{result.error}</div>
            </details>
            <Button size="sm" variant="ghost" aria-label={'重试' + name}
              disabled={keyword.trim() !== submitted} onClick={() => void query(provider, submitted)}>重试</Button>
          </div>
          return <div key={provider} className={styles.source}>
            {!submitted || result?.rows ? <CircleCheck {...UI_ICON_MD} /> : <Spinner size="sm" aria-hidden />}
            {name}{result?.rows ? ` ${result.rows.length} 条` : submitted ? ' 搜索中…' : ''}
          </div>
        })}
        {hidden > 0 && <Button size="sm" variant="ghost" onClick={() => setShowOthers(!showOthers)} aria-expanded={showOthers}>
          {showOthers ? '隐藏' : '显示'}其他分盘（{hidden}）{showOthers ? <ChevronDown {...UI_ICON_MD} /> : <ChevronRight {...UI_ICON_MD} />}
        </Button>}
      </div>
      <div ref={scroll} className={styles.list} role="region" aria-label="字幕搜索结果" tabIndex={0}>
        {!submitted ? <EmptyState variant="fill" icon={<Search />} title="按番号或片名搜索字幕"
          description="仅向已启用的来源发送关键词，不上传影片或路径。" />
          : empty ? <EmptyState variant="fill" icon={<Captions />} title="没有找到字幕" description="试试其他关键词，或为当前片源生成 AI 字幕。">
            <Button size="sm" onClick={onGenerate}>前往 AI 生成</Button></EmptyState>
            : !visible.length && <EmptyState variant="fill" loading={!!pending}
              title={pending ? '正在搜索字幕…' : !all.length ? '部分来源未能完成搜索' : rows.length ? '仅找到其他分盘的字幕' : '没有符合筛选条件的字幕'}>
              {all.length > 0 && !rows.length && <Button size="sm" onClick={() => setFilters(emptyFilters)}>清除筛选</Button>}
            </EmptyState>}
        {visible.map(({ row, files, otherDisc }) => {
          const detail = details[row.id]
          const grouped = row.provider === 'subtitlecat'
          const file = !grouped && files?.[0]
          return <article className={styles.row} key={row.id} aria-label={row.name}>
            <div className={styles.line}>
              <span className={styles.format}>{file ? file.format.toUpperCase() : <Languages {...UI_ICON} />}</span>
              <div className={styles.meta}>
                <strong title={row.name}><bdi>{row.name}</bdi></strong>
                <div className={styles.tags}>
                  {file && <span className={styles.language} title={file.label}>{file.label}</span>}
                  <span>{subtitleProviderNames[row.provider]}</span>
                  {row.duration != null && <time><Clock3 {...UI_ICON_SM} />{playbackTime(row.duration)}</time>}
                  {row.disc && <span data-warn={otherDisc}>CD{row.disc}</span>}
                  {context.disc && !row.disc && <small>未标明分盘</small>}
                  {row.codeMatch === false && <small>可能不匹配</small>}
                </div>
              </div>
              {grouped && <Button size="sm" variant="ghost" aria-expanded={!!detail?.open} busy={detail?.busy} onClick={() => void expand(row)}>
                {detail?.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {detail?.error ? '重试' : !files ? '展开查看语言' : files.length + ' 种字幕'}
              </Button>}
              {file && fileAction(file)}
            </div>
            {file && fileDetails(file)}
            {detail?.error && <div className={styles.error} role="alert">{detail.error}</div>}
            {grouped && detail?.open && files && <div className={styles.variants}>
              {!files.length && <span className={styles.muted}>暂无可下载的字幕</span>}
              {files.map(variant => <div key={variant.id}>
                <div className={styles.line}>
                  <div className={styles.tags}><span className={styles.language}>{variant.label}</span><span>{variant.format.toUpperCase()}</span></div>
                  {fileAction(variant)}
                </div>
                {fileDetails(variant)}
              </div>)}
            </div>}
          </article>
        })}
      </div>
    </div>
    <div className={styles.note}><Info {...UI_ICON_MD} />
      {playback?.ai ? '立即使用会关闭 AI 字幕显示，后台生成继续。' : '下载到片源同目录，保留已有字幕。支持 4 MiB 以内的 SRT 和 ASS 文件。'}
    </div>
    {active && candidate && conflictId && conflict && conflict.status === 'conflict' && <Modal title="已存在同名字幕" layout="impact" confirmText="保留两份"
      onCancel={() => setConflictId(undefined)} onConfirm={() => { setConflictId(undefined); void run(conflictId, 'keep-both') }}>
      <p className={styles.filename}>{subtitleProviderNames[candidate.provider]} · <bdi>{candidate.name}</bdi></p>
      <p className={styles.filename}><bdi>{conflict.name}</bdi> 与本次下载内容不同。</p>
      <p>保留两份会为新字幕添加文件标识，原字幕保持不变。</p>
    </Modal>}
  </>
}
