import { defaultSubtitleSources, subtitleProviderNames, subtitleProviders, type SubtitleSources } from '@shared/desktop/onlineSubtitles'
import TextInput from '../TextInput'
import { useEffect, useId, useState } from 'react'
import { DEFAULT_NETWORK_SEEK_PREVIEW, type ThisComputerSettings } from '@shared/desktop/settings'
import { useLocation } from 'react-router-dom'
import { FolderOpen, Info } from 'lucide-react'
import { api } from '../../api'
import Button from '../Button'
import { useToast } from '../Toast'
import SettingsSwitchRow from '../SettingsSwitchRow'
import Modal from '../Modal'
import { UI_ICON_SM } from '../iconDefaults'
import { SegmentedControl, SegmentedOption } from '../SegmentedControl'
import { SettingsCard } from './SettingsPrimitives'
import SettingsFormActions from './SettingsFormActions'
import { useSettingsDraft } from '../../settings/useSettingsDraft'
import { useSettingsFormGuard } from '../../settings/SettingsLeaveGuard'
import SettingsFeedback from './SettingsFeedback'
import styles from './PlayerSettingsPanel.module.css'

function playerDraft(settings: ThisComputerSettings | null) {
  return {
    playerPath: settings?.playerPath ?? '',
    useSystemPlayer: settings?.useSystemPlayer ?? !settings?.playerPath,
    playerPreference: settings?.playerPreference ?? 'builtin',
    playbackRenderMode: settings?.playbackRenderMode ?? 'auto',
    resumePlayback: settings?.resumePlayback ?? true,
    filmAutoQueue: settings?.filmAutoQueue ?? false,
    rememberFilmQueue: settings?.rememberFilmQueue ?? true,
    filmAutomaticStart: settings?.filmAutomaticStart ?? 'start',
    filmCountdown: settings?.filmCountdown ?? true,
    noteMotion: settings?.noteMotion ?? true,
    noteNetworkHover: settings?.noteNetworkHover ?? true,
    networkSeekPreview: settings?.networkSeekPreview ?? DEFAULT_NETWORK_SEEK_PREVIEW
  } as const
}

export default function PlayerSettingsPanel(): JSX.Element {
  const playerHintId = useId()
  const playerModeHintId = useId()
  const renderModeHintId = useId()
  const playerProgramHintId = useId()
  const playerSourceLabelId = useId()
  const [savedSettings, setSavedSettings] = useState<ThisComputerSettings | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const playerForm = useSettingsDraft(playerDraft(savedSettings))
  const externalPlayer = playerForm.draft.playerPreference === 'external'
  const remoteCatalog = savedSettings?.mode === 'remote'
  const useSystemPlayer = playerForm.draft.useSystemPlayer && !remoteCatalog
  const manualExternal = externalPlayer && !useSystemPlayer
  const missingPlayerPath = externalPlayer && !playerForm.draft.playerPath.trim() && !useSystemPlayer
  const toast = useToast()
  const [clearProgress, setClearProgress] = useState(false)
  const [savingPlayer, setSavingPlayer] = useState(false)
  const [pickingPlayer, setPickingPlayer] = useState(false)
  const [playerError, setPlayerError] = useState<string | null>(null)
  const playerSourceDisabled = savingPlayer || pickingPlayer || !savedSettings

  useEffect(() => {
    let cancelled = false
    void api.thisComputer.get()
      .then(settings => { if (!cancelled) setSavedSettings(settings) })
      .catch(reason => { if (!cancelled) setLoadError(String(reason?.message ?? reason)) })
    return () => { cancelled = true }
  }, [loadAttempt])

  const choosePlayer = async (): Promise<void> => {
    setPickingPlayer(true)
    setPlayerError(null)
    try {
      const selected = await api.thisComputer.pickPlayer(playerForm.draft.playerPath.trim() || null)
      if (selected) playerForm.setDraft(current => ({ ...current, playerPath: selected }))
    } catch (reason) {
      setPlayerError((reason as Error).message)
    } finally {
      setPickingPlayer(false)
    }
  }

  const savePlayer = async (): Promise<boolean> => {
    const submitted = { ...playerForm.draft }
    if (missingPlayerPath) {
      setPlayerError(remoteCatalog ? '远程影片请选择支持网络播放的播放器程序。' : '请选择或输入外部播放器的程序路径后再保存。')
      return false
    }
    setSavingPlayer(true)
    setPlayerError(null)
    try {
      const result = await api.thisComputer.update({
        ...submitted,
        playerPath: submitted.playerPath.trim() || null
      })
      setSavedSettings(result.settings)
      playerForm.accept(playerDraft(result.settings), submitted)
      return true
    } catch (reason) {
      setPlayerError((reason as Error).message)
      return false
    } finally {
      setSavingPlayer(false)
    }
  }
  const resetPlayer = (): void => {
    playerForm.reset()
    setPlayerError(null)
  }
  useSettingsFormGuard({
    label: '播放器', dirty: playerForm.dirty,
    busy: savingPlayer || pickingPlayer,
    save: savePlayer, discard: resetPlayer
  })

  if (loadError) {
    return (
      <SettingsCard as="section" aria-label="播放器" title="播放器" actions={
        <Button size="sm" onClick={() => { setLoadError(null); setLoadAttempt(value => value + 1) }}>重新读取</Button>
      }>
        <SettingsFeedback message="无法读取此电脑的播放器设置，请重试。" detail={loadError} error />
      </SettingsCard>
    )
  }

  return (
    <>
      <SettingsCard as="section" aria-label="播放器" title="播放器" className={styles.card}
        hint="仅影响此电脑。播放方式和内置播放模式从下一次播放生效。"
        actions={
          <SettingsFormActions placement="header" dirty={playerForm.dirty} saving={savingPlayer}
            disabled={pickingPlayer || !savedSettings}
            saveDisabled={missingPlayerPath}
            idleLabel={savedSettings ? '已保存' : '读取中…'}
            error={playerError} conflict={playerForm.conflict}
            onSave={() => void savePlayer()} onCancel={resetPlayer} />
        }>
        <div className={styles.playerRows}>
          <div className={styles.playerRow}>
            <span className={styles.playerFieldLabel}>默认播放方式</span>
            <div className={styles.playerRowContent}>
              <SegmentedControl variant="subtle" className={styles.playerModes} aria-label="默认播放方式" aria-describedby={playerModeHintId}>
                {([
                  ['builtin', '内置播放器'], ['external', '外部播放器']
                ] as const).map(([value, label]) => <SegmentedOption key={value} className={styles.playerModeOption}
                  selected={playerForm.draft.playerPreference === value}
                  disabled={savingPlayer || !savedSettings}
                  onClick={() => {
                    setPlayerError(null)
                    playerForm.setDraft(current => ({ ...current, playerPreference: value }))
                  }}>{label}</SegmentedOption>)}
              </SegmentedControl>
              <p id={playerModeHintId} className={styles.playerNote}>{externalPlayer
                ? '通过此电脑上的播放程序打开影片。'
                : '内置播放支持本机与远程媒体库的影片文件。'}</p>
            </div>
          </div>
          <div className={styles.playerRow}>
            <span className={styles.playerFieldLabel}>内置播放模式</span>
            <div className={styles.playerRowContent}>
              <SegmentedControl variant="subtle" className={styles.playerModes} aria-label="内置播放模式" aria-describedby={renderModeHintId}>
                {([['auto', '自动'], ['gpu', 'GPU'], ['cpu', 'CPU 兼容']] as const).map(([value, label]) =>
                  <SegmentedOption key={value} className={styles.playerModeOption} selected={playerForm.draft.playbackRenderMode === value}
                    disabled={savingPlayer || !savedSettings}
                    onClick={() => playerForm.setDraft(current => ({ ...current, playbackRenderMode: value }))}>{label}</SegmentedOption>)}
              </SegmentedControl>
              <p id={renderModeHintId} className={styles.playerNote}>自动模式检查 GPU 画面通路，失败时切换到 CPU；GPU 模式失败时报告原因，CPU 兼容使用软件解码和绘制。保存后重开影片生效。</p>
            </div>
          </div>
          <div className={styles.playerRow}>
            <div className={styles.playerRowLabel}>
              <span id={playerSourceLabelId} className={styles.playerFieldLabel}>外部播放器来源</span>
              {!externalPlayer ? <span className={styles.playerNote}>备用配置</span> : null}
            </div>
            <div className={styles.playerRowContent}>
              {!remoteCatalog ? <SegmentedControl variant="subtle" className={styles.playerModes}
                aria-labelledby={playerSourceLabelId} aria-describedby={playerProgramHintId}>
                {([[true, '使用系统默认'], [false, '手动指定']] as const).map(([system, label]) =>
                  <SegmentedOption key={label} className={styles.playerModeOption} selected={useSystemPlayer === system}
                    disabled={playerSourceDisabled} onClick={() => {
                      setPlayerError(null)
                      playerForm.setDraft(current => ({ ...current, useSystemPlayer: system }))
                    }}>{label}</SegmentedOption>)}
              </SegmentedControl> : null}
              {!useSystemPlayer ? <div className={styles.playerInputRow}>
                <TextInput
                  density="workspace"
                  value={playerForm.draft.playerPath}
                  disabled={playerSourceDisabled}
                  spellCheck={false}
                  placeholder="选择程序或输入绝对路径"
                  aria-label="外部播放器程序路径"
                  aria-required={externalPlayer}
                  aria-describedby={`${playerProgramHintId} ${playerHintId}`}
                  onChange={(event) => {
                    setPlayerError(null)
                    playerForm.setDraft(current => ({ ...current, playerPath: event.target.value }))
                  }}
                />
                <Button size="sm" className={styles.playerPickButton} disabled={playerSourceDisabled}
                  onClick={() => void choosePlayer()}>
                  <FolderOpen {...UI_ICON_SM} aria-hidden />
                  选择程序
                </Button>
              </div> : null}
              <p id={playerProgramHintId} className={styles.playerNote}>{useSystemPlayer
                ? '本机视频按文件关联打开，STRM 和视频直链使用内置播放器。'
                : remoteCatalog ? '远程原片需要能打开网络取流链接的播放器。'
                : missingPlayerPath ? '请选择程序或输入绝对路径。'
                : '本机视频统一交给指定程序打开。'}</p>
            </div>
          </div>
          <div className={styles.playerResumeRow}>
            <SettingsSwitchRow title="保存续播进度" description={manualExternal
              ? '仅适用于内置播放器。外部播放器自行管理续播进度。'
              : '内置播放器的续播位置仅保存在此电脑。关闭并保存后，当前播放立即停止记录，已有进度保留。'}
              checked={playerForm.draft.resumePlayback} disabled={manualExternal || savingPlayer || !savedSettings}
              onChange={resumePlayback => playerForm.setDraft(current => ({ ...current, resumePlayback }))} />
          </div>
          <div className={styles.playerResumeRow}>
            <SettingsSwitchRow title="点击播放时自动连播当前列表" description="仅适用于内置播放器。从列表进入影片详情时，也会按原列表的顺序连播。"
              checked={playerForm.draft.filmAutoQueue} disabled={savingPlayer || !savedSettings}
              onChange={filmAutoQueue => playerForm.setDraft(current => ({ ...current, filmAutoQueue }))} />
          </div>
          <div className={styles.playerResumeRow}>
            <SettingsSwitchRow title="退出后记住播放队列" description="关闭并保存后，清除此电脑为所有资料库保存的队列。当前队列可用至退出。"
              checked={playerForm.draft.rememberFilmQueue} disabled={savingPlayer || !savedSettings}
              onChange={rememberFilmQueue => playerForm.setDraft(current => ({ ...current, rememberFilmQueue }))} />
          </div>
          <div className={styles.playerRow}>
            <span className={styles.playerFieldLabel}>自动切换影片时的起播方式</span>
            <div className={styles.playerRowContent}>
              <SegmentedControl variant="subtle" className={styles.playerModes} aria-label="自动切换影片时的起播方式">
                {([['start', '从头播放'], ['resume', '自动续播'], ['ask', '每次询问']] as const).map(([value, label]) =>
                  <SegmentedOption key={value} className={styles.playerModeOption} selected={playerForm.draft.filmAutomaticStart === value}
                    disabled={savingPlayer || !savedSettings}
                    onClick={() => playerForm.setDraft(current => ({ ...current, filmAutomaticStart: value }))}>{label}</SegmentedOption>)}
              </SegmentedControl>
              <p className={styles.playerNote}>手动换片沿用普通播放的续播选择。关闭保存续播进度后，统一从头播放。</p>
            </div>
          </div>
          <div className={styles.playerResumeRow}>
            <SettingsSwitchRow title="下一部播放倒计时" description="自动换片前显示 5 秒预告，可立即播放或取消连播。"
              checked={playerForm.draft.filmCountdown} disabled={savingPlayer || !savedSettings}
              onChange={filmCountdown => playerForm.setDraft(current => ({ ...current, filmCountdown }))} />
          </div>
          <div className={styles.playerResumeRow}>
            <SettingsSwitchRow title="网络视频预览"
              description="允许进度条和笔记预览读取远程原片、STRM 和视频直链。关闭后仍可查看已保存的截图。"
              checked={playerForm.draft.networkSeekPreview} disabled={savingPlayer || !savedSettings}
              onChange={networkSeekPreview => playerForm.setDraft(current => ({ ...current, networkSeekPreview }))} />
          </div>
          <div className={styles.playerResumeRow}>
            <SettingsSwitchRow title="笔记动态预览" description="在缩略图、时间或标记上停留片刻，静音循环预览片段开头。"
              checked={playerForm.draft.noteMotion} disabled={savingPlayer || !savedSettings}
              onChange={noteMotion => playerForm.setDraft(current => ({ ...current, noteMotion }))} />
          </div>
          <div className={styles.playerResumeRow}>
            <SettingsSwitchRow title="网络来源自动动态预览" description="自动预览会额外消耗流量。关闭后可用预览按钮手动触发。"
              checked={playerForm.draft.noteNetworkHover}
              disabled={savingPlayer || !savedSettings || !playerForm.draft.noteMotion || !playerForm.draft.networkSeekPreview}
              onChange={noteNetworkHover => playerForm.setDraft(current => ({ ...current, noteNetworkHover }))} />
          </div>
          <div className={styles.playerMaintenanceRow}>
            <div className={styles.playerMaintenanceCopy}>
              <span className={styles.playerRowTitle}>笔记缩略图</span>
              <p className={styles.playerNote}>起点画面仅缓存在此电脑的内存中，退出应用后自动清除。</p>
            </div>
            <Button size="sm" className={styles.playerClearButton} aria-label="清除笔记缩略图缓存" onClick={async () => {
              try {
                await api.playback.notePreview({ action: 'clear' })
                toast.show('已清除笔记缩略图缓存', 'success')
              } catch (error) { toast.show((error as Error).message, 'error') }
            }}>清除缓存</Button>
          </div>
          <div className={styles.playerMaintenanceRow}>
            <div className={styles.playerMaintenanceCopy}>
              <span className={styles.playerRowTitle}>本机续播记录</span>
              <p className={styles.playerNote}>清除此电脑所有资料库的续播位置，影片和资料保留。</p>
            </div>
            <Button size="sm" variant="dangerGhost" className={styles.playerClearButton}
              aria-label="清除全部本机续播进度" onClick={() => setClearProgress(true)}>清除进度</Button>
          </div>
        </div>
        <p id={playerHintId} className={styles.playerFooter}><Info {...UI_ICON_SM} />
          <span>视频直链和 STRM 视频流可用内置播放器或手动指定的网络播放器打开。</span>
        </p>
      </SettingsCard>
      {savedSettings && <SubtitleSourcesCard value={savedSettings.onlineSubtitleSources ?? defaultSubtitleSources} onSaved={setSavedSettings} />}
      {clearProgress && <Modal title="清除全部本机续播进度" layout="impact" confirmText="清除进度" danger onCancel={() => setClearProgress(false)}
        onConfirm={async () => { await api.playback.clearProgress({ scope: 'all' }); setClearProgress(false) }}>
        <p>清除此电脑所有资料库的续播位置，无法撤销。影片和资料保留。当前播放会话停止保存进度；之后的新播放仍按已保存的设置执行。</p>
      </Modal>}
    </>
  )
}

function SubtitleSourcesCard({ value, onSaved }: { value: SubtitleSources; onSaved(settings: ThisComputerSettings): void }) {
  const { hash } = useLocation()
  useEffect(() => {
    if (hash !== '#online-subtitles') return
    const card = document.getElementById('online-subtitles')
    const scroller = card?.closest<HTMLElement>('[data-settings-scroll-region]')
    if (card && scroller) scroller.scrollTop += card.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  }, [hash])
  const form = useSettingsDraft(value)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const result = await api.thisComputer.update({ onlineSubtitleSources: form.draft })
      onSaved(result.settings)
      form.accept(result.settings.onlineSubtitleSources ?? form.draft, form.draft)
      return true
    } catch (cause) {
      setError((cause as Error).message)
      return false
    } finally { setSaving(false) }
  }
  const reset = () => { form.reset(); setError(null) }
  useSettingsFormGuard({ label: '在线字幕来源', dirty: form.dirty, busy: saving, save, discard: reset })
  return <SettingsCard as="section" id="online-subtitles" aria-label="在线字幕来源" title="在线字幕来源"
    hint="本机与远程资料库共用。手动搜索时，仅向开启的来源发送搜索框中的关键词。"
    actions={<SettingsFormActions placement="header" dirty={form.dirty} saving={saving} error={error} conflict={form.conflict}
      saveLabel="保存来源" onSave={() => void save()} onCancel={reset} />}>
    <div className={styles.subtitleSources}>
      {subtitleProviders.map(provider => (
        <div key={provider} className={styles.subtitleSource}>
          <SettingsSwitchRow
            title={subtitleProviderNames[provider]}
            description={provider === 'xunlei' ? '按字幕文件显示搜索结果' : '展开搜索结果后选择语言'}
            checked={form.draft[provider]} disabled={saving}
            onChange={enabled => form.setDraft(current => ({ ...current, [provider]: enabled }))}
          />
        </div>
      ))}
    </div>
  </SettingsCard>
}
