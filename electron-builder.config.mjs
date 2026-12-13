import { prepareSharp } from './scripts/patch-sharp-electron.mjs'
import { integratedLinuxPlayback, verifyIntegratedLinuxPlayback, stageIntegratedLinuxPlayback } from './scripts/linux-integrated-playback.mjs'
import { prepareAutomaticAppImageRuntime } from './scripts/linux-appimage-runtime.mjs'
import { verifyAsarUnpackedFiles } from './scripts/packaged-asar.mjs'
import { signAsync } from '@electron/osx-sign'
import { resolve } from 'node:path'
import {
  MAC_ELECTRON_LANGUAGES,
  PORTABLE_ELECTRON_LANGUAGES,
  prunePackagedRuntime,
  verifyNoPackagedAiRuntime
} from './scripts/packaging-runtime.mjs'
import { stagePackagedPlaybackRuntime, verifyPackagedPlaybackRuntime } from './scripts/playback-runtime.mjs'
import { stageLocalPlaybackRuntime, verifyLocalPlaybackRuntime } from './scripts/local-playback-package.mjs'

prepareSharp(process.cwd(), { check: true })

const adHocEntitlements = resolve('build/entitlements.mac.adhoc.plist')

async function signMacApp(options) {
  const identity = options.identity ?? '-'
  const signOptions = {
    ...options,
    identity,
    identityValidation: identity === '-' ? false : options.identityValidation
  }

  if (identity === '-') {
    const optionsForFile = options.optionsForFile
    signOptions.optionsForFile = (filePath) => ({
      ...(optionsForFile?.(filePath) ?? {}),
      entitlements: adHocEntitlements
    })
  }

  await signAsync(signOptions)
}

/** @type {import('electron-builder').Configuration} */
const base = {
  appId: 'com.javdex.app',
  // Static toolset; Linux x64 beforePack supplies the pinned fallback runtime.
  toolsets: { appimage: '1.0.3' },
  productName: 'Javdex',
  extraMetadata: {
    description: 'Javdex'
  },
  copyright: 'Copyright © Javdex',
  directories: {
    buildResources: 'build',
    output: 'dist'
  },
  files: [
    'LICENSE',
    'NOTICE',
    'LICENSES/**/*',
    'docs/THIRD_PARTY_NOTICES.md',
    // Only production desktop/browser bundles; manager builds, test reports and
    // diagnostic logs under out/ are not desktop distribution inputs.
    'out/main/**/*',
    'out/preload/**/*',
    'out/renderer/**/*',
    'out/web/**/*',
    // Development binaries, synthetic media and copied Electron probes are not
    // release inputs. A reviewed playback runtime is staged outside app.asar.
    '!out/native-playback/**/*',
    '!out/playback-acceptance/**/*',
    '!out/libmpv-prototype/**/*',
    '!out/playback-runtime/**/*',
    '!out/ai-runtime/**/*',
    '!out/ai-runtime-build/**/*',
    '!out/ai-runtime-acceptance/**/*',
    '!out/server/**/*',
    '!out/resources/**/*',
    '!out/renderer/icon-{16,32,48,512}.png',
    '!node_modules/@mediapipe/tasks-vision/**/*',
    '!node_modules/**/*.d.ts',
    '!node_modules/**/*.d.mts',
    '!node_modules/**/*.d.cts',
    '!node_modules/**/*.d.ts.map',
    '!node_modules/**/*.map',
    // Exclude SQLite development inputs before the ASAR index is generated.
    '!node_modules/better-sqlite3/binding.gyp',
    '!node_modules/better-sqlite3/{build,deps,src}/**/*',
    '!node_modules/playwright-core/lib/vite/**/*',
    // Photon is bundled into out/main/chunks with its adjacent WASM asset.
    '!node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm',
    '!node_modules/@earendil-works/pi-coding-agent/**/*'
  ],
  asar: true,
  asarUnpack: ['node_modules/sharp/**/*', 'node_modules/@img/**/*'],
  npmRebuild: true,
  nodeGypRebuild: false,
  extraResources: [
    { from: 'resources/icon.png', to: 'icon.png' },
    { from: 'build/icon.ico', to: 'icon.ico' }
  ],
  win: {
    icon: 'build/icon.ico',
    files: [
      '!node_modules/better-sqlite3/prebuilds/!(win32-${arch}).node',
      // Linux Electron needs the WASM backend to avoid GLib symbol collisions.
      // Windows uses the native backend and must not ship that Linux fallback.
      '!node_modules/@img/sharp-wasm32/**/*',
      '!node_modules/@mariozechner/clipboard-{android,darwin,freebsd,linux}-*/**/*',
      '!node_modules/@mariozechner/clipboard-win32-!(${arch})-*/**/*',
      '!node_modules/@earendil-works/pi-tui/native/!(win32)/**/*',
      '!node_modules/@earendil-works/pi-tui/native/win32/prebuilds/win32-!(${arch})/**/*'
    ],
    electronLanguages: PORTABLE_ELECTRON_LANGUAGES,
    artifactName: '${productName}-Setup-${version}-${arch}.${ext}',
    legalTrademarks: 'Javdex',
    target: []
  },
  portable: {
    artifactName: '${productName}-${version}-portable-${arch}.${ext}'
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Javdex',
    uninstallDisplayName: 'Javdex',
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
    installerHeaderIcon: 'build/icon.ico'
  },
  mac: {
    icon: 'build/icon.icns',
    extraResources: [
      { from: 'resources/trayTemplate.png', to: 'trayTemplate.png' },
      { from: 'resources/trayTemplate@2x.png', to: 'trayTemplate@2x.png' }
    ],
    // Retain both Darwin slices for universal builds as well as single-arch apps.
    files: ['!node_modules/@img/sharp-wasm32/**/*', '!node_modules/better-sqlite3/prebuilds/!(darwin-*).node'],
    identity: '-',
    electronLanguages: MAC_ELECTRON_LANGUAGES,
    category: 'public.app-category.entertainment',
    artifactName: '${productName}-${version}-${arch}.${ext}',
    hardenedRuntime: true,
    gatekeeperAssess: false,
    target: []
  },
  dmg: {
    title: '${productName} ${version} ${arch}',
    icon: 'build/icon.icns'
  },
  linux: {
    icon: 'build/icon.png',
    // Electron Linux packages target glibc. Filter binaries before ASAR creation;
    // keep loaders, metadata and licenses, including notices for optional packages.
    files: [
      '!node_modules/better-sqlite3/prebuilds/!(linux-${arch}).node',
      '!node_modules/@img/sharp-!(linux-${arch})/**/*.node',
      '!node_modules/@img/sharp-libvips-!(linux-${arch})/**/*.so*',
      '!node_modules/@mariozechner/clipboard-!(linux-${arch}-gnu)/**/*.node',
      '!node_modules/@earendil-works/pi-tui/native/!(linux)/**/*.node',
      '!node_modules/@earendil-works/pi-tui/native/linux/prebuilds/linux-!(${arch})/**/*.node'
    ],
    electronLanguages: PORTABLE_ELECTRON_LANGUAGES,
    category: 'Video',
    executableName: 'javdex',
    maintainer: 'Javdex',
    artifactName: '${productName}-${version}-${arch}.${ext}',
    target: []
  },
  deb: {
    // Preserve Electron's default dependencies, then declare the native X11/
    // audio/GPU-driver ABIs. Codecs and libmpv are shipped privately, not apt deps.
    depends: ['libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils',
      'libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'libc6 (>= 2.35)', 'libstdc++6', 'libgcc-s1',
      'libx11-6', 'libxext6', 'libxft2', 'libfontconfig1', 'libxrandr2', 'libxpresent1',
      'libgl1', 'libglx0', 'libopengl0', 'libasound2', 'libva2', 'libva-drm2', 'libva-x11-2']
  }
}

function readSelectedTargets() {
  const raw = process.env.ELECTRON_BUILDER_TARGETS
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export default function buildConfig() {
  const selected = readSelectedTargets()
  const config = structuredClone(base)
  // Platform files form a separate matcher in electron-builder. An exclusions-
  // only matcher defaults to **/*, so retain the desktop allowlist here too.
  config.win.files.unshift(...config.files)
  config.mac.files.unshift(...config.files)
  config.linux.files.unshift(...config.files)

  config.beforePack = async context => {
    if (integratedLinuxPlayback(context)) {
      verifyIntegratedLinuxPlayback()
      await prepareAutomaticAppImageRuntime()
    } else {
      verifyLocalPlaybackRuntime(context)
      verifyPackagedPlaybackRuntime(context)
    }
  }
  config.afterPack = async context => {
    prunePackagedRuntime(context)
    verifyAsarUnpackedFiles(resolve(context.packager.getResourcesDir(context.appOutDir), 'app.asar'))
    verifyNoPackagedAiRuntime(context)
    if (integratedLinuxPlayback(context)) stageIntegratedLinuxPlayback(context)
    else { stagePackagedPlaybackRuntime(context); stageLocalPlaybackRuntime(context) }
  }
  config.mac.sign = signMacApp

  if (selected?.win) config.win.target = selected.win
  if (selected?.mac) config.mac.target = selected.mac
  if (selected?.linux) config.linux.target = selected.linux

  return config
}
