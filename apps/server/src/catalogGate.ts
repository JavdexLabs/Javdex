import fs from 'node:fs'
import path from 'node:path'
import { WebError } from '@http/http'
import type { WebCatalogReader } from '@http/catalog'

export function gateCatalogUntilBound(
  inner: WebCatalogReader,
  isBound: () => boolean
): WebCatalogReader {
  const ensureBound = (): void => {
    if (!isBound()) throw new WebError(503, '实例尚未认主，暂不可浏览资料')
  }
  return {
    browse: (query, signal) => {
      ensureBound()
      return inner.browse(query, signal)
    },
    home: (seed, signal) => {
      ensureBound()
      return inner.home(seed, signal)
    },
    collections: (signal) => {
      ensureBound()
      return inner.collections(signal)
    },
    detail: (id) => {
      ensureBound()
      return inner.detail(id)
    },
    image: (id, key, signal, size) => {
      ensureBound()
      return inner.image(id, key, signal, size)
    },
    probeMedia: (id, resourceId) => {
      ensureBound()
      return inner.probeMedia?.(id, resourceId)
    },
    media: (id, resourceId, download, options) => {
      ensureBound()
      return inner.media(id, resourceId, download, options)
    }
  }
}

export function constrainMediaToMounts(
  inner: WebCatalogReader,
  mountRoots: string[]
): WebCatalogReader {
  return {
    ...inner,
    media(id, resourceId, download, options) {
      const result = inner.media(id, resourceId, download, options)
      if (!('file' in result) || typeof result.file !== 'string') return result
      if (mountRoots.length === 0) {
        throw new WebError(404, '未配置媒体挂载')
      }
      const file = fs.realpathSync(result.file)
      // ensureMediaMounts already canonicalized these roots at startup. Resolving
      // every root on each request would also touch unrelated offline shares.
      const allowed = mountRoots.some(root => file === root || file.startsWith(`${root}${path.sep}`))
      if (!allowed) throw new WebError(404, '资源不在已配置的媒体挂载内')
      return result
    }
  }
}
