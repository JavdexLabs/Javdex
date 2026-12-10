import { useEffect, useRef, useSyncExternalStore, type Ref } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Moon, PanelLeft, Search, Sun } from 'lucide-react'
import type { MediaLibrary } from '@shared/mediaLibraryTypes'
import { interactionLayers } from '../interaction/interactionLayers'
import AppBrand from './AppBrand'
import IconButton from './IconButton'
import { UI_ICON } from './iconDefaults'
import { mediaLibraryIdentityStyle } from './mediaLibraryIdentity'
import { NavIcon } from './NavIcons'
import { useTheme } from './ThemeProvider'
import { useToast } from './Toast'
import styles from './WindowTitleBar.module.css'

const SIDEBAR_KEY = 'desktop.sidebarHidden'

export function readSidebarHidden(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === 'true'
  } catch {
    return false
  }
}

// Chromium exposes the actual history, including forward entries restored by a POP.
// Only observe it here. Navigation still goes through the router's leave guards.
const navigation = (globalThis as typeof globalThis & {
  navigation?: EventTarget & { canGoBack: boolean; canGoForward: boolean }
}).navigation

function subscribeHistory(listener: () => void): () => void {
  navigation?.addEventListener('currententrychange', listener)
  return () => navigation?.removeEventListener('currententrychange', listener)
}

interface WindowTitleBarProps {
  title: string | Pick<MediaLibrary, 'name' | 'icon' | 'color'>
  titleHostRef: Ref<HTMLDivElement>
  onBackFallback?: () => void
  sidebarHidden: boolean
  onSidebarChange: (hidden: boolean) => void
  onSearch: () => void
}

export default function WindowTitleBar({
  title, titleHostRef, onBackFallback, sidebarHidden, onSidebarChange, onSearch
}: WindowTitleBarProps): JSX.Element {
  const navigate = useNavigate()
  const { appearance, setAppearance } = useTheme()
  const toast = useToast()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const mac = navigator.platform.includes('Mac')
  const showBrand = !sidebarHidden && !mac
  const sidebarLabel = sidebarHidden ? '显示侧栏' : '隐藏侧栏'
  const nextDay = appearance.glassTone === 'night'
  const canGoBack = useSyncExternalStore(subscribeHistory, () => Boolean(navigation?.canGoBack))
  const canGoForward = useSyncExternalStore(subscribeHistory, () => Boolean(navigation?.canGoForward))

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const modifiers = mac ? event.metaKey && !event.shiftKey : event.shiftKey && !event.metaKey
      if (!event.ctrlKey || !modifiers || event.altKey || event.key.toLowerCase() !== 's') return
      if (event.defaultPrevented || event.isComposing || event.repeat ||
          interactionLayers.hasModal() || interactionLayers.blocksShortcut(event)) return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return
      event.preventDefault()
      toggleRef.current?.click()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mac])

  const toggleSidebar = (): void => {
    if (interactionLayers.hasModal()) return
    if (document.getElementById('desktop-sidebar')?.contains(document.activeElement)) {
      toggleRef.current?.focus({ preventScroll: true })
    }
    onSidebarChange(!sidebarHidden)
    try {
      localStorage.setItem(SIDEBAR_KEY, String(!sidebarHidden))
    } catch {
      // Keep the preference for this window when local storage is unavailable.
    }
  }

  const changeTone = (): void => {
    void setAppearance({ ...appearance, glassTone: nextDay ? 'day' : 'night' })
      .catch(() => toast.show('无法保存配色，已恢复上次设置。', 'error'))
  }

  return (
    <header className={styles.bar} role="group" aria-label="窗口工具栏">
      <div className={styles.leading}>
        {showBrand && <div className={styles.brand}><AppBrand compact /></div>}
        <IconButton ref={toggleRef} className={styles.toggle} size="control" icon={<PanelLeft {...UI_ICON} />}
          label={sidebarLabel} title={`${sidebarLabel}（${mac ? '⌃⌘S' : 'Ctrl+Shift+S'}）`}
          aria-keyshortcuts={mac ? 'Control+Meta+S' : 'Control+Shift+S'}
          aria-controls="desktop-sidebar" aria-expanded={!sidebarHidden} onClick={toggleSidebar} />
      </div>
      <div className={styles.cluster} role="group" aria-label="浏览历史">
        <IconButton size="control" icon={<ChevronLeft {...UI_ICON} />} label="后退"
          title={!canGoBack && onBackFallback ? '返回上一级' : mac ? '后退（⌘[）' : '后退（Alt+←）'}
          disabled={!canGoBack && !onBackFallback} onClick={canGoBack ? () => navigate(-1) : onBackFallback} />
        <IconButton size="control" icon={<ChevronRight {...UI_ICON} />} label="前进"
          title={mac ? '前进（⌘]）' : '前进（Alt+→）'} disabled={!canGoForward} onClick={() => navigate(1)} />
      </div>
      <div className={styles.heading}>
        {typeof title === 'string' ? (
          <span className={styles.title}>{title === '首页' && !showBrand ? 'Javdex' : title}</span>
        ) : (
          <span className={styles.library} title={title.name} style={mediaLibraryIdentityStyle(title.color)}>
            <span className={styles.libraryIcon} aria-hidden><NavIcon name={title.icon} /></span>
            <span className={styles.title}>{title.name}</span>
          </span>
        )}
        <div ref={titleHostRef} className={styles.accessory} />
      </div>
      <div className={styles.cluster} role="group" aria-label="窗口快捷操作">
        <IconButton size="control" icon={<Search {...UI_ICON} />} label="全局搜索"
          title={mac ? '全局搜索（⌘K）' : '全局搜索（Ctrl+K）'} onClick={onSearch} />
        {appearance.appearanceMode === 'glass' && (
          <IconButton size="control" icon={nextDay ? <Sun {...UI_ICON} /> : <Moon {...UI_ICON} />}
            label={nextDay ? '切换到白天配色' : '切换到夜晚配色'} onClick={changeTone} />
        )}
      </div>
    </header>
  )
}
