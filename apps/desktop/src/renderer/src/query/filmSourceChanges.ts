import { onPlaylistImportCompleted } from '../components/playlistImport/events'

const changes = new EventTarget()

/** Notify after mutations, including when no corresponding page is mounted in the query cache. */
export function filmSourcesChanged() {
  changes.dispatchEvent(new Event('change'))
}

export function observeFilmSources(refresh: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function changed() {
    clearTimeout(timer)
    timer = setTimeout(refresh, 100)
  }
  const stop = onPlaylistImportCompleted(changed)
  changes.addEventListener('change', changed)
  window.addEventListener('builtin-playlist-changed', changed)
  return () => {
    stop()
    clearTimeout(timer)
    changes.removeEventListener('change', changed)
    window.removeEventListener('builtin-playlist-changed', changed)
  }
}
