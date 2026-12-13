import { resolve } from 'path'
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync } from 'fs'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin, ViteDevServer } from 'vite'
import { isPiGoogleAdapter, patchPiGoogleTransport } from './scripts/pi-google-transport.mjs'

const MEDIAPIPE_RUNTIME_FILES = [
  'vision_wasm_module_internal.js',
  'vision_wasm_module_internal.wasm'
] as const
const PI_EXTENSION_LOADER_SUFFIX =
  '/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js'
const PI_EXTENSION_API_STUB = '\0javdex-pi-extension-api-stub'

function mediaPipeRuntimePlugin(): Plugin {
  const source = resolve('node_modules/@mediapipe/tasks-vision/wasm')
  const target = resolve('out/renderer/mediapipe')

  return {
    name: 'copy-mediapipe-runtime',
    configureServer(server: ViteDevServer) {
      server.middlewares.use((request, response, next) => {
        const pathname = request.url?.split('?', 1)[0] ?? ''
        const fileName = pathname.startsWith('/mediapipe/')
          ? pathname.slice('/mediapipe/'.length)
          : ''
        if (!MEDIAPIPE_RUNTIME_FILES.includes(fileName as (typeof MEDIAPIPE_RUNTIME_FILES)[number])) {
          next()
          return
        }
        const filePath = resolve(source, fileName)
        if (!existsSync(filePath)) {
          response.statusCode = 404
          response.end()
          return
        }
        response.setHeader(
          'Content-Type',
          fileName.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8'
        )
        createReadStream(filePath).pipe(response)
      })
    },
    closeBundle() {
      mkdirSync(target, { recursive: true })
      for (const fileName of MEDIAPIPE_RUNTIME_FILES) {
        copyFileSync(resolve(source, fileName), resolve(target, fileName))
      }
    }
  }
}

function copyBundledPluginsPlugin() {
  const source = resolve('apps/desktop/src/main/bundled-plugins')
  const target = resolve('out/main/bundled-plugins')
  return {
    name: 'copy-bundled-plugins',
    closeBundle() {
      if (!existsSync(source)) return
      cpSync(source, target, { recursive: true })
    }
  }
}

function slimPiRuntimePlugin(): Plugin {
  return {
    name: 'slim-pi-runtime',
    enforce: 'pre',
    transform(code, id) {
      if (isPiGoogleAdapter(id)) return { code: patchPiGoogleTransport(code), map: null }
      return null
    },
    resolveId(source, importer) {
      if (
        source === '../../index.js' &&
        importer?.replaceAll('\\', '/').endsWith(PI_EXTENSION_LOADER_SUFFIX)
      ) {
        return PI_EXTENSION_API_STUB
      }
      return null
    },
    load(id) {
      if (id === PI_EXTENSION_API_STUB) return 'export {}'
      return null
    }
  }
}

function copyPiRuntimeAssetsPlugin(): Plugin {
  const source = resolve(
    'node_modules/@earendil-works/pi-coding-agent/node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm'
  )
  const target = resolve('out/main/chunks/photon_rs_bg.wasm')
  return {
    name: 'copy-pi-runtime-assets',
    closeBundle() {
      mkdirSync(resolve('out/main/chunks'), { recursive: true })
      copyFileSync(source, target)
    }
  }
}

export default defineConfig({
  main: {
    plugins: [
      slimPiRuntimePlugin(),
      externalizeDepsPlugin({ exclude: ['undici'] }),
      copyBundledPluginsPlugin(),
      copyPiRuntimeAssetsPlugin()
    ],
    resolve: {
      alias: {
        '@shared': resolve('packages/contracts/src'),
        '@library': resolve('packages/library/src'),
        '@http': resolve('packages/http/src'),
        '@pi-coding-agent-runtime': resolve(
          'node_modules/@earendil-works/pi-coding-agent/dist'
        )
      }
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve('apps/desktop/src/main/index.ts'),
          personalCoverHost: resolve('apps/desktop/src/main/player/personalCoverHost.ts'),
          playbackHost: resolve('apps/desktop/src/main/player/playbackHost.ts'),
          playbackInteropWorker: resolve('apps/desktop/src/main/player/playbackInteropWorker.ts'),
          backupSourceWorker: resolve('apps/desktop/src/main/services/backupSourceWorker.ts'),
          catalogReadWorker: resolve('apps/desktop/src/main/services/catalogReadWorker.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('apps/desktop/src/preload/index.ts'),
          startupUnlock: resolve('apps/desktop/src/preload/startupUnlock.ts')
        }
      }
    }
  },
  renderer: {
    root: 'apps/desktop/src/renderer',
    resolve: {
      alias: {
        '@renderer': resolve('apps/desktop/src/renderer/src'),
        '@shared': resolve('packages/contracts/src')
      }
    },
    plugins: [
      react(),
      mediaPipeRuntimePlugin(),
      {
        name: 'startup-unlock-development-csp',
        apply: 'serve',
        transformIndexHtml(html, context) {
          if (context.path !== '/startup-unlock.html') return
          return html.replace("default-src 'self';", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';")
        }
      }
    ],
    build: {
      manifest: true,
      rollupOptions: {
        input: {
          index: resolve('apps/desktop/src/renderer/index.html'),
          startupUnlock: resolve('apps/desktop/src/renderer/startup-unlock.html')
        }
      }
    }
  }
})
