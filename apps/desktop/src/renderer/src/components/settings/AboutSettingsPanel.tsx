import { ExternalLink, GitFork, Heart, Library, ShieldCheck } from 'lucide-react'
import { APP_DISPLAY_NAME } from '@shared/appIdentity'
import appLogoUrl from '../../../../../../../resources/icon.svg'
import { api } from '../../api'
import { UI_ICON_MD, UI_ICON_SM } from '../iconDefaults'
import AppUpdatePanel from './AppUpdatePanel'
import Button from '../Button'
import { SettingsPanelTitle } from './SettingsPanel'
import { SettingsCard } from './SettingsPrimitives'
import styles from './AboutSettingsPanel.module.css'

const PROJECT_FACTS = [
  { label: '运行方式', value: '桌面应用' },
  { label: '技术栈', value: 'Electron · React · TypeScript · SQLite' },
  { label: '播放支持', value: '内置与外部播放器，软件不提供媒体内容' },
  { label: '数据存储', value: '本机或自建服务端，原始媒体由你管理' }
]

export default function AboutSettingsPanel(): JSX.Element {
  return (
    <div className={styles.root}>
      <SettingsCard as="section" className={styles.hero} aria-labelledby="about-app-title">
        <div className={styles.appMark}>
          <img src={appLogoUrl} alt="Javdex 软件图标" draggable={false} />
        </div>
        <div className={styles.heroCopy}>
          <h2 id="about-app-title">{APP_DISPLAY_NAME}</h2>
          <p>本地优先、插件驱动、可扩展的媒体库管理工具。</p>
        </div>
        <Button
          type="button"
          size="sm"
          onClick={() => void api.appUpdate.openProjectPage('project')}
        >
          <GitFork {...UI_ICON_SM} aria-hidden />
          GitHub 项目
          <ExternalLink {...UI_ICON_SM} aria-hidden />
        </Button>
      </SettingsCard>

      <AppUpdatePanel />

      <SettingsCard className={styles.sheet}>
        <section className={styles.project} aria-labelledby="about-project-title">
          <SettingsPanelTitle id="about-project-title" className={styles.sectionTitle}>
            <Library {...UI_ICON_MD} aria-hidden />
            项目信息
          </SettingsPanelTitle>
          <dl className={styles.factList}>
            {PROJECT_FACTS.map((item) => (
              <div key={item.label}>
                <dt>{item.label}</dt>
                <dd className="selectable-text">{item.value}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className={styles.terms} aria-labelledby="about-open-source-title">
          <SettingsPanelTitle id="about-open-source-title" className={styles.sectionTitle}>
            <ShieldCheck {...UI_ICON_MD} aria-hidden />
            开源与隐私
          </SettingsPanelTitle>
          <div className={styles.note}>
            <div className={styles.licenseHeading}>
              <h4>开源许可</h4>
              <button
                type="button"
                className={styles.licenseLink}
                aria-label="GPL-3.0-or-later，查看 GPL 许可证"
                onClick={() => void api.appUpdate.openProjectPage('license')}
              >
                GPL-3.0-or-later
                <ExternalLink {...UI_ICON_SM} aria-hidden />
              </button>
            </div>
            <p className="selectable-text">遵循 GPL v3 或后续版本，可按许可再分发，不提供任何保证。</p>
          </div>
          <div className={styles.note}>
            <h4>数据使用</h4>
            <p className="selectable-text">云端模型仅在你使用相关功能时接收请求内容。</p>
          </div>
        </section>
      </SettingsCard>

      <footer className={styles.footer}>
        <span>Copyright © 2026 Javdex</span>
        <span>
          <Heart {...UI_ICON_SM} aria-hidden /> 为本地媒体整理而构建
        </span>
      </footer>
    </div>
  )
}
