import type { MediaLibraryBadge } from '@shared/catalogTypes'
import SelectControl from './SelectControl'
import styles from './VideoLibraryMembershipBadges.module.css'
import { mediaLibraryIdentityStyle } from './mediaLibraryIdentity'

export interface VideoLibraryMembershipBadgesProps {
  activeLibraryId: number
  libraries: MediaLibraryBadge[]
  onSelectLibrary: (libraryId: number) => void
}

/** Keep the active resource scope visible without growing the title bar for extra memberships. */
export default function VideoLibraryMembershipBadges({
  activeLibraryId,
  libraries,
  onSelectLibrary
}: VideoLibraryMembershipBadgesProps): JSX.Element | null {
  if (libraries.length === 0) return null

  const active = libraries.find((library) => library.libraryId === activeLibraryId)
  const others = libraries.filter((library) => library.libraryId !== activeLibraryId)
  const activeName = active?.name ?? '未知'
  const summary = others.length
    ? `当前媒体库：${activeName}；其它媒体库：${others.map(library => library.name).join('、')}`
    : `当前媒体库：${activeName}`

  return (
    <div
      className={styles.root}
      style={active && mediaLibraryIdentityStyle(active.color)}
      role="group"
      aria-label={summary}
    >
      {others.length === 0 ? (
        <span className={styles.name} title={summary}>{activeName}</span>
      ) : (
        <SelectControl
          aria-label="切换影片媒体库"
          title={`当前媒体库：${activeName}，点击切换`}
          value={activeLibraryId}
          displayLabel={activeName}
          buttonClassName={styles.switcher}
          menuMinWidth={240}
          onChange={event => {
            const id = Number(event.target.value)
            if (id !== activeLibraryId) onSelectLibrary(id)
          }}
        >
          {(active ? [active, ...others] : others).map(library => (
            <option key={library.libraryId} value={library.libraryId}>{library.name}</option>
          ))}
        </SelectControl>
      )}
    </div>
  )
}
