export const GLOBAL_SEARCH_ID = 'global-search-input'

interface GlobalSearchShortcutEvent {
  metaKey: boolean
  ctrlKey: boolean
  key: string
}

interface SearchElement {
  focus(): void
  select?(): void
}

interface SearchDocument {
  getElementById(id: string): SearchElement | null
}

export function isGlobalSearchShortcut(event: GlobalSearchShortcutEvent): boolean {
  return (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k'
}

export function focusGlobalSearch(documentRoot: SearchDocument): void {
  const input = documentRoot.getElementById(GLOBAL_SEARCH_ID)
  input?.focus()
  input?.select?.()
}
