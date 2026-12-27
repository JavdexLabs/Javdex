import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { VideoResource } from '@shared/videoTypes'
import { structuredError } from '@shared/protocol/errors'
import { playbackFailure, playbackOpenError } from '../player/playbackFailure'
import { closeDatabase, initDatabaseAtPath } from '@library/db/database'
import { createThisComputerSettingsStore, thisComputerSettingsPath } from '../desktop/thisComputerSettingsStore'
import { createPlayerService } from './playerService'

function resource(overrides: Partial<VideoResource> = {}): VideoResource {
  return {
    id: 3,
    library_id: 1,
    video_id: 7,
    root_id: null,
    kind: 'direct',
    locator: 'https://cdn.example/movie.mp4?token=secret',
    resource_key: 'http:https://cdn.example/movie.mp4?token=secret',
    source_identity: null,
    strm_source_path: null,
    size_bytes: null,
    duration_seconds: null,
    file_mtime_ms: null,
    display_name: null,
    is_primary: 1,
    add_time: '2026-08-10T00:00:00.000Z',
    ...overrides
  }
}

describe('PlayerService', () => {
  it('offers manual selection for inaccessible card resources, unless the library changed', async () => {
    const file = resource({ kind: 'local', locator: '/server/clip.mp4' })
    for (const preference of ['builtin', 'external'] as const) {
      for (const code of ['ROOT_OFFLINE', 'FILE_ACCESS_DENIED', 'FILE_MISSING', 'AUTH_REQUIRED'] as const) {
        let generation = 1
        let switchLibrary = false
        const fail = () => {
          if (switchLibrary) generation++
          return structuredError(code, 'unavailable')
        }
        const service = createPlayerService({
          catalog: {
            mode: 'remote', get generation() { return generation },
            queries: { getVideo: async () => ({ resources: [file] }), getResource: async () => file },
            assets: { grantPlayback: async () => { throw fail() } }
          } as never,
          readPlayerPreference: async () => preference,
          readExternalPlayer: async () => ({ playerPath: '/usr/bin/mpv' }),
          openBuiltin: async () => playbackOpenError(playbackFailure(fail())),
          spawnPlayer: async () => assert.fail('Unavailable resource must not launch a player')
        })
        const result = await service.playVideo(1, 7, 'card')
        assert.equal(!!result.chooseResource, code !== 'AUTH_REQUIRED')
        switchLibrary = true
        const stale = await service.playVideo(1, 7, 'card')
        assert.equal(stale.chooseResource, undefined)
        assert.equal(stale.fileMissing, undefined)
      }
    }
  })

  it('does not play a stale remote default after a concurrent edit', async () => {
    const primary = resource({ part_number: 1 })
    for (const latest of [null, resource({ is_primary: 0 }), resource({ part_number: 2 }), resource({ is_missing: 1 })]) {
      const service = createPlayerService({
        catalog: { mode: 'remote', queries: {
          getVideo: async () => ({ resources: [primary] }), getResource: async () => latest
        } } as never,
        openBuiltin: async () => assert.fail('The original selection is stale')
      })
      assert.deepEqual(await service.playVideo(1, 7), {
        ok: false, error: '默认版本已变化或首盘不可用，请刷新后手动选择资源'
      })
    }
  })

  for (const mode of ['local', 'remote'] as const) {
    it(`uses fresh default settings to route ${mode} primary and explicit files to the native owner without launching external programs or marking started`, async t => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-default-player-'))
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
      const settings = createThisComputerSettingsStore(thisComputerSettingsPath(directory))
      const file = resource({ kind: 'local', locator: '/catalog/movie.mp4' })
      const targets: unknown[] = []
      let externalStarts = 0
      const service = createPlayerService({
        getMediaLibrary: () => ({ status: 'active' }) as never,
        getVideoById: () => ({ id: 7 }) as never,
        getPrimaryVideoResource: () => file, getVideoResourceInLibrary: () => file,
        catalog: mode === 'remote' ? { mode, queries: {
          getVideo: async () => ({ resources: [file] }), getResource: async () => file
        }, assets: { grantPlayback: async () => { throw new Error('Only the native owner may grant here') } } } as never : undefined,
        readPlayerPreference: async () => (await settings.read()).playerPreference,
        openBuiltin: async target => { targets.push(target); return { ok: true } },
        fileExists: () => { throw new Error('Do not probe a native/remote locator through the external path') },
        openPath: async () => { throw new Error('Unexpected external player') },
        externalStarted: async () => { externalStarts++ }
      })
      assert.deepEqual(await service.playVideo(1, 7), { ok: true })
      assert.deepEqual(await service.openResource(1, 3, 7), { ok: true })
      assert.deepEqual(targets, [{ libraryId: 1, videoId: 7, resourceId: 3 }, { libraryId: 1, videoId: 7, resourceId: 3 }])
      assert.equal(externalStarts, 0)
    })
  }

  it('never falls back on native failure, but honors an explicit external selection and configured local program', async () => {
    const file = resource({ kind: 'local', locator: '/catalog/movie.mp4' })
    const spawned: unknown[] = []
    let started = 0
    const service = createPlayerService({
      getMediaLibrary: () => ({ status: 'active' }) as never, getVideoResourceInLibrary: () => file,
      readPlayerPreference: async () => 'builtin',
      readExternalPlayer: async () => ({ playerPath: '/Applications/Player.app' }),
      openBuiltin: async () => ({ ok: false, error: 'Native unavailable' }), fileExists: () => true,
      spawnPlayer: async (program, args) => { spawned.push({ program, args }); return { ok: true } },
      externalStarted: async () => { started++ }
    })
    assert.deepEqual(await service.openResource(1, 3, 7), { ok: false, error: 'Native unavailable' })
    assert.equal(spawned.length, 0)
    assert.equal(started, 0)
    assert.deepEqual(await service.openResource(1, 3, 7, 'external'), { ok: true })
    assert.deepEqual(spawned, [{ program: '/Applications/Player.app', args: ['/catalog/movie.mp4'] }])
    assert.equal(started, 1)
    assert.equal((await service.openResource(1, 3, 99, 'external')).ok, false)
    assert.equal(spawned.length, 1)
  })

  it('keeps web pages external even when built-in playback is preferred', async () => {
    const opened: string[] = []
    const service = createPlayerService({
      getMediaLibrary: () => ({ status: 'active' }) as never, getVideoResourceInLibrary: () => resource({ kind: 'web' }),
      readPlayerPreference: async () => 'builtin', openBuiltin: async () => { throw new Error('Unexpected native call') },
      openExternal: async url => { opened.push(url) }
    })
    assert.deepEqual(await service.openResource(1, 3, 7), { ok: true })
    assert.equal(opened.length, 1)
  })

  it('opens and reveals a local resource through system file operations', async () => {
    const opened: string[] = []
    const revealed: string[] = []
    const local = resource({ kind: 'local', locator: '/library/ABC-123.mp4' })
    const service = createPlayerService({
      getMediaLibrary: () => ({ status: 'active' }) as never,
      getVideoResourceInLibrary: () => local,
      fileExists: () => true,
      openPath: async (filePath) => {
        opened.push(filePath)
        return ''
      },
      showItemInFolder: (filePath) => revealed.push(filePath)
    })

    assert.deepEqual(await service.openResource(local.library_id, local.id), { ok: true })
    assert.deepEqual(service.revealResource(local.library_id, local.id), { ok: true })
    assert.deepEqual(opened, [local.locator])
    assert.deepEqual(revealed, [local.locator])
  })

  it('uses the system for every local file until manual mode is selected', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-external-player-'))
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
    const settings = createThisComputerSettingsStore(thisComputerSettingsPath(directory))
    const playerPath = '/video/player'
    await settings.write({ playerPath, useSystemPlayer: true, playerPreference: 'external' })
    const files = [
      resource({ id: 3, kind: 'local', locator: '/library/ABC-123.mp4' }),
      resource({ id: 4, kind: 'local', locator: '/library/ABC-123.mkv' })
    ]
    const opened: string[] = []
    const spawned: unknown[] = []
    const service = createPlayerService({
      getMediaLibrary: () => ({ status: 'active' }) as never,
      getVideoResourceInLibrary: (_libraryId, resourceId) => files.find(file => file.id === resourceId) ?? null,
      readExternalPlayer: () => settings.read(),
      fileExists: () => true,
      openPath: async filePath => { opened.push(filePath); return '' },
      spawnPlayer: async (program, args) => { spawned.push({ program, args }); return { ok: true } }
    })

    for (const file of files) assert.deepEqual(await service.openResource(1, file.id), { ok: true })
    assert.deepEqual(opened, files.map(file => file.locator))
    assert.deepEqual(spawned, [])

    await settings.write({ useSystemPlayer: false })
    for (const file of files) assert.deepEqual(await service.openResource(1, file.id), { ok: true })
    assert.deepEqual(opened, files.map(file => file.locator))
    assert.deepEqual(spawned, files.map(file => ({ program: playerPath, args: [file.locator] })))

    await settings.write({ playerPath: null })
    assert.deepEqual(await service.openResource(1, files[0].id), {
      ok: false, error: '请在此电脑设置中指定外部播放器程序'
    })
    assert.equal(opened.length, files.length)
    assert.equal(spawned.length, files.length)
  })

  for (const kind of ['web', 'direct'] as const) it(`keeps ${kind} STRM in-app with system defaults and honors a manually chosen player`, async () => {
    const builtin: unknown[] = []
    const opened: string[] = []
    const spawned: unknown[] = []
    const probed: string[] = []
    const revealed: string[] = []
    let builtinFails = false
    let externalStarts = 0
    let useSystemPlayer = true
    let playerPreference: 'builtin' | 'external' = 'builtin'
    const sourcePath = '/library/ABC-001.strm'
    const strm = resource({
      kind,
      locator: `https://cdn.example/play${kind === 'direct' ? '.mp4' : ''}?token=a%2Fb&format=original`,
      strm_source_path: sourcePath
    })
    const service = createPlayerService({
      getMediaLibrary: () => ({ status: 'active' }) as never,
      getVideoById: () => ({ id: 7 }) as never,
      getPrimaryVideoResource: () => strm,
      getVideoResourceInLibrary: () => strm,
      readPlayerPreference: async () => playerPreference,
      readExternalPlayer: async () => ({ playerPath: '/video/player', useSystemPlayer }),
      fileExists: filePath => { probed.push(filePath); return filePath === sourcePath },
      openPath: async () => assert.fail('Playback should open the link from the STRM resource'),
      openBuiltin: async (target) => {
        builtin.push(target)
        return builtinFails ? { ok: false, error: 'Native unavailable' } : { ok: true }
      },
      spawnPlayer: async (program, args) => { spawned.push({ program, args }); return { ok: true } },
      openExternal: async url => { opened.push(url) },
      externalStarted: async () => { externalStarts++ },
      showItemInFolder: (filePath) => revealed.push(filePath)
    })

    assert.deepEqual(await service.playVideo(strm.library_id, strm.video_id), { ok: true })
    assert.deepEqual(await service.openResource(strm.library_id, strm.id), { ok: true })
    assert.deepEqual(builtin, Array(2).fill({ libraryId: strm.library_id, videoId: strm.video_id, resourceId: strm.id }))
    assert.deepEqual(opened, [])
    const explicit = await service.openResource(strm.library_id, strm.id, strm.video_id, 'external')
    assert.equal(explicit.ok, false)
    assert.match(explicit.error!, /手动指定/)
    playerPreference = 'external'
    assert.deepEqual(await service.playVideo(strm.library_id, strm.video_id), { ok: true })
    builtinFails = true
    assert.deepEqual(await service.openResource(strm.library_id, strm.id), {
      ok: false, error: 'Native unavailable'
    })
    assert.deepEqual(builtin, Array(4).fill({ libraryId: strm.library_id, videoId: strm.video_id, resourceId: strm.id }))
    assert.deepEqual(opened, [])
    assert.deepEqual(spawned, [])
    assert.equal(externalStarts, 0)

    useSystemPlayer = false
    assert.deepEqual(await service.playVideo(strm.library_id, strm.video_id), { ok: true })
    assert.deepEqual(spawned, [{ program: '/video/player', args: [strm.locator] }])
    assert.equal(externalStarts, 1)
    assert.deepEqual(probed, [])
    assert.deepEqual(service.revealResource(strm.library_id, strm.id), { ok: true })
    assert.deepEqual(probed, [sourcePath])
    assert.deepEqual(revealed, [sourcePath])
  })

  for (const mode of ['local', 'remote'] as const) it(`routes ${mode} video links to the native player without browser fallback`, async () => {
    const link = resource()
    const targets: unknown[] = []
    let starts = 0
    let preference: 'builtin' | 'external' = 'builtin'
    const service = createPlayerService({
      getMediaLibrary: () => ({ status: 'active' }) as never,
      getVideoById: () => ({ id: 7, code: 'ABC-123' }) as never,
      getPrimaryVideoResource: () => link, getVideoResourceInLibrary: () => link,
      catalog: mode === 'remote' ? { mode, queries: {
        getVideo: async () => ({ resources: [link] }), getResource: async () => link
      } } as never : undefined,
      readPlayerPreference: async () => preference,
      openBuiltin: async target => {
        targets.push(target)
        return targets.length === 2 ? { ok: false, error: 'Native unavailable' } : { ok: true }
      },
      openExternal: async () => assert.fail('Video links must not be sent to a browser'),
      externalStarted: async () => { starts++ }
    })
    assert.deepEqual(await service.playVideo(1, 7), { ok: true })
    assert.deepEqual(await service.openResource(1, 3, 7), { ok: false, error: 'Native unavailable' })
    preference = 'external'
    assert.deepEqual(await service.openResource(1, 3, 7), { ok: true })
    assert.deepEqual(targets, Array(3).fill({ libraryId: 1, videoId: 7, resourceId: 3 }))
    assert.equal((await service.openResource(1, 3, 7, 'external')).ok, false)
    assert.equal(starts, 0)
  })

  it('reports a system open failure and does not try another resource', async () => {
    let calls = 0
    const service = createPlayerService({
      getMediaLibrary: () => ({ status: 'active' }) as never,
      getVideoById: () => ({ id: 7, code: 'ABC-123' }) as never,
      getPrimaryVideoResource: () => resource({ kind: 'web' }),
      openExternal: async () => {
        calls += 1
        throw new Error('No URL handler for https://cdn.example/movie.mp4?token=secret')
      }
    })

    assert.deepEqual(await service.playVideo(1, 7), {
      ok: false,
      error: '系统无法打开该资源'
    })
    assert.equal(calls, 1)
  })

  it('hands Magnet and ED2K link resources to the system protocol handlers', async () => {
    const links = [
      resource({ kind: 'magnet', locator: 'magnet:?xt=urn:btih:abcdef1234567890' }),
      resource({ id: 4, kind: 'ed2k', locator: 'ed2k://|file|example.mp4|100|abcdef1234567890|/' })
    ]
    const opened: string[] = []
    const service = createPlayerService({
      getMediaLibrary: () => ({ status: 'active' }) as never,
      getVideoResourceInLibrary: (_libraryId, resourceId) => links.find(link => link.id === resourceId) ?? null,
      fileExists: () => assert.fail('Protocol links should not probe a local path'),
      openPath: async () => assert.fail('Protocol links should not open a local file'),
      openExternal: async url => { opened.push(url) }
    })

    for (const link of links) assert.deepEqual(await service.openResource(1, link.id), { ok: true })
    assert.deepEqual(opened, links.map(link => link.locator))
  })

  it('rejects every playback and reveal entry point before reading an archived or missing library', async () => {
    let resourceReads = 0
    const service = createPlayerService({
      getMediaLibrary: (libraryId) =>
        libraryId === 1 ? ({ status: 'archived' } as never) : null,
      getVideoById: () => {
        resourceReads += 1
        return ({ id: 7, code: 'ABC-123' }) as never
      },
      getPrimaryVideoResource: () => {
        resourceReads += 1
        return resource()
      },
      getVideoResourceInLibrary: () => {
        resourceReads += 1
        return resource()
      }
    })

    const archived = {
      ok: false,
      error: '已归档媒体库必须恢复后才能播放或定位资源'
    }
    assert.deepEqual(await service.playVideo(1, 7), archived)
    assert.deepEqual(await service.openResource(1, 3), archived)
    assert.deepEqual(service.revealVideo(1, 7), archived)
    assert.deepEqual(service.revealResource(1, 3), archived)
    assert.deepEqual(await service.playVideo(99, 7), {
      ok: false,
      error: '媒体库不存在'
    })
    assert.equal(resourceReads, 0)
  })

  it('opens and reveals only resources that belong to the selected library', async () => {
    closeDatabase()
    const database = initDatabaseAtPath(':memory:')
    const opened: string[] = []
    const revealed: string[] = []
    try {
      const secondLibraryId = Number(
        database
          .prepare(
            "INSERT INTO media_libraries (name) VALUES ('Second library')"
          )
          .run().lastInsertRowid
      )
      const videoId = Number(
        database.prepare("INSERT INTO videos (code) VALUES ('SCOPE-001')").run()
          .lastInsertRowid
      )
      const insertMembership = database.prepare(
        `INSERT INTO library_video_memberships (
           library_id, video_id, added_via, discovery_key
         ) VALUES (?, ?, 'manual', ?)`
      )
      insertMembership.run(1, videoId, 101)
      insertMembership.run(secondLibraryId, videoId, 102)
      const insertResource = database.prepare(
        `INSERT INTO video_resources (
           library_id, video_id, kind, locator, resource_key,
           source_identity, is_primary
         ) VALUES (?, ?, 'local', ?, ?, ?, 1)`
      )
      const firstLocator = '/first/SCOPE-001.mp4'
      const secondLocator = '/second/SCOPE-001.mp4'
      insertResource.run(
        1,
        videoId,
        firstLocator,
        `local:${firstLocator}`,
        `local:${firstLocator}`
      )
      const secondResourceId = Number(
        insertResource.run(
          secondLibraryId,
          videoId,
          secondLocator,
          `local:${secondLocator}`,
          `local:${secondLocator}`
        ).lastInsertRowid
      )
      const service = createPlayerService({
        fileExists: () => true,
        openPath: async (filePath) => {
          opened.push(filePath)
          return ''
        },
        showItemInFolder: (filePath) => revealed.push(filePath)
      })

      assert.deepEqual(await service.playVideo(1, videoId), { ok: true })
      assert.deepEqual(await service.playVideo(secondLibraryId, videoId), {
        ok: true
      })
      assert.deepEqual(await service.openResource(1, secondResourceId), {
        ok: false,
        error: '资源记录不存在'
      })
      assert.deepEqual(
        await service.openResource(secondLibraryId, secondResourceId),
        {
          ok: true
        }
      )
      assert.deepEqual(service.revealVideo(1, videoId), { ok: true })
      assert.deepEqual(service.revealVideo(secondLibraryId, videoId), {
        ok: true
      })
      assert.deepEqual(service.revealResource(1, secondResourceId), {
        ok: false,
        error: '该资源不是本地文件'
      })
      assert.deepEqual(
        service.revealResource(secondLibraryId, secondResourceId),
        { ok: true }
      )
      assert.deepEqual(opened, [firstLocator, secondLocator, secondLocator])
      assert.deepEqual(revealed, [firstLocator, secondLocator, secondLocator])
    } finally {
      closeDatabase()
    }
  })

  it('spawns the configured player with a grant URL and does not shell-concatenate', async () => {
    const spawned: Array<{ program: string; args: string[] }> = []
    const finished: boolean[] = []
    let succeed = true
    const service = createPlayerService({
      catalog: {
        mode: 'remote',
        finishExternalPlayback: (_handle: string, opened: boolean) => { finished.push(opened) },
        queries: {
          getVideo: async () => ({ resources: [{ id: 3, is_primary: 1 }] }),
          getResource: async () => ({
            id: 3,
            is_primary: 1,
            library_id: 1,
            video_id: 7,
            kind: 'local',
            locator: '/server/movie.mp4',
            locatorRevision: 'abc'
          })
        },
        assets: {
          grantPlayback: async () => ({
            grantId: '11111111-1111-4111-8111-111111111111',
            resourceId: 3,
            expiresAt: '2099-01-01T00:00:00.000Z',
            playbackHandle: 'http://127.0.0.1:8096/play/v1/g?t=secret',
            methods: ['HEAD', 'GET'],
            range: true
          })
        }
      } as never,
      readExternalPlayer: async () => ({ playerPath: '/usr/bin/mpv', useSystemPlayer: true }),
      spawnPlayer: async (program, args) => {
        spawned.push({ program, args })
        return succeed ? { ok: true } : { ok: false, error: 'launch failed' }
      }
    })
    assert.deepEqual(await service.playVideo(1, 7), { ok: true })
    assert.deepEqual(spawned, [
      { program: '/usr/bin/mpv', args: ['http://127.0.0.1:8096/play/v1/g?t=secret'] }
    ])
    succeed = false
    assert.deepEqual(await service.playVideo(1, 7), { ok: false, error: 'launch failed' })
    assert.deepEqual(finished, [true, false])
    assert.deepEqual(service.revealVideo(1, 7) as { ok: boolean; error: string }, {
      ok: false,
      error: '远程模式不能在本机显示文件位置'
    })
  })

  it('opens remote direct links in the player without a Javdex grant', async () => {
    const spawned: string[][] = []
    let granted = 0
    const service = createPlayerService({
      readPlayerPreference: async () => 'external',
      catalog: {
        mode: 'remote',
        queries: {
          getResource: async () =>
            resource({ kind: 'direct', locator: 'https://cdn.example/movie.mp4?token=origin' })
        },
        assets: {
          grantPlayback: async () => {
            granted += 1
            throw new Error('should not grant')
          }
        }
      } as never,
      readExternalPlayer: async () => ({ playerPath: '/usr/bin/mpv' }),
      spawnPlayer: async (_program, args) => {
        spawned.push(args)
        return { ok: true }
      }
    })
    assert.deepEqual(await service.openResource(1, 3, 7), { ok: true })
    assert.equal(granted, 0)
    assert.deepEqual(spawned, [['https://cdn.example/movie.mp4?token=origin']])
  })

  it('passes scanned remote STRM URLs verbatim to the configured player, even without an extension', async () => {
    const url = 'https://cdn.example/watch?token=a%2Fb&key=two'
    let selected = resource({ kind: 'web', locator: url, strm_source_path: '/server/MOVIE.strm' })
    let playerPath: string | null = '/usr/bin/mpv'
    let preference: 'builtin' | 'external' = 'external'
    const spawned: unknown[] = [], opened: string[] = []
    const service = createPlayerService({
      catalog: { mode: 'remote', queries: {
        getVideo: async () => ({ resources: [selected] }), getResource: async () => selected
      }, assets: { grantPlayback: async () => assert.fail('STRM does not require a Javdex play grant') } } as never,
      readPlayerPreference: async () => preference,
      readExternalPlayer: async () => ({ playerPath, useSystemPlayer: true }),
      fileExists: () => assert.fail('Remote STRM files are not local paths'),
      openPath: async () => assert.fail('Use the URL for remote STRM playback'),
      openExternal: async url => { opened.push(url) },
      spawnPlayer: async (program, args) => { spawned.push({ program, args }); return { ok: true } }
    })
    assert.deepEqual(await service.playVideo(1, 7), { ok: true })
    preference = 'builtin'
    assert.deepEqual(await service.openResource(1, 3, 7, 'external'), { ok: true })
    selected = { ...selected, kind: 'direct', locator: 'https://cdn.example/movie.mp4?token=origin' }
    assert.deepEqual(await service.openResource(1, 3, 7, 'external'), { ok: true })
    playerPath = null
    const missing = await service.openResource(1, 3, 7, 'external')
    assert.equal(missing.ok, false)
    assert.match(missing.error!, /手动指定支持网络播放的外部播放器/)
    assert.deepEqual(spawned, [url, url, selected.locator].map(locator => ({ program: '/usr/bin/mpv', args: [locator] })))
    assert.deepEqual(opened, [])
    selected = { ...selected, kind: 'web', strm_source_path: null, locator: url }
    assert.deepEqual(await service.openResource(1, 3, 7, 'external'), { ok: true })
    assert.deepEqual(opened, [url])
  })

  it('refuses remote local-file playback until an absolute player path is set', async () => {
    const service = createPlayerService({
      catalog: {
        mode: 'remote',
        queries: {
          getResource: async () => ({
            id: 3,
            library_id: 1,
            video_id: 7,
            kind: 'local',
            locator: '/server/movie.mp4',
            locatorRevision: 'abc'
          })
        },
        assets: {
          grantPlayback: async () => {
            throw new Error('should not grant without a player')
          }
        }
      } as never,
      readExternalPlayer: async () => ({ playerPath: null, useSystemPlayer: true })
    })
    assert.deepEqual(await service.openResource(1, 3, 7), {
      ok: false,
      error: '请在此电脑设置中指定播放器程序（例如 mpv）'
    })
  })
})

for (const mode of ['local', 'remote'] as const) {
  it(`limits ${mode} card play to video sources and preserves the default player`, async () => {
    let primary = resource()
    const played: number[] = []
    const outside: string[] = []
    let started = 0
    const service = createPlayerService({
      getMediaLibrary: () => ({ status: 'active' }) as never,
      getVideoById: () => ({ id: 7 }) as never,
      getPrimaryVideoResource: () => primary,
      catalog: mode === 'remote' ? { mode, queries: {
        getVideo: async () => ({ resources: [primary] }), getResource: async () => primary
      } } as never : undefined,
      readPlayerPreference: async () => 'builtin',
      openBuiltin: async target => { played.push(target.resourceId); return { ok: true } },
      openExternal: async url => { outside.push(url) },
      externalStarted: async () => { started++ }
    })
    for (const record of [resource({ kind: 'magnet' }), resource({ kind: 'ed2k' }), resource({ kind: 'web' }),
      resource({ part_number: 2 }), resource({ is_missing: 1 })]) {
      primary = record
      assert.equal((await service.playVideo(1, 7, 'card')).chooseResource, true)
    }
    assert.deepEqual(played, [])
    assert.deepEqual(outside, [])
    assert.equal(started, 0)
    for (const record of [resource(), resource({ id: 4, kind: 'web', strm_source_path: 'a.strm' }), resource({ id: 5, kind: 'local' })]) {
      primary = record
      assert.equal((await service.playVideo(1, 7, 'card')).ok, true)
    }
    assert.deepEqual(played, [3, 4, 5])
    primary = resource({ kind: 'web' })
    await service.playVideo(1, 7)
    assert.deepEqual(outside, [primary.locator])
    assert.equal(started, 1)
  })
}
