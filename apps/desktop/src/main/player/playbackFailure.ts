import { isStructuredError } from '@shared/protocol/errors'
import type { PlayResult } from '@shared/libraryTypes'

// Only these controlled messages can cross IPC. Native/HTTP/OS errors may contain locators.
const messages = {
  pinnedVersion: '指定版本已失效，请重新选择播放版本',
  firstDisc: '缺少可播放的首盘，请重新选择播放版本',
  connection: '资料库当前不可用，请检查连接后重试',
  authorization: '远程播放授权已失效，请在资料库连接设置恢复授权后重试',
  version: '桌面与服务器版本不一致，请更新到同一版本后重试',
  library: '媒体库不存在或已归档，请恢复媒体库后播放',
  noteRange: '此播放方式需要有效的时间段笔记',
  noteQueue: '没有可播放的片段',
  exitQueue: '回看将退出当前连播，请先确认',
  reference: '无法确认原始资源，请检查来源或手动修改时间引用',
  notePosition: '无法定位到笔记位置，请检查实际时长和来源的定位能力',
  noteDeleted: '笔记已删除，请刷新列表',
  noteDetached: '笔记已失去关联，请先重新关联',
  noteMissing: '原始来源缺失，请检查文件位置',
  noteReview: '位置待确认，请先核对原资源和时间',
  clipSourceChanged: '片段来源已变化，请重新打开清单',
  clipTimeChanged: '片段时间已变化，请重新打开清单',
  clipRemoved: '上次播放的片段已不在本次清单中，请从头播放或另选片段',
  noteChanged: '笔记已变化，请刷新后重试',
  resource: '所选影片资源不存在或不属于当前媒体库，请刷新资料后重试',
  identity: '影片资源或资料库身份已变化，请刷新资料后重新播放',
  root: '影片文件或媒体库根目录不可用，请检查来源目录及访问权限后重试',
  missing: '影片文件不存在，请重新连接存储设备或检查资源位置',
  file: '影片文件暂时无法访问，请检查文件及访问权限后重试',
  permission: '服务进程无权读取影片文件或媒体目录，请检查服务端 UID、GID、附加组及 NAS ACL',
  unsupported: '内置播放支持影片文件、视频直链和 STRM 视频流，请使用外部应用打开此资源',
  directUrl: '视频直链需要使用有效的 HTTP 或 HTTPS 地址',
  directLoad: '无法读取视频直链，请检查网络、链接有效期和链接是否指向视频',
  strmUrl: 'STRM 目标需要是可直接播放的 HTTP 或 HTTPS 地址',
  strmLoad: '无法读取 STRM 视频流，请检查网络、链接有效期和链接是否指向视频',
  grant: '服务端未返回可用的原文件播放授权，请检查连接后重试',
  capacity: '本机播放授权已达上限，请重新连接资料库后重试',
  runtime: '内置播放运行库无法初始化，请检查运行库或显式使用外部播放器',
  initializationTimeout: '60 秒内播放运行库未能初始化，请稍后重试或显式使用外部播放器',
  format: '无法识别所选影片格式，文件可能损坏或格式不受支持，可检查文件或显式使用外部播放器',
  streams: '所选文件没有可播放的音视频流，请检查文件或显式使用外部播放器',
  audio: '无法初始化音频输出，请检查系统音频设备后重试',
  video: '原生画面输出失败，请重试或显式使用外部播放器',
  restart: '共享视频帧状态异常，请完全退出并重启应用后重试，或显式使用外部播放器',
  load: '无法读取所选影片，请检查文件、网络与播放授权后重试',
  openingTimeout: '30 秒内未能打开影片，请检查文件或网络后重试',
  seekTimeout: '20 秒内未能完成定位，请检查文件或网络后重试',
  native: '播放内核已停止或控制失败，请重试或显式使用外部播放器'
} as const

export type PlaybackFailureCode = keyof typeof messages
export class PlaybackFailure extends Error {
  constructor(readonly code: PlaybackFailureCode) {
    super(messages[code])
    this.name = 'PlaybackFailure'
  }
}

/** Card playback can offer a different source when the requested file cannot be opened. */
export function playbackOpenError(failure: PlaybackFailure): PlayResult {
  const choose = ['resource', 'root', 'missing', 'file', 'permission', 'unsupported',
    'directUrl', 'directLoad', 'strmUrl', 'strmLoad', 'format', 'streams'].includes(failure.code)
  return { ok: false, error: failure.message, ...(choose ? { chooseResource: true } : {}),
    ...(failure.code === 'missing' ? { fileMissing: true } : {}) }
}

/** Discard third-party messages, even when they are structured catalog errors. */
export function playbackFailure(error: unknown, fallback: PlaybackFailureCode = 'load'): PlaybackFailure {
  if (error instanceof PlaybackFailure) return error
  if ((error as { playbackFailureCode?: string } | null)?.playbackFailureCode === 'HELPER_INITIALIZATION_TIMEOUT')
    return new PlaybackFailure('initializationTimeout')
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'PLAYBACK_RESTART_REQUIRED') return new PlaybackFailure('restart')
  if (code === 'PLAYBACK_BRIDGE_CAPACITY') return new PlaybackFailure('capacity')
  if (code === 'PLAYBACK_BRIDGE_CLOSED') return new PlaybackFailure('connection')
  if (code === 'PLAYBACK_BRIDGE_GRANT') return new PlaybackFailure('grant')
  if (isStructuredError(error)) {
    if (error.code === 'AUTH_REQUIRED' || error.code === 'WRITER_REVOKED') return new PlaybackFailure('authorization')
    if (error.code === 'VERSION_MISMATCH') return new PlaybackFailure('version')
    if (error.code === 'FILE_MISSING') return new PlaybackFailure('missing')
    if (error.code === 'FILE_ACCESS_DENIED') return new PlaybackFailure('permission')
    if (['IDENTITY_CONFLICT', 'INSTANCE_MISMATCH', 'CATALOG_MISMATCH', 'VERSION_CONFLICT', 'FILE_CHANGED'].includes(error.code)) return new PlaybackFailure('identity')
    if (error.code === 'ROOT_OFFLINE' || error.code === 'READ_ONLY_MOUNT') return new PlaybackFailure('root')
    if (['CONNECTION_UNAVAILABLE', 'CATALOG_FROZEN', 'RECOVERY_REQUIRED'].includes(error.code)) return new PlaybackFailure('connection')
  }
  return new PlaybackFailure(fallback)
}
