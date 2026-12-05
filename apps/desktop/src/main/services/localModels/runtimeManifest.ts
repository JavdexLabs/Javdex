import type { LocalTranslationModelId } from '@shared/desktop/localModels'
import type { RuntimePackagePin } from './runtimePackage'
import { runtimeDistributionAssets } from './runtimeDistributionAssets'

/** Fixed upstream releases and repository revisions, never resolve `latest` at installation. */
export interface AiRuntimeAsset {
  id: 'whisper' | 'translator' | 'ffmpeg' | 'kotoba' | 'translation-model' | 'vad' | 'cuda' | 'speech-cpp' | 'haas-vad' | 'haas'
  label: string
  url: string
  sha256: string
  bytes: number
  filename: string
  model?: { family: string; publisher: string; revision: string; precision: string; format: 'GGML' | 'GGUF' }
  archive?: true
  /** POSIX archives retain their bin/lib layout after removing this fixed prefix. */
  archivePrefix?: string
  translationModelId?: LocalTranslationModelId
  backend?: 'cuda' | 'vulkan'
  /** Reviewed uncompressed limit for large GPU DLL distributions. */
  expandedBytes?: number
  /** Fixed Javdex Runtime flat-package contract, after outer archive verification. */
  runtimePackage?: RuntimePackagePin
  /** Only a reviewed same-engine installation may survive a distribution-only move. */
  legacyInstalledIdentity?: string
}
const portableAssets: readonly AiRuntimeAsset[] = [
  { id: 'kotoba', label: 'Kotoba 日语模型', filename: 'ggml-kotoba-whisper-v2.0-q5_0.bin',
    model: { family: 'kotoba-whisper-v2.0', publisher: 'kotoba-tech', revision: 'e3a0cf6a62b95911703cfb97d819292e058f12c3', precision: 'Q5_0', format: 'GGML' }, bytes: 537819875,
    url: 'https://huggingface.co/kotoba-tech/kotoba-whisper-v2.0-ggml/resolve/e3a0cf6a62b95911703cfb97d819292e058f12c3/ggml-kotoba-whisper-v2.0-q5_0.bin',
    sha256: '4a3b92192b5d3578ff854a5876213e2e27af0c2d357492c2d14271e82c303658' },
  { id: 'translation-model', label: '离线中文翻译模型', filename: 'Qwen_Qwen3-1.7B-Q4_K_M.gguf',
    model: { family: 'qwen3-1.7b', publisher: 'bartowski', revision: 'dcb19155b962dbb6389f4691a982043a8e651022', precision: 'Q4_K_M', format: 'GGUF' }, bytes: 1282439584,
    url: 'https://huggingface.co/bartowski/Qwen_Qwen3-1.7B-GGUF/resolve/dcb19155b962dbb6389f4691a982043a8e651022/Qwen_Qwen3-1.7B-Q4_K_M.gguf',
    sha256: '72c5c3cb38fa32d5256e2fe30d03e7a64c6c79e668ad84057e3bd66e250b24fb' },
  { id: 'vad', label: '语音检测模型', filename: 'ggml-silero-v6.2.0.bin',
    model: { family: 'silero-vad-v6.2', publisher: 'ggml-org', revision: '9ffd54a1e1ee413ddf265af9913beaf518d1639b', precision: 'default', format: 'GGML' }, bytes: 885098,
    url: 'https://github.com/JavdexLabs/javdex-runtime/releases/download/silero-v6.2-r1/ggml-silero-v6.2.0.bin',
    sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987' }
]
export const LOCAL_MODEL_ASSETS: readonly AiRuntimeAsset[] = [...runtimeDistributionAssets({ platform: 'win32', arch: 'x64' }), ...portableAssets]
export const LOCAL_MODEL_DOWNLOAD_BYTES = LOCAL_MODEL_ASSETS.reduce((sum, asset) => sum + asset.bytes, 0)

export interface AiRuntimeTarget { platform: string; arch: string }
export const currentAiRuntimeTarget = (): AiRuntimeTarget => ({ platform: process.platform, arch: process.arch })
export const aiRuntimeTargetSupported = ({ platform, arch }: AiRuntimeTarget): boolean =>
  (platform === 'win32' && arch === 'x64') || (['darwin', 'linux'].includes(platform) && ['arm64', 'x64'].includes(arch))
export const AI_RUNTIME_PLATFORM_MESSAGE = '本地推理支持 Windows x64、macOS 13.3+ arm64／x64 和 Linux arm64／x64（glibc 2.38+、GCC 14 C++ 运行库，例如已更新的 Ubuntu 24.04）'
export const AI_RUNTIME_ASSET_IDS: readonly AiRuntimeAsset['id'][] = ['whisper', 'translator', 'ffmpeg', 'kotoba', 'translation-model', 'vad']
/** Weights are portable; executables never cross platform/architecture boundaries. */
export function aiRuntimeAssets(target: AiRuntimeTarget = currentAiRuntimeTarget()): readonly AiRuntimeAsset[] {
  if (target.platform === 'win32' && target.arch === 'x64') return LOCAL_MODEL_ASSETS
  if (!aiRuntimeTargetSupported(target)) return portableAssets
  return [...runtimeDistributionAssets(target), ...portableAssets]
}

export type HaasRuntimeBackend = 'cpu' | 'metal' | 'vulkan'
export const HAAS_RUNTIME_PLATFORM_MESSAGE = 'Haas-ja-v1.0 支持 Windows x64、macOS 15+（Apple 芯片）和 Linux x64'
export const HAAS_RUNTIME_NOTICE = 'speech.cpp 0.12.0: MIT (https://github.com/nyosegawa/speech.cpp/blob/v0.12.0/LICENSE)\n'
export const HAAS_MODEL_NOTICE = 'Haas-ja-v1.0: Apache-2.0, Third Intelligence (https://huggingface.co/third-intelligence/Haas-ja-v1.0); GGUF conversion by sakasegawa.\n'
export const HAAS_VAD_NOTICE = 'Silero VAD v6.2: MIT (https://github.com/snakers4/silero-vad); GGUF conversion by sakasegawa.\n'
export const WINDOWS_WHISPER_VULKAN_ARCHIVE = {
  filename: 'whisper-b5130-r1-win32-x64-vulkan.zip', bytes: 18095994,
  sha256: '4ebbd89cd9ce82685482b7c63be1ebeb13f5d91ee1e46c451f76bc809b36bfc5',
  expandedBytes: 58161361, url: 'https://github.com/JavdexLabs/javdex-runtime/releases/download/whisper-b5130-r1/whisper-b5130-r1-win32-x64-vulkan.zip'
} as const
// Both the original two-download layout and the combined package contain these exact files.
export const WINDOWS_HAAS_SPLIT_ENGINE_SHA256 = '5270153c3ba690953a29469188c537fe3e801330ba52cae02dd525e298b2b5a9'
export const WINDOWS_HAAS_ENGINE_FILES = {
  'speech.exe': '651c565c693b86ea7e7b8529a689d9505597e87523e67b61a0004eff63e9f245',
  'speech.dll': '53587795cb33623a0bc7e2a8b8c3b27cc738c7a70db236e44e1cb284ca28c285'
} as const
export const WINDOWS_HAAS_LOADER_FILES = {
  'vulkan-1.dll': '31862137c4179dcdbba782760f3e401f9fb526477947079d7f63987864f9b0eb',
  'LICENSE-vulkan-loader.txt': '43c0a37e6a0fa7ff3c843b3ec5a4fac84b712558ddac103fbd4c1649662a9ece'
} as const

const haasRelease = 'https://github.com/JavdexLabs/javdex-runtime/releases/download/speech-0.12.0-r1'
const haasEngines = new Map<string, { filename: string; backend: HaasRuntimeBackend; bytes: number; sha256: string }>([
  ['win32-x64', { filename: 'speech-0.12.0-r1-win32-x64-vulkan.zip', backend: 'vulkan', bytes: 29589262,
    sha256: '38c66e83c08d3521d320d8134b95627f09d10593f1556572e9d44a883f7308fc' }],
  ['darwin-arm64', { filename: 'speech-0.12.0-macos-arm64-metal.zip', backend: 'metal', bytes: 6348450,
    sha256: 'ad996ece16f77800b832db1dd54c87c0d8309db1cca357aeec5d9f81ed954879' }],
  ['linux-x64', { filename: 'speech-0.12.0-linux-x64-cpu.zip', backend: 'cpu', bytes: 6590101,
    sha256: '1878b161da41d766d882351377df2c2f51a7da15d99903c2813f71c24cdb8dab' }]
])
export const haasRuntimeBackend = ({ platform, arch }: AiRuntimeTarget): HaasRuntimeBackend | undefined => haasEngines.get(`${platform}-${arch}`)?.backend
/** The pinned Metal executable declares macOS 15 as LC_BUILD_VERSION's minimum. */
export function haasRuntimeTargetSupported(target: AiRuntimeTarget, hostVersion?: string | null): boolean {
  if (!haasRuntimeBackend(target)) return false
  return target.platform !== 'darwin' || hostVersion === undefined || Number(hostVersion?.split('.')[0]) >= 24
}

export function haasRuntimeAssets({ platform, arch }: AiRuntimeTarget): AiRuntimeAsset[] {
  const pin = haasEngines.get(`${platform}-${arch}`)
  if (!pin) return []
  const filename = 'silero-vad-309K-v6.2-F32.gguf'
  return [
    { id: 'speech-cpp', label: 'Haas 语音引擎', filename: pin.filename, archive: true,
      bytes: pin.bytes, expandedBytes: 256 * 1024 ** 2, url: `${haasRelease}/${pin.filename}`, sha256: pin.sha256,
      ...(platform === 'win32' && { legacyInstalledIdentity: WINDOWS_HAAS_SPLIT_ENGINE_SHA256 }) },
    { id: 'haas-vad', label: 'Haas 语音检测模型', filename, bytes: 1238624,
      model: { family: 'silero-vad-v6.2', publisher: 'sakasegawa', revision: '7fcb7aa2a70c312f8579fc987b3e1cdecf9321ca', precision: 'F32', format: 'GGUF' },
      url: `${haasRelease}/${filename}`, sha256: '2fc312514e5fc4fa4ffd02b25c76a4853fa4130e8fb9777d01502183b01238cb' }
  ]
}
