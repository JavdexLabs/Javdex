import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { WebError } from '@http/http'
import type { WebCatalogReader } from '@http/catalog'
import { constrainMediaToMounts, gateCatalogUntilBound } from './catalogGate'

function stub(): WebCatalogReader {
  return {
    browse: () => ({
      items: [
        {
          id: 1,
          code: 'X',
          title: 'secret',
          cover: null,
          releaseDate: null,
          duration: null,
          rating: 0
        }
      ],
      total: 1,
      page: 1,
      pageSize: 36
    }),
    home: () => ({ discovery: [], recent: [] }),
    collections: () => ({ libraries: [{ id: 1, name: 'secret-lib', count: 1 }], playlists: [] }),
    detail: () => {
      throw new Error('unused')
    },
    image: async () => ({ body: Buffer.from('x'), mime: 'image/png' }),
    media: () => {
      throw new Error('unused')
    }
  }
}

describe('catalog bind gate', () => {
  it('refuses catalog reads until bound', async () => {
    let bound = false
    const catalog = gateCatalogUntilBound(stub(), () => bound)
    await assert.rejects(async () => catalog.collections(), (error: unknown) => {
      assert.ok(error instanceof WebError)
      assert.equal(error.status, 503)
      assert.match(error.message, /尚未认主/)
      return true
    })
    bound = true
    assert.equal((await catalog.collections()).libraries[0]?.name, 'secret-lib')
  })

  it('forwards network probes through both server gates only while bound', async () => {
    let bound = false
    const calls: number[][] = []
    const inner: WebCatalogReader = {
      ...stub(),
      async probeMedia(id, resourceId) {
        calls.push([id, resourceId])
        return false
      }
    }
    const catalog = gateCatalogUntilBound(constrainMediaToMounts(inner, []), () => bound)
    assert.throws(() => catalog.probeMedia?.(3, 7), { status: 503 })
    assert.deepEqual(calls, [])
    bound = true
    assert.equal(await catalog.probeMedia?.(3, 7), false)
    assert.deepEqual(calls, [[3, 7]])
  })

  it('keeps STRM file checks behind the bind gate and configured mounts before redirecting', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-strm-mount-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const mount = path.join(root, 'mount')
    fs.mkdirSync(mount)
    let file = path.join(root, 'outside.strm')
    const redirect = 'https://media.invalid/stream'
    fs.writeFileSync(file, redirect)
    const inner: WebCatalogReader = {
      ...stub(),
      media(_video, _resource, _download, options) {
        assert.equal(options?.strm, true)
        return { file, stat: fs.statSync(file), mime: 'application/octet-stream', redirect }
      }
    }
    let bound = false
    const mounts = [path.join(root, 'offline'), fs.realpathSync(mount)]
    const catalog = gateCatalogUntilBound(constrainMediaToMounts(inner, mounts), () => bound)
    const read = () => catalog.media(1, 2, true, { strm: true })
    assert.throws(read, { status: 503 })
    bound = true
    assert.throws(read, { status: 404 })
    file = path.join(mount, 'inside.strm')
    fs.writeFileSync(file, redirect)
    assert.equal(read().redirect, redirect)
  })
})
