import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { createReadStream, existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { AI_RUNTIME_ASSET_IDS, AI_RUNTIME_PLATFORM_MESSAGE, HAAS_RUNTIME_PLATFORM_MESSAGE,
  aiRuntimeAssets, aiRuntimeTargetSupported, currentAiRuntimeTarget, HAAS_RUNTIME_NOTICE, haasRuntimeBackend, haasRuntimeTargetSupported,
  WINDOWS_HAAS_ENGINE_FILES, WINDOWS_HAAS_LOADER_FILES, WINDOWS_HAAS_SPLIT_ENGINE_SHA256, WINDOWS_WHISPER_VULKAN_ARCHIVE,
  type HaasRuntimeBackend, type AiRuntimeAsset, type AiRuntimeTarget } from './runtimeManifest'
import { runLocalModelProcess } from './processRunner'
import { atomicWrite } from '../../utils/atomicWrite'
import type { LocalRecognitionModelId, LocalTranslationModelId } from '@shared/desktop/localModels'
import { localTranslationVersion } from './localTranslation'
import { extractPosixRuntime, extractSpeechExecutable, safeRuntimePath } from './runtimeArchive'
import { ensureModelStore, ensureStorageDirectory, modelAssetDirectory, runtimeAssetDirectory, modelDownloadDirectory, modelDownloadFile, writeModelManifest } from './modelStorage'
import { AI_RUNTIME_LICENSES } from './runtimeLicenses'
import type { LocalRuntimeAcceleration } from './runtimeAcceleration'
import type { RecognizeHaas } from './haasInference'
import { runtimePackageExtractScript, verifyRuntimePackage } from './runtimePackage'

export interface AiRuntimePaths {
  acceleration?: LocalRuntimeAcceleration
  whisper: string; translator: string; ffmpeg: string; ffprobe: string; kotoba: string; translationModel: string; vad: string
  recognitionModel?: LocalRecognitionModelId
  haas?: { executable: string; backend: HaasRuntimeBackend; loaderDirectory?: string; model: string; vad: string; version: string }
  recognizeHaas?: RecognizeHaas
  asrVersion?: string
  translationVersion?: string
  translationModelId?: LocalTranslationModelId
}
export interface RuntimeInstallEvent {
  phase: 'checking' | 'downloading' | 'installing' | 'reused' | 'complete'
  networkBytes: number
  networkTotal: number
}
export function aiRuntimeHostSupported(target: AiRuntimeTarget, version?: string | null): boolean {
  if (!aiRuntimeTargetSupported(target)) return false
  if (version === undefined) return true
  const [major, minor] = (version ?? '').split('.').map(Number)
  if (target.platform === 'darwin') return Number.isFinite(major) && (major > 22 || (major === 22 && minor >= 4))
  if (target.platform === 'linux') return Number.isFinite(major) && (major > 2 || (major === 2 && minor >= 38))
  return true
}
function hostRuntimeVersion(): string | null | undefined {
  if (process.platform === 'darwin') return os.release()
  if (process.platform === 'linux') {
    const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined
    return report?.header?.glibcVersionRuntime ?? null
  }
  return undefined
}
const runtimeHostVersion = hostRuntimeVersion()
export const localModelRuntimeSupported = (): boolean => aiRuntimeHostSupported(currentAiRuntimeTarget(), runtimeHostVersion)
export const localHaasRuntimeSupported = (): boolean => haasRuntimeTargetSupported(currentAiRuntimeTarget(), runtimeHostVersion)
async function hashFile(filename: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filename)) hash.update(chunk)
  return hash.digest('hex')
}
/** Flatten only required tools, DLLs and license documents; never execute archive contents during install. */
const extractScript = `Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($env:JAVDEX_AI_ARCHIVE)
try {
  if ($archive.Entries.Count -gt 5000) { throw 'archive limit' }
  $total = 0
  foreach ($entry in $archive.Entries) {
    $total += $entry.Length
    if ($total -gt [long]$env:JAVDEX_AI_EXPANDED_LIMIT) { throw 'archive size limit' }
    $name = [IO.Path]::GetFileName($entry.FullName.Replace('\\','/'))
    if ($env:JAVDEX_AI_HAAS_BUNDLE -eq '1') {
      if ($entry.FullName -cne $name -or $name -cnotin @('speech.exe', 'speech.dll', 'vulkan-1.dll', 'LICENSE-vulkan-loader.txt', 'LICENSE-vulkan-headers-LICENSE', 'LICENSE-speech.txt', 'LICENSE-ggml.txt', 'SOURCE.json')) { throw 'unexpected Haas archive entry' }
    } elseif ($name -notmatch '^(whisper-cli|llama-server|ffmpeg|ffprobe|speech)\\.exe$|\\.dll$|^(LICENSE|COPYING|NOTICE)') { continue }
    if ($entry.FullName -match '(^|[/\\\\])\\.\\.([/\\\\]|$)' -or ($entry.ExternalAttributes -shr 16 -band 61440) -eq 40960) { throw 'unsafe archive entry' }
    $target = [IO.Path]::Combine($env:JAVDEX_AI_DIRECTORY, $name)
    if ([IO.File]::Exists($target)) { throw 'duplicate archive entry' }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $false)
  }
} finally { $archive.Dispose() }`

interface RuntimeFile { name: string; sha256: string; bytes?: number }
function matchesHaasFiles(files: RuntimeFile[], expected: Record<string, string>): boolean {
  return Object.entries(expected).every(([name, sha256]) => files.some(file => file.name === name && file.sha256 === sha256))
}
async function runtimeFiles(directory: string, relative = ''): Promise<RuntimeFile[]> {
  const result: RuntimeFile[] = []
  for (const entry of await fs.readdir(path.join(directory, relative), { withFileTypes: true })) {
    const name = relative ? `${relative}/${entry.name}` : entry.name
    if (!safeRuntimePath(name) || entry.isSymbolicLink()) throw new Error('运行库文件路径不安全')
    if (entry.isDirectory()) result.push(...await runtimeFiles(directory, name))
    else if (entry.isFile() && name !== 'asset.json') result.push({ name, sha256: await hashFile(path.join(directory, name)), bytes: (await fs.stat(path.join(directory, name))).size })
    else if (!entry.isFile()) throw new Error('运行库包含不支持的文件')
  }
  return result
}
export function createAiRuntimeInstaller(root: string, download: typeof fetch = fetch, manifest?: readonly AiRuntimeAsset[], options: {
  target?: AiRuntimeTarget
} = {}) {
  const target = options.target ?? currentAiRuntimeTarget()
  const assets = manifest ?? aiRuntimeAssets(target)
  const windows = target.platform === 'win32', targetId = `${target.platform}-${target.arch}`
  const speechEngine = assets.find(asset => asset.id === 'speech-cpp')
  const windowsHaas = windows && target.arch === 'x64' && !!speechEngine
  const legacyHaasLoaderDirectory = runtimeAssetDirectory(root, 'speech-loader', target)
  const supported = (): boolean => options.target ? aiRuntimeTargetSupported(target) : localModelRuntimeSupported()
  const directory = root
  const toolDirectory = (id: AiRuntimeAsset['id']): string => runtimeAssetDirectory(root, id, target, assets.find(asset => asset.id === id)?.backend)
  const assetDirectory = (asset: AiRuntimeAsset): string => asset.archive ? toolDirectory(asset.id) : modelAssetDirectory(root, asset)
  const modelFile = (asset: AiRuntimeAsset): string => path.join(assetDirectory(asset), asset.filename)
  const requiredTools = (id: AiRuntimeAsset['id']): string[] => {
    if (assets.find(asset => asset.id === id)?.runtimePackage) return ['whisper-cli.exe', 'vulkan-1.dll']
    if (id === 'speech-cpp') return windows ? [...Object.keys(WINDOWS_HAAS_ENGINE_FILES), ...Object.keys(WINDOWS_HAAS_LOADER_FILES)] : ['speech']
    if (id === 'cuda') return windows ? ['cudart64_12.dll', 'cublas64_12.dll', 'cublasLt64_12.dll'] : ['libcudart.so.12', 'libcublas.so.12', 'libcublasLt.so.12']
    const names = id === 'ffmpeg' ? ['ffmpeg', 'ffprobe'] : [id === 'whisper' ? 'whisper-cli' : 'llama-server']
    return names.map(name => windows ? `${name}.exe` : target.platform === 'linux' && id === 'ffmpeg' ? `bin/${name}` : name)
  }
  const toolPath = (id: AiRuntimeAsset['id'], index = 0): string => path.join(toolDirectory(id), requiredTools(id)[index])
  const identity = (id: AiRuntimeAsset['id']): string | undefined => assets.find(asset => asset.id === id && asset.archive)?.sha256
  const haasModel = assets.find(asset => asset.id === 'haas')
  const haasVad = assets.find(asset => asset.id === 'haas-vad')
  const speechBackend = (options.target ? haasRuntimeTargetSupported(target) : localHaasRuntimeSupported()) ? haasRuntimeBackend(target) : undefined
  const paths = (): AiRuntimePaths => ({
    ...(haasModel && haasVad && speechEngine && speechBackend && { haas: {
      executable: toolPath('speech-cpp'), backend: speechBackend, model: modelFile(haasModel), vad: modelFile(haasVad),
      ...(windowsHaas && !existsSync(path.join(toolDirectory('speech-cpp'), 'vulkan-1.dll')) && { loaderDirectory: legacyHaasLoaderDirectory }),
      version: ['haas-v1-vad15', haasModel.sha256, haasVad.sha256,
        ...(windowsHaas ? [WINDOWS_HAAS_SPLIT_ENGINE_SHA256, WINDOWS_WHISPER_VULKAN_ARCHIVE.sha256] : [speechEngine.sha256])].join(':') } }),
    whisper: toolPath('whisper'), translator: toolPath('translator'), ffmpeg: toolPath('ffmpeg'), ffprobe: toolPath('ffmpeg', 1),
    kotoba: modelFile(assets.find(asset => asset.id === 'kotoba')!),
    translationModel: modelFile(assets.find(asset => asset.id === 'translation-model')!),
    vad: modelFile(assets.find(asset => asset.id === 'vad')!),
    asrVersion: assets.find(asset => asset.id === 'kotoba')!.sha256,
    translationModelId: assets.find(asset => asset.id === 'translation-model')!.translationModelId ?? 'qwen3',
    translationVersion: localTranslationVersion(assets.find(asset => asset.id === 'translation-model')!.translationModelId ?? 'qwen3',
      assets.find(asset => asset.id === 'translation-model')!.sha256)
  })
  async function legacyHaasLoaderInstalled(fullHash: boolean): Promise<boolean> {
    const base = legacyHaasLoaderDirectory
    if (!(await fs.lstat(base)).isDirectory()) return false
    const marker = JSON.parse(await fs.readFile(path.join(base, 'asset.json'), 'utf8'))
    if (marker.sha256 !== WINDOWS_WHISPER_VULKAN_ARCHIVE.sha256 || marker.target !== targetId
      || !Array.isArray(marker.files) || marker.files.length !== Object.keys(WINDOWS_HAAS_LOADER_FILES).length
      || !matchesHaasFiles(marker.files, WINDOWS_HAAS_LOADER_FILES)) return false
    for (const entry of marker.files as RuntimeFile[]) {
      const filename = path.join(base, entry.name), stat = await fs.lstat(filename)
      if (!stat.isFile() || stat.size !== entry.bytes || fullHash && await hashFile(filename) !== entry.sha256) return false
    }
    return true
  }
  async function validTools(id: AiRuntimeAsset['id'], fullHash = false): Promise<boolean> {
    try {
      if (!supported() || !identity(id)) return false
      if (id === 'speech-cpp' && !speechBackend) return false
      const base = toolDirectory(id)
      if (!(await fs.lstat(base)).isDirectory()) return false
      const marker = JSON.parse(await fs.readFile(path.join(base, 'asset.json'), 'utf8'))
      const asset = assets.find(asset => asset.id === id)
      const legacyVulkan = id === 'whisper' && windows && target.arch === 'x64' && asset?.backend === 'vulkan'
        && asset.runtimePackage?.version === 'whisper-b5130-r1'
        && asset.runtimePackage.upstreamCommit === '927cfce34f31707e17f2bff35c349632fb9e2c3a'
        && asset.legacyInstalledIdentity === 'whisper-b5130-vulkan-v1:win32-x64:whisper'
        && marker.sha256 === asset.legacyInstalledIdentity
      const legacyMac = id === 'whisper' && target.platform === 'darwin'
        && asset?.url === `https://github.com/JavdexLabs/javdex-runtime/releases/download/whisper-b5130-r2/whisper-b5130-r2-${targetId}.tar.gz`
        && asset?.legacyInstalledIdentity === `whisper-b5130-ffmpeg-8.1.3-v1:${targetId}:whisper`
        && marker.sha256 === asset.legacyInstalledIdentity
      const legacyHaas = id === 'speech-cpp' && windowsHaas && asset?.legacyInstalledIdentity === WINDOWS_HAAS_SPLIT_ENGINE_SHA256
        && marker.sha256 === WINDOWS_HAAS_SPLIT_ENGINE_SHA256
      const legacy = legacyVulkan || legacyMac || legacyHaas
      if ((!legacy && marker.sha256 !== identity(id)) || (marker.target && marker.target !== targetId)
        || !Array.isArray(marker.files) || !marker.files.length || marker.files.length > 5000) return false
      const names = new Set<string>()
      for (const entry of marker.files as RuntimeFile[]) {
        if (typeof entry.name !== 'string' || !safeRuntimePath(entry.name) || names.has(entry.name) || !/^[a-f0-9]{64}$/.test(entry.sha256)) return false
        names.add(entry.name)
        const parts = entry.name.split('/')
        for (let i = 1; i < parts.length; i++) if (!(await fs.lstat(path.join(base, ...parts.slice(0, i)))).isDirectory()) return false
        const filename = path.join(base, entry.name), stat = await fs.lstat(filename)
        if (!stat.isFile() || (entry.bytes !== undefined && stat.size !== entry.bytes)) return false
        if ((fullHash || legacyVulkan || legacyMac) && await hashFile(filename) !== entry.sha256) return false
      }
      if (legacyHaas) return !existsSync(path.join(base, 'vulkan-1.dll'))
        && matchesHaasFiles(marker.files, WINDOWS_HAAS_ENGINE_FILES) && await legacyHaasLoaderInstalled(fullHash)
      for (const name of requiredTools(id)) {
        // Cross-target inventories can be inspected on Windows, where stat has no POSIX executable bits.
        if (!names.has(name) || (!windows && id !== 'cuda' && process.platform !== 'win32' && !((await fs.stat(path.join(base, name))).mode & 0o111))) return false
      }
      if (assets.find(asset => asset.id === id)?.backend === 'cuda' && !names.has('NOTICE-CUDA.txt')) return false
      if (asset?.runtimePackage && !legacy) await verifyRuntimePackage(base, asset.runtimePackage, asset.expandedBytes!, { installed: true, fullHash })
      return true
    } catch { return false }
  }
  async function assetsInstalled(ids: readonly AiRuntimeAsset['id'][]): Promise<boolean> {
    try {
      for (const id of ids) {
        const asset = assets.find(asset => asset.id === id)
        if (asset?.archive) {
          if (!await validTools(id)) return false
        } else {
          if (!asset) return false
          const stat = await fs.lstat(modelFile(asset))
          if (!stat.isFile() || stat.size !== asset.bytes) return false
        }
      }
      return true
    } catch { return false }
  }
  const installed = (): Promise<boolean> => assetsInstalled(AI_RUNTIME_ASSET_IDS)
  async function promoteTools(id: AiRuntimeAsset['id'], populate: (staging: string) => Promise<void>): Promise<void> {
    const destination = toolDirectory(id)
    await ensureStorageDirectory(root, path.dirname(destination))
    await ensureStorageDirectory(root, path.join(root, 'staging'))
    const staging = path.join(root, 'staging', `install-${randomUUID()}`), backup = path.join(root, 'staging', `install-${randomUUID()}`)
    await fs.mkdir(staging)
    try {
      await populate(staging)
      if ((id === 'whisper' || id === 'translator') && !assets.find(asset => asset.id === id)?.runtimePackage) {
        await fs.writeFile(path.join(staging, 'LICENSE.txt'), AI_RUNTIME_LICENSES[id === 'whisper' ? 'Whisper-MIT.txt' : 'Llama-MIT.txt'])
      }
      if (id === 'speech-cpp') {
        await fs.writeFile(path.join(staging, 'LICENSE.txt'), AI_RUNTIME_LICENSES['Speech-MIT.txt'])
        await fs.writeFile(path.join(staging, 'LICENSE-ggml.txt'), AI_RUNTIME_LICENSES['Whisper-MIT.txt'])
        await fs.writeFile(path.join(staging, 'NOTICE.txt'), HAAS_RUNTIME_NOTICE)
      }
      if (assets.find(asset => asset.id === id)?.backend === 'cuda') {
        await fs.writeFile(path.join(staging, 'NOTICE-CUDA.txt'), `NVIDIA CUDA Runtime / cuBLAS components are not covered by the engine MIT license.\nLicense: https://docs.nvidia.com/cuda/archive/${windows ? '12.4.0' : '12.8.1'}/eula/index.html\nSource: pinned distribution in runtimeDistributions.json.\n`)
      }
      for (const name of requiredTools(id)) {
        if (!(await fs.lstat(path.join(staging, name))).isFile()) throw new Error('运行库缺少必需工具')
        if (!windows && id !== 'cuda') await fs.chmod(path.join(staging, name), 0o755)
      }
      const files = await runtimeFiles(staging)
      if (id === 'speech-cpp' && windowsHaas && !matchesHaasFiles(files, { ...WINDOWS_HAAS_ENGINE_FILES, ...WINDOWS_HAAS_LOADER_FILES })) {
        throw new Error('Haas 运行库文件校验失败')
      }
      await atomicWrite(path.join(staging, 'asset.json'), JSON.stringify({ sha256: identity(id), target: targetId, files }))
      const previous = await fs.rename(destination, backup).then(() => true, error => {
        if (error.code === 'ENOENT') return false
        throw error
      })
      try { await fs.rename(staging, destination) }
      catch (error) { if (previous) await fs.rename(backup, destination); throw error }
      if (previous) await fs.rm(backup, { recursive: true, force: true })
    } finally { await fs.rm(staging, { recursive: true, force: true }) }
  }
  async function install(signal: AbortSignal, progress: (bytes: number, label: string) => void,
    ids: readonly AiRuntimeAsset['id'][] = AI_RUNTIME_ASSET_IDS, onEvent?: (event: RuntimeInstallEvent) => void): Promise<void> {
    if (!speechBackend && ids.some(id => ['haas', 'haas-vad', 'speech-cpp'].includes(id))) throw new Error(HAAS_RUNTIME_PLATFORM_MESSAGE)
    if (!supported() && ids.some(id => ['whisper', 'translator', 'ffmpeg', 'cuda', 'speech-cpp'].includes(id))) throw new Error(AI_RUNTIME_PLATFORM_MESSAGE)
    await ensureModelStore(root)
    let completed = 0
    for (const id of new Set(ids)) {
      signal.throwIfAborted()
      let networkBytes = 0, networkTotal = 0
      const emit = (phase: RuntimeInstallEvent['phase']): void => onEvent?.({ phase, networkBytes, networkTotal })
      emit('checking')
      const asset = assets.find(asset => asset.id === id)
      if (!asset) throw new Error('未知或缺失的本地模型资源')
      const targetDirectory = assetDirectory(asset)
      await ensureStorageDirectory(root, targetDirectory)
      const filename = modelFile(asset)
      if (asset.archive) {
        if (await validTools(id, true)) { completed += asset.bytes; progress(completed, asset.label); emit('reused'); continue }
      }
      if (!asset.archive && await fs.stat(filename).then(stat => stat.size === asset.bytes, () => false)
        && await hashFile(filename) === asset.sha256) {
        await writeModelManifest(root, asset)
        completed += asset.bytes; progress(completed, asset.label); emit('reused'); continue
      }
      const downloadDirectory = modelDownloadDirectory(root, asset)
      await ensureStorageDirectory(root, downloadDirectory)
      await atomicWrite(path.join(downloadDirectory, 'manifest.json'), JSON.stringify({ version: 1, sha256: asset.sha256, bytes: asset.bytes, filename: asset.filename, source: asset.url }))
      const partial = modelDownloadFile(root, asset)
      if (await fs.lstat(partial).then(stat => !stat.isFile() || stat.isSymbolicLink(), cause => { if (cause.code !== 'ENOENT') throw cause; return false })) throw new Error('模型下载临时文件无效')
      let received = await fs.stat(partial).then(stat => stat.size, () => 0)
      if (received > asset.bytes) { await fs.rm(partial, { force: true }); received = 0 }
      if (received !== asset.bytes) {
        networkTotal = asset.bytes - received; emit('downloading')
        const response = await download(asset.url, { signal, headers: received ? { Range: `bytes=${received}-` } : {} })
        if (!response.ok || !response.body) throw new Error(`${asset.label}下载失败（HTTP ${response.status}），请重试`)
        if (received && response.status !== 206) received = 0
        networkTotal = asset.bytes - received; emit('downloading')
        if (response.status === 206 && !response.headers.get('content-range')?.startsWith(`bytes ${received}-`)) throw new Error('模型下载续传范围不匹配')
        const file = await fs.open(partial, received ? 'a' : 'w', 0o600)
        try {
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            signal.throwIfAborted(); received += chunk.byteLength
            if (received > asset.bytes) throw new Error(`${asset.label}下载大小异常`)
            await file.write(chunk); networkBytes += chunk.byteLength; emit('downloading'); progress(completed + received, asset.label)
          }
        } finally { await file.close() }
      }
      emit('checking')
      if (received !== asset.bytes || await hashFile(partial) !== asset.sha256) {
        await fs.rm(partial, { force: true }); throw new Error(`${asset.label}完整性校验失败，请重试`)
      }
      signal.throwIfAborted()
      emit('installing')
      if (asset.archive) {
        await promoteTools(id, async expanded => {
          if (asset.runtimePackage && (!windows || target.arch !== 'x64' || asset.id !== 'whisper' || asset.backend !== 'vulkan'
            || !Number.isSafeInteger(asset.expandedBytes) || asset.expandedBytes! <= 0 || asset.expandedBytes! > 256 * 1024 ** 2)) throw new Error('运行库发行包与目标不匹配')
          if (windows) await runLocalModelProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', asset.runtimePackage ? runtimePackageExtractScript : extractScript], {
            signal, env: { ...process.env, JAVDEX_AI_ARCHIVE: partial, JAVDEX_AI_DIRECTORY: expanded,
              JAVDEX_AI_EXPANDED_LIMIT: String(asset.expandedBytes ?? 1024 ** 3),
              JAVDEX_AI_HAAS_BUNDLE: asset.id === 'speech-cpp' && windowsHaas ? '1' : '0' }
          })
          else if (id === 'speech-cpp') await extractSpeechExecutable(partial, expanded, signal, asset.expandedBytes!)
          else {
            if (!asset.archivePrefix) throw new Error('运行库资源与当前平台不匹配')
            await extractPosixRuntime(partial, expanded, asset.archivePrefix, signal, asset.expandedBytes)
          }
          signal.throwIfAborted()
          if (asset.runtimePackage) await verifyRuntimePackage(expanded, asset.runtimePackage, asset.expandedBytes!)
        })
        await fs.rm(partial, { force: true })
      } else { await fs.rename(partial, filename); await writeModelManifest(root, asset) }
      await fs.rm(downloadDirectory, { recursive: true, force: true })
      completed += asset.bytes; progress(completed, asset.label)
      emit('complete')
    }
  }
  async function directoryPresent(location: string): Promise<boolean> {
    const relative = path.relative(root, location)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('本地模型路径超出保存目录')
    let current = root
    // Windows can report ENOENT for a descendant of a regular file. Inspect
    // each existing ancestor first; only a genuinely absent component is empty.
    for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
      if (part) current = path.join(current, part)
      const stat = await fs.lstat(current).catch(cause => { if (cause.code !== 'ENOENT') throw cause; return null })
      if (!stat) return false
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('模型目录包含不支持的链接或文件')
    }
    return true
  }
  async function assetPresent(id: AiRuntimeAsset['id']): Promise<boolean> {
    const asset = assets.find(asset => asset.id === id)
    if (!asset) throw new Error('未知本地模型')
    const locations = [asset.archive ? toolDirectory(id) : assetDirectory(asset), modelDownloadDirectory(root, asset)]
    for (const location of locations) {
      if (await directoryPresent(location) && (await fs.readdir(location)).length > 0) return true
    }
    return false
  }
  return { directory, installed, assetsInstalled, assetPresent, install, paths, modelFile,
    async removeAsset(id: AiRuntimeAsset['id']): Promise<void> {
      const asset = assets.find(asset => asset.id === id)
      if (!asset) throw new Error('未知本地模型')
      const destination = asset.archive ? toolDirectory(id) : assetDirectory(asset)
      const download = modelDownloadDirectory(root, asset)
      // Validate every target before removing anything, including archived runtime resume data.
      await ensureStorageDirectory(root, destination)
      await ensureStorageDirectory(root, download)
      await fs.rm(destination, { recursive: true, force: true })
      await fs.rm(download, { recursive: true, force: true })
    },
    async remove(): Promise<void> {
      await ensureModelStore(root)
      for (const entry of ['models', 'runtimes', 'downloads', 'staging']) {
        await ensureStorageDirectory(root, path.join(root, entry))
        await fs.rm(path.join(root, entry), { recursive: true, force: true })
      }
    }
  }
}
