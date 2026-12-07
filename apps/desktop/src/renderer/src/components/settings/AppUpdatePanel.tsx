import SettingsFeedback from './SettingsFeedback'
import SettingsActionLabel from './SettingsActionLabel'
import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import type { UpdateCheckErrorCode, UpdateCheckState } from '@shared/updateTypes'
import { api } from '../../api'
import { UI_ICON_SM } from '../iconDefaults'
import Button from '../Button'
import SettingsPanel, { SettingsPanelHead, SettingsPanelTitle } from './SettingsPanel'
import styles from './AppUpdatePanel.module.css'

const ERROR_LABELS: Record<UpdateCheckErrorCode, string> = {
  'experimental-build': 'Linux 共享纹理实验包不参与正式版更新，请单独获取新的测试包',
  'network-unavailable': '无法连接更新服务器，请检查网络或代理设置',
  'rate-limited': 'GitHub 请求过于频繁，请稍后再试',
  'invalid-response': '更新服务器返回了无法识别的版本信息',
  'repository-unavailable': '暂时无法访问版本发布页',
  unknown: '检查更新失败，请稍后重试'
}

function formatCheckedAt(value?: string): string {
  if (!value) return '尚未检查'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '尚未检查'
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date)
}

function releaseSummary(notes: string): string {
  const line = notes
    .split(/\r?\n/)
    .map((item) => item.replace(/^#+\s*|^[-*]\s*/, '').trim())
    .find(Boolean)
  return line || '前往 GitHub 查看更新内容和下载文件。'
}

function hasReleaseNotes(notes: string): boolean {
  return notes.trim().length > 0
}

export default function AppUpdatePanel(): JSX.Element {
  const [state, setState] = useState<UpdateCheckState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void api.appUpdate.getState().then((next) => {
      if (active) setState(next)
    }).catch((reason) => { if (active) setError((reason as Error).message) })
    const unsubscribe = api.appUpdate.onStateChanged((next) => setState((current) =>
      next.status === 'checking' && current?.latestRelease
        ? { ...next, latestRelease: current.latestRelease }
        : next
    ))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const checking = busy || state?.status === 'checking'
  const available = state?.status === 'available' || (state?.status === 'checking' && Boolean(state.latestRelease))
  const ignored = Boolean(
    available && state?.latestRelease?.version === state?.ignoredVersion
  )
  const statusText = useMemo(() => {
    if (!state) return '正在读取版本信息…'
    if (checking) return '正在检查 GitHub Release…'
    if (available && state.latestRelease) {
      return ignored
        ? `版本 ${state.latestRelease.version} 已暂不提醒`
        : `发现新版本 ${state.latestRelease.version}`
    }
    if (state.status === 'up-to-date') return '当前已是最新版本'
    if (state.status === 'error' && state.errorCode) return ERROR_LABELS[state.errorCode]
    return '可手动检查 GitHub Release 中的最新版本'
  }, [available, checking, ignored, state])

  const runCheck = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try { setState(await api.appUpdate.check()) }
    catch (reason) { setError((reason as Error).message) }
    finally { setBusy(false) }
  }

  return (
    <SettingsPanel className={styles.panel} aria-labelledby="app-update-title">
      <SettingsPanelHead className={styles.panelHead} topAligned>
        <div>
          <SettingsPanelTitle id="app-update-title">版本更新</SettingsPanelTitle>
          <SettingsFeedback message={error || statusText} error={Boolean(error)} detail={error} />
        </div>
        <div className={styles.actions}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void api.appUpdate.openProjectPage('releases').catch((reason) => setError((reason as Error).message))}
          >
            所有版本与下载
            <ExternalLink {...UI_ICON_SM} aria-hidden />
          </Button>
          <Button type="button" size="sm" disabled={checking} onClick={() => void runCheck()}>
            <RefreshCw {...UI_ICON_SM} aria-hidden />
            <SettingsActionLabel reserve="检查更新">{checking ? '检查中' : '检查更新'}</SettingsActionLabel>
          </Button>
        </div>
      </SettingsPanelHead>

      <div className={styles.meta}>
        <span>当前版本 <strong>{state?.currentVersion ?? '—'}</strong></span>
        <span>更新来源 <strong>GitHub Releases</strong></span>
        <span>上次检查 <strong>{formatCheckedAt(state?.checkedAt)}</strong></span>
      </div>

      {available && state?.latestRelease ? (
        <div className={`${styles.release}${ignored ? ` ${styles.releaseIgnored}` : ''}`}>
          <div className={styles.releaseCopy}>
            <strong>{state.latestRelease.releaseName}</strong>
            <span className="selectable-text">{releaseSummary(state.latestRelease.releaseNotes)}</span>
          </div>
          <div className={styles.actions}>
            {!ignored ? (
              <Button
                type="button"

                size="sm"
                onClick={() => void api.appUpdate.ignoreVersion(state.latestRelease!.version).catch((reason) => setError((reason as Error).message))}
              >
                暂不提醒
              </Button>
            ) : null}
            <Button
              type="button"
              variant="primary"

              size="sm"
              title="在浏览器中打开 GitHub Release 下载页面"
              onClick={() => void api.appUpdate.openRelease().catch((reason) => setError((reason as Error).message))}
            >
              前往下载
              <ExternalLink {...UI_ICON_SM} aria-hidden />
            </Button>
          </div>
          {hasReleaseNotes(state.latestRelease.releaseNotes) ? (
            <details className={styles.releaseNotes}>
              <summary>查看更新说明</summary>
              <div className={`${styles.markdown} selectable-text`}>
                <ReactMarkdown
                  components={{
                    a: ({ href, children }) => (
                      <a
                        href={href}
                        onClick={(event) => {
                          event.preventDefault()
                          if (href) void api.externalLinks.open(href)
                        }}
                      >
                        {children}
                      </a>
                    )
                  }}
                >
                  {state.latestRelease.releaseNotes}
                </ReactMarkdown>
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </SettingsPanel>
  )
}
