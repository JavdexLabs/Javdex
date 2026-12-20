import type { PlaybackTarget } from '@shared/desktop/playback'
import type { SubtitleAssociationResult, SubtitleFilesSnapshot } from '@shared/desktop/subtitleTasks'
import type { PlaybackSource } from './playbackSource'

interface Dependencies {
  resolve(target: PlaybackTarget): Promise<PlaybackSource>
  validate(source: PlaybackSource): Promise<void>
  files(source: PlaybackSource): Promise<SubtitleFilesSnapshot>
  associate(source: PlaybackSource, files: string[]): Promise<void | SubtitleAssociationResult[]>
  remove(source: PlaybackSource, revision: string): Promise<void>
  choose(): Promise<string[] | null>
  changed(source: PlaybackSource): void
}

/** Resource management does not need a playback session or an AI runtime. */
export function createSubtitleFileManagement(deps: Dependencies) {
  return {
    async list(target: PlaybackTarget): Promise<SubtitleFilesSnapshot> {
      return deps.files(await deps.resolve(target))
    },
    async remove(target: PlaybackTarget, revision: string): Promise<SubtitleFilesSnapshot> {
      const source = await deps.resolve(target)
      await deps.remove(source, revision)
      return deps.files(source)
    },
    async add(target: PlaybackTarget): Promise<SubtitleFilesSnapshot | null> {
      const source = await deps.resolve(target)
      const selected = await deps.choose()
      if (!selected?.length) return null
      await deps.validate(source)
      const associations = await deps.associate(source, selected)
      deps.changed(source)
      if (!associations) return deps.files(source)
      const snapshot = await deps.files(source).catch(() => ({
        files: [], serverSide: true, error: '关联后未能读取字幕列表，请恢复连接后刷新。'
      }))
      return { ...snapshot, associations }
    }
  }
}
