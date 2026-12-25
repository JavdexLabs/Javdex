import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_MEDIA_LIBRARY_CONFIG, type MediaLibraryDetail } from '@shared/mediaLibraryTypes'
import { DEFAULT_EDITION_RECOGNITION } from '@shared/editionRecognition'
import {
  buildMediaLibraryConfigPatch,
  buildCreateMediaLibraryInput,
  createMediaLibraryDraft,
  buildMediaLibraryIdentityPatch,
  canRunMediaLibraryScan,
  configDraftFromLibrary,
  identityDraftFromLibrary,
  mediaLibraryLifecycleCapabilities,
  mediaLibraryRootAddFailureMessage,
  mediaLibrarySettingsLoadState,
  rootRemovalRequiresCleanup
} from './mediaLibrarySettingsState'

const library: MediaLibraryDetail = {
  productionType: 'studio',
  id: 2,
  name: '本地影片',
  icon: 'hard-drive',
  color: 'blue',
  position: 1,
  status: 'active',
  isDefault: false,
  revision: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  config: {
    libraryId: 2,
    autoScanEnabled: false,
    autoScanIntervalMinutes: 60,
    minImportDurationMinutes: 0,
    useFilenameAsCode: false,
    autoMergeSameCodeResources: false,
    autoImportLocalNfo: true,
    removeResourceLessMemberships: false,
    defaultVideoScraper: null,
    defaultSortBy: 'release_date',
    defaultSortDir: 'desc',
    includeInHomeDiscovery: true,
    revision: 4
  },
  roots: [],
  rootCount: 0,
  activeRootCount: 0,
  pendingRemovalRootCount: 0,
  pendingCleanupJobCount: 0,
  pendingScanGroupCount: 0,
  disabledRootCount: 0,
  archivedRootCount: 0
}

describe('media-library settings state', () => {
  it('saves the library switch independently of the prefixes and file edition settings', () => {
    const config = { ...library.config, editionRecognition: DEFAULT_EDITION_RECOGNITION,
      originalRecognitionEnabled: true, uncensoredPrefixes: ['ABC'] }
    const draft = configDraftFromLibrary(structuredClone(config))
    draft.originalRecognitionEnabled = false
    assert.deepEqual(buildMediaLibraryConfigPatch(config, draft), { originalRecognitionEnabled: false })
    draft.uncensoredPrefixes!.push('XYZ')
    assert.deepEqual(buildMediaLibraryConfigPatch(config, draft, ['originalRecognitionEnabled']), {
      originalRecognitionEnabled: false
    })
  })

  it('only submits edition settings when the rules actually changed', () => {
    const config = { ...library.config, editionRecognition: DEFAULT_EDITION_RECOGNITION }
    const draft = configDraftFromLibrary(structuredClone(config))
    assert.equal(buildMediaLibraryConfigPatch(config, draft), null)
    draft.editionRecognition!.leakedTags.push('LX')
    assert.deepEqual(buildMediaLibraryConfigPatch(config, draft), { editionRecognition: draft.editionRecognition })
  })

  it('omits studio recognition when switching to personal without discarding the draft', () => {
    const draft = { ...createMediaLibraryDraft(), name: '新媒体库' }
    draft.config.originalRecognitionEnabled = false
    draft.config.uncensoredPrefixes = ['ABC']
    draft.config.editionRecognition = { ...DEFAULT_EDITION_RECOGNITION, enabled: false }
    const personal = { ...draft, productionType: 'personal' as const }
    for (const input of [buildCreateMediaLibraryInput(personal), buildCreateMediaLibraryInput(personal, [])]) {
      assert.deepEqual(input.config, { ...DEFAULT_MEDIA_LIBRARY_CONFIG, autoDetectPersonalDiscs: false })
    }
    const enabled = { ...personal, config: { ...personal.config, autoDetectPersonalDiscs: true } }
    assert.equal(buildCreateMediaLibraryInput(enabled).config?.autoDetectPersonalDiscs, true)
    assert.equal(buildCreateMediaLibraryInput(enabled, []).config?.autoDetectPersonalDiscs, true)
    assert.deepEqual(buildCreateMediaLibraryInput(draft).config, draft.config)
    assert.deepEqual(draft.config.uncensoredPrefixes, ['ABC'])
  })

  it('defaults to automatic covers for personal libraries and submits explicit opt-outs locally and remotely', () => {
    const draft = { ...createMediaLibraryDraft(), name: '个人', productionType: 'personal' as const }
    const remoteRoots = [{ mountSelectionId: 'media' }]
    assert.equal(buildCreateMediaLibraryInput(draft).autoPersonalCover, true)
    assert.equal(buildCreateMediaLibraryInput(draft, []).autoPersonalCover, true)
    const disabled = { ...draft, roots: ['媒体目录'], autoPersonalCover: false }
    assert.equal(buildCreateMediaLibraryInput(disabled).autoPersonalCover, false)
    const remote = buildCreateMediaLibraryInput(disabled, remoteRoots)
    assert.equal(remote.autoPersonalCover, false)
    assert.deepEqual(remote.remoteRoots, remoteRoots)
    assert.ok(!('roots' in remote))
  })

  it('applies the cover default on conversion and preserves saved preferences on later edits', () => {
    const personal = { ...identityDraftFromLibrary(library), productionType: 'personal' as const }
    assert.equal(personal.autoPersonalCover, true)
    assert.deepEqual(buildMediaLibraryIdentityPatch(library, { ...personal, autoPersonalCover: false }), {
      productionType: 'personal', autoPersonalCover: false
    })
    for (const enabled of [false, true]) {
      const original = { ...library, productionType: 'personal' as const, autoPersonalCover: enabled }
      const current = identityDraftFromLibrary(original)
      assert.equal(current.autoPersonalCover, enabled)
      assert.equal(buildMediaLibraryIdentityPatch(original, current), null)
      assert.deepEqual(buildMediaLibraryIdentityPatch(original, { ...current, autoPersonalCover: !enabled }), {
        autoPersonalCover: !enabled
      })
    }
  })

  it('preserves the assigned desktop on unrelated edits and explicitly requests a takeover', () => {
    const original = {
      ...library, productionType: 'personal' as const, autoPersonalCover: true,
      personalCoverDevice: { current: false, name: '书房', pending: 2 }
    }
    const draft = identityDraftFromLibrary(original)
    assert.deepEqual(buildMediaLibraryIdentityPatch(original, { ...draft, name: '旅行' }), { name: '旅行' })
    assert.deepEqual(buildMediaLibraryIdentityPatch(original, { ...draft, takeOverCovers: true }), {
      autoPersonalCover: true
    })
  })

  it('builds a trimmed create command, deduplicates roots and still allows an empty library', () => {
    const empty = createMediaLibraryDraft()
    assert.equal(empty.config.minImportDurationMinutes, 30)
    assert.equal(empty.config.autoMergeSameCodeResources, true)
    empty.name = '  新媒体库  '
    assert.deepEqual(buildCreateMediaLibraryInput(empty).roots, [])

    empty.roots = ['/media/a', ' /media/a ', '/media/b']
    empty.config.defaultVideoScraper = ' example '
    assert.deepEqual(buildCreateMediaLibraryInput(empty), {
      name: '新媒体库',
      productionType: 'studio',
      icon: 'library',
      color: 'slate',
      config: { ...empty.config, defaultVideoScraper: 'example' },
      roots: [
        { path: '/media/a', state: 'active' },
        { path: '/media/b', state: 'active' }
      ]
    })
  })

  it('builds minimal identity and section-scoped config patches', () => {
    const identity = identityDraftFromLibrary(library)
    assert.equal(buildMediaLibraryIdentityPatch(library, identity), null)
    assert.deepEqual(
      buildMediaLibraryIdentityPatch(library, {
        ...identity,
        name: '  NAS  ',
        color: 'green',
        position: 4
      }),
      { name: 'NAS', color: 'green', position: 4 }
    )
    assert.throws(
      () => buildMediaLibraryIdentityPatch(library, { ...identity, position: -1 }),
      /非负整数/
    )

    const draft = configDraftFromLibrary(library.config)
    draft.autoScanEnabled = true
    draft.defaultSortBy = 'rating'
    assert.deepEqual(
      buildMediaLibraryConfigPatch(library.config, draft, [
        'autoScanEnabled',
        'autoScanIntervalMinutes'
      ]),
      { autoScanEnabled: true }
    )
  })

  it('normalizes an empty scraper and validates numeric scan boundaries', () => {
    const draft = { ...configDraftFromLibrary(library.config), defaultVideoScraper: '   ' }
    assert.equal(buildMediaLibraryConfigPatch(library.config, draft)?.defaultVideoScraper, undefined)

    assert.throws(
      () => buildMediaLibraryConfigPatch(library.config, { ...draft, autoScanIntervalMinutes: 4 }),
      /5 到 10080/
    )
  })

  it('gates destructive lifecycle commands', () => {
    assert.deepEqual(mediaLibraryLifecycleCapabilities(library), {
      canArchive: true,
      canRestore: false,
      canDelete: false
    })
    assert.deepEqual(
      mediaLibraryLifecycleCapabilities({ ...library, status: 'archived' }),
      { canArchive: false, canRestore: true, canDelete: true }
    )
    assert.deepEqual(
      mediaLibraryLifecycleCapabilities({ ...library, isDefault: true }),
      { canArchive: false, canRestore: false, canDelete: false }
    )
  })

  it('allows cleanup-only scans but rejects a library with no work', () => {
    assert.equal(canRunMediaLibraryScan(library), false)
    assert.equal(
      canRunMediaLibraryScan({
        ...library,
        pendingCleanupJobCount: 1
      }),
      true
    )
    assert.equal(canRunMediaLibraryScan({ ...library, activeRootCount: 1 }), true)
    assert.equal(
      canRunMediaLibraryScan({
        ...library,
        status: 'archived',
        pendingCleanupJobCount: 1
      }),
      false
    )
  })

  it('routes every root-owned record through cleanup before direct deletion', () => {
    const empty = {
      localResourceCount: 0,
      strmResourceCount: 0,
      pendingScanResourceCount: 0,
      unrecognizedFileCount: 0,
      terminalCleanupJobCount: 0
    }
    assert.equal(rootRemovalRequiresCleanup(empty), false)
    assert.equal(rootRemovalRequiresCleanup({ ...empty, localResourceCount: 1 }), true)
    assert.equal(rootRemovalRequiresCleanup({ ...empty, pendingScanResourceCount: 1 }), true)
    assert.equal(rootRemovalRequiresCleanup({ ...empty, unrecognizedFileCount: 1 }), true)
    assert.equal(rootRemovalRequiresCleanup({ ...empty, terminalCleanupJobCount: 1 }), false)
  })

  it('reports partial root additions explicitly', () => {
    assert.equal(mediaLibraryRootAddFailureMessage(0, '路径冲突'), '路径冲突')
    assert.equal(
      mediaLibraryRootAddFailureMessage(2, '路径冲突'),
      '已添加 2 个来源目录，其余目录添加失败：路径冲突'
    )
  })

  it('shows a terminal query error even before form drafts exist', () => {
    assert.equal(
      mediaLibrarySettingsLoadState({
        isLoading: false,
        isError: true,
        hasLibrary: false,
        hasDrafts: false
      }),
      'error'
    )
    assert.equal(
      mediaLibrarySettingsLoadState({
        isLoading: false,
        isError: false,
        hasLibrary: true,
        hasDrafts: false
      }),
      'loading'
    )
  })
})
