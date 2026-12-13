import { CircleCheck, FileVideo, Keyboard, MonitorPlay } from 'lucide-react'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import { UI_ICON_MD } from '../components/iconDefaults'
import PlaybackSettingsSection from './PlaybackSettingsSection'
import styles from './PlaybackSettings.module.css'

function recoveryLabel(reason: string): string {
  if (reason === 'DISPLAY_SELF_TEST_FAILED') return 'GPU 画面通道检查未通过'
  if (reason === 'DISPLAY_SELF_TEST_TIMEOUT' || reason === 'RECEIVER_NOT_READY') return '等待 GPU 画面超时'
  if (reason === 'TEXTURE_IMPORT_FAILED' || reason === 'FRAME_CHANNEL_FAILED') return '共享画面传输失败'
  if (reason === 'GPU_PROCESS_EXITED') return 'GPU 进程退出'
  if (reason === 'HELPER_INITIALIZATION_TIMEOUT') return 'GPU 播放运行库初始化超时'
  if (reason === 'HELPER_HEARTBEAT_TIMEOUT' || reason === 'FRAME_RELEASE_TIMEOUT') return 'GPU 播放通道未响应'
  return '当前 GPU 播放路径不可用'
}

const shortcuts = [
  ['播放 / 暂停', ['Space']],
  ['跳转 5 秒', ['←', '/', '→']],
  ['跳转 30 秒', ['Shift', '+', '←', '/', '→']],
  ['音量 ±5%', ['↑', '/', '↓']],
  ['静音', ['M']],
  ['全屏', ['F']],
  ['返回', ['Esc']]
] as const

export default function PlaybackInfo({ info, sourceLabel }: {
  info: PlaybackSnapshot['info']
  sourceLabel: string
}): JSX.Element {
  const diagnostics = info.playbackDiagnostics
  const decoder = info.hardwareDecoder === 'no' ? '软件解码' : info.hardwareDecoder || '未知'
  return <>
    <PlaybackSettingsSection icon={FileVideo} title="媒体信息" trailing={<span>{sourceLabel}</span>}>
      <dl className={styles.properties}>
        <dt>分辨率</dt><dd>{info.width || info.height ? `${info.width ?? '?'} × ${info.height ?? '?'}` : '未知'}</dd>
        <dt>视频编码</dt><dd>{info.videoCodec ?? '未知'}</dd>
        <dt>音频编码</dt><dd>{info.audioCodec ?? '无'}</dd>
      </dl>
    </PlaybackSettingsSection>
    <PlaybackSettingsSection icon={MonitorPlay} title="解码与输出">
      <dl className={styles.properties}>
        {info.playbackMode && <>
          <dt>播放模式</dt>
          <dd>{info.playbackMode === 'cpu' ? 'CPU 兼容' : 'GPU'}{info.playbackFallback && <span className={styles.warning}>自动回退</span>}</dd>
        </>}
        <dt>视频解码</dt>
        <dd>{decoder}{diagnostics?.decoderFallback && <span className={styles.warning}>已从硬解切换</span>}</dd>
        <dt>音频输出</dt><dd>{info.audioOutput ?? '无输出'}</dd>
        {diagnostics && diagnostics.displayProbe !== 'not-applicable' && <>
          <dt>画面通道</dt>
          <dd>{diagnostics.displayProbe === 'passed'
            ? <span className={styles.passed}><CircleCheck {...UI_ICON_MD} />检查通过</span>
            : '正在检查'}</dd>
        </>}
        {diagnostics?.fallbackReason && <>
          <dt>回退原因</dt><dd>{recoveryLabel(diagnostics.fallbackReason)}</dd>
        </>}
      </dl>
    </PlaybackSettingsSection>
    <PlaybackSettingsSection icon={Keyboard} title="画面快捷键">
      <dl className={styles.shortcuts}>
        {shortcuts.map(([action, keys]) => <div key={action}>
          <dt>{action}</dt>
          <dd className={styles.keys}>{keys.map(key => key === '/' || key === '+'
            ? <span key={key}>{key}</span> : <kbd key={key}>{key}</kbd>)}</dd>
        </div>)}
      </dl>
    </PlaybackSettingsSection>
  </>
}
