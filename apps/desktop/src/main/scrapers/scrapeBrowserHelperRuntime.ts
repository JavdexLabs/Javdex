import {
  app,
  BaseWindow,
  dialog,
  session,
  WebContentsView,
  net,
  type Session,
  type WebContents
} from 'electron'
import type { DesktopPalette } from '@shared/desktop/appearance'
import fs from 'fs/promises'
import path from 'path'
import { syncWindowChrome, windowChrome } from '../desktop/windowChrome'
import { diagnoseCloudflareChallenge, isCloudflareChallengeText } from './challenge'
import {
  hasImageMagicBytes,
  ImageBodyLruCache,
  isImageNetworkResource,
  normalizeNetworkUrl
} from './scrapeBrowserImageCache'
import { cleanUserAgent, getScrapeUaProfile } from './scrapeUaProfile'
import { electronProxyConfig, proxyCredentials } from '../utils/networkProxyTransport'
import { resolveFetchReferer } from './scrapeBrowserReferer'
import { ActionNetworkCapture } from './scrapeBrowserActionNetwork'
import {
  INSPECT_INLINE_SCRIPT_TEXT_LIMIT,
  INSPECT_MAX_INLINE_SCRIPTS,
  INSPECT_MAX_LOCALE_LINKS,
  INSPECT_MAX_SCRIPT_SRCS,
  inspectLinkRawHref,
  prioritizeInspectLinks,
  selectInspectLocaleLinks,
  selectInspectScriptSrcs
} from './scrapeBrowserInspect'
import {
  prepareBrowserEvaluate,
  runPreparedBrowserEvaluate
} from './scrapeBrowserEvaluatePolicy'
import { ScrapeBrowserWaitBudget } from './scrapeBrowserWaitBudget'
import {
  ScrapeBrowserChallengeError,
  type ScrapeBrowserFetchBufferOptions,
  type ScrapeBrowserFetchPageOptions,
  type ScrapeBrowserResourceResponse
} from './scrapeBrowserTypes'

/** Default fallback selector indicating a real (non-challenge) page. */
const DEFAULT_CONTENT_SELECTOR = 'main, article, .movie-list .item, .movie-panel-info, h1'
const DOM_SETTLE_MIN_ELAPSED_MS = 1500
const DOM_SETTLE_STABLE_MS = 1000
const VERIFICATION_TIMEOUT_MS = 180_000
const PRE_LOGIN_CHECK_INTERVAL_MS = 1_000
const HELPER_TOOLBAR_HEIGHT = 46
const HELPER_TOOLBAR_ACTION_PROTOCOL = 'javdex-helper-action:'

type HelperBannerKind = 'none' | 'preLogin' | 'preLoginChallenge' | 'challenge'

function pageHostname(url: string): string {
  const parsed = URL.parse(url)
  return parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.hostname : ''
}

// Own the page view explicitly: BrowserWindow's internal page cannot be laid out
// through contentView.children or adopted into another WebContentsView.
type ScraperHelperWindow = BaseWindow & {
  webContents: WebContents
  loadURL(url: string): Promise<void>
}

function createScraperHelperWindow(
  options: Electron.BrowserWindowConstructorOptions
): ScraperHelperWindow {
  class HelperWindow extends BaseWindow {
    readonly webContents: WebContents

    constructor(options: Electron.BrowserWindowConstructorOptions) {
      super(options)
      const page = new WebContentsView({ webPreferences: options.webPreferences })
      this.webContents = page.webContents
      this.contentView.addChildView(page)
      const layout = (): void => {
        const { width, height } = this.contentView.getBounds()
        // Keep the external page below the app-owned controls, even between prompts.
        page.setBounds({ x: 0, y: HELPER_TOOLBAR_HEIGHT, width, height: Math.max(1, height - HELPER_TOOLBAR_HEIGHT) })
      }
      layout()
      this.on('resize', layout)
      this.on('closed', () => {
        if (!this.webContents.isDestroyed()) this.webContents.close()
      })
    }

    loadURL(url: string): Promise<void> {
      return this.webContents.loadURL(url)
    }
  }
  return new HelperWindow(options)
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function buildHelperToolbarHtml(
  kind: HelperBannerKind,
  pluginName = '',
  palette?: DesktopPalette
): string {
  const scheme = palette === 'glass-day' ? 'light' : palette === 'glass-night' ? 'dark' : null
  const dark = palette && palette !== 'light' && palette !== 'glass-day'
  const site = pluginName.trim() ? ` ${pluginName.trim()} ` : ''
  const message = {
    none: '元数据刮削 · 浏览器',
    preLogin: `刮削前预登录 · 请确认${site}登录状态`,
    preLoginChallenge: '请先完成人机验证，再确认登录状态',
    challenge: '刮削已暂停 · 请完成 Cloudflare 人机验证'
  }[kind]
  const status = {
    none: message,
    preLogin: `请在当前页登录或确认${site}已登录，然后点击「登录完成」。`,
    preLoginChallenge: `请先完成 Cloudflare 人机验证，确认${site}已登录后点击「登录完成」。`,
    challenge: '请在当前页完成 Cloudflare 人机验证，然后点击「验证通过」继续刮削。'
  }[kind]
  const warning = kind === 'challenge' || kind === 'preLoginChallenge'
  const icon = kind === 'none' ? '' : `
        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          ${warning
            ? '<path d="M12 2 3.5 5.5V12c0 4.5 4 8 8.5 10 4.5-2 8.5-5.5 8.5-10V5.5Z"/><path d="M12 8v4m0 4h.01"/>'
            : '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v1"/>'}
        </svg>`
  const action = (name: string, label: string, primary = false): string =>
    `<a class="toolbar-action${primary ? ' toolbar-action--primary' : ''}" draggable="false" href="${HELPER_TOOLBAR_ACTION_PROTOCOL}//${name}">${label}</a>`
  const actions = kind === 'none' ? '' : action('refresh', '刷新页面') + (kind === 'challenge'
    ? action('save', '保存页面') + action('challenge-passed', '验证通过', true)
    : action('pre-login-done', '登录完成', true))

  return `<!doctype html>
<html lang="zh-CN"${scheme ? ` data-glass="${scheme}"` : ''}>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      :root {
        color-scheme: ${dark ? 'dark' : 'light'};
        --surface-banner: light-dark(#f6f6f7, #1c1d20);
        --surface-control: color-mix(in srgb, var(--text-primary) 7%, transparent);
        --surface-control-hover: color-mix(in srgb, var(--text-primary) 14%, transparent);
        --surface-selected: #2878d7;
        --text-primary: light-dark(#29292d, #f0f2f5);
        --text-secondary: light-dark(#48484e, #d1d6dd);
        --text-accent: light-dark(#2f5fa3, #7fb0dc);
        --text-warning: color-mix(in srgb, light-dark(#b2762d, #c7924e) 78%, var(--text-primary));
        --text-on-accent: #ffffff;
        --border-subtle: color-mix(in srgb, var(--text-primary) 14%, transparent);
        --focus-ring: #2878d7;
      }
      :root[data-glass] {
        --surface-banner: linear-gradient(115deg, light-dark(oklch(93% 0.039 242), oklch(30% 0.042 247)), light-dark(white, oklch(24% 0.018 247)));
        --surface-control: light-dark(white, oklch(34% 0.022 241));
        --surface-control-hover: light-dark(oklch(93% 0.017 234), oklch(40% 0.033 239));
        --surface-selected: light-dark(oklch(46% 0.134 246), oklch(80% 0.115 230));
        --text-primary: light-dark(oklch(24% 0.034 249), oklch(97.5% 0.005 240));
        --text-secondary: light-dark(oklch(37% 0.039 246), oklch(87% 0.018 233));
        --text-accent: light-dark(oklch(40% 0.125 246), oklch(87% 0.091 222));
        --text-warning: light-dark(oklch(45% 0.109 63), oklch(83% 0.12 77));
        --text-on-accent: light-dark(white, oklch(20% 0.041 249));
        --border-subtle: color-mix(in srgb, var(--text-primary) 19%, transparent);
        --focus-ring: var(--surface-selected);
        --radius-control: 11px;
      }
      * { box-sizing: border-box; }
      html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; }
      body {
        color: var(--text-primary);
        background: var(--surface-banner);
        border-bottom: 1px solid var(--border-subtle);
        font: 13px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
        user-select: none;
      }
      .toolbar {
        display: flex;
        align-items: center;
        width: 100%;
        height: 100%;
        --safe-start: env(titlebar-area-x, 0px);
        --safe-end: max(0px, 100vw - env(titlebar-area-width, 100vw) - var(--safe-start));
        padding-inline: calc(var(--safe-start) + 12px) calc(var(--safe-end) + 12px);
        gap: 10px;
        app-region: drag;
      }
      .toolbar-status {
        display: flex;
        align-items: center;
        color: var(--text-secondary);
        min-width: 0;
        flex: 1;
        height: 100%;
        gap: 8px;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .toolbar-status svg { flex: none; }
      .toolbar-status--info { color: var(--text-accent); }
      .toolbar-status--warning { color: var(--text-warning); }
      .toolbar-message {
        min-width: 0;
        overflow: hidden;
        font-weight: 600;
        text-overflow: ellipsis;
      }
      .toolbar-actions {
        app-region: no-drag;
        display: flex;
        flex: 0 0 auto;
        align-items: center;
        gap: 6px;
      }
      .toolbar-action {
        display: inline-flex;
        align-items: center;
        min-height: 32px;
        padding: 0 9px;
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-control, 6px);
        color: var(--text-primary);
        background: var(--surface-control);
        text-decoration: none;
        white-space: nowrap;
      }
      .toolbar-action:hover { background: var(--surface-control-hover); }
      .toolbar-action:active { transform: translateY(1px); }
      .toolbar-action:focus-visible {
        outline: 2px solid var(--focus-ring);
        outline-offset: 1px;
      }
      .toolbar-action--primary {
        color: var(--text-on-accent);
        border-color: var(--surface-selected);
        background: var(--surface-selected);
      }
      .toolbar-action--primary:hover { background: var(--surface-selected); filter: brightness(0.94); }
    </style>
  </head>
  <body>
    <header class="toolbar">
      <div class="toolbar-status${kind === 'none' ? '' : warning ? ' toolbar-status--warning' : ' toolbar-status--info'}" role="status">
        ${icon}
        <span class="toolbar-message" title="${escapeHtml(status)}">${escapeHtml(message)}</span>
      </div>
      ${actions && `<nav class="toolbar-actions" aria-label="刮削操作">${actions}</nav>`}
    </header>
  </body>
</html>`
}

interface Brand {
  brand: string
  version: string
}

function getResponseHeader(
  headers: Record<string, string | string[]> | undefined,
  name: string
): string | null {
  if (!headers) return null
  const key = Object.keys(headers).find((item) => item.toLowerCase() === name.toLowerCase())
  if (!key) return null
  const value = headers[key]
  return Array.isArray(value) ? value.join(',') : value
}

/**
 * Injected at document-start in the verification window. Masks the two cheapest
 * automation tells (navigator.webdriver / missing window.chrome) so Cloudflare's
 * client-side fingerprinting matches a real Chrome.
 */
const STEALTH_DOC_JS = `
try {
  Object.defineProperty(navigator, 'webdriver', { get: () => false, configurable: true });
} catch (e) {}
try {
  if (!window.chrome) { window.chrome = { runtime: {} }; }
} catch (e) {}
`

/**
 * Ensure a `sec-ch-ua`(-style) brand list contains the `"Google Chrome"` brand.
 * Electron/Chromium emits only `"Chromium"` + a GREASE token, which Cloudflare
 * treats as an instant bot signal. We preserve Chromium's natural GREASE token
 * and append `"Google Chrome"` with the same version as Chromium. If the source
 * header is missing entirely, we synthesize a plausible Chrome value.
 */
function injectGoogleChrome(existing: string | undefined, major: string, full = false): string {
  const ver = full ? `${major}.0.0.0` : major
  if (existing && existing.trim()) {
    if (/google chrome/i.test(existing)) return existing
    // Reuse the Chromium brand's version if present so versions stay aligned.
    const m = existing.match(/"Chromium";v="([^"]+)"/i)
    const chromeVer = m ? m[1] : ver
    return `${existing.trim()}, "Google Chrome";v="${chromeVer}"`
  }
  const grease = full ? '"Not(A:Brand";v="8.0.0.0"' : '"Not(A:Brand";v="8"'
  return `${grease}, "Chromium";v="${ver}", "Google Chrome";v="${ver}"`
}

/**
 * Manages a single visible "verification" browser window used to fetch JavDB
 * pages. The user solves Cloudflare manually (refresh / 验证通过 in the window
 * menu); the persistent session then carries the clearance cookie for subsequent
 * requests, which resolve automatically.
 */
export class ScrapeBrowserHelperRuntime {
  private toolbarPalette: DesktopPalette = 'light'
  private win: ScraperHelperWindow | null = null
  private windowPresentationAllowed = true
  private revealAfterUnlock = false
  private helperToolbarView: WebContentsView | null = null
  private toolbarReady: Promise<void> = Promise.resolve()
  private ses: Session | null = null
  private proxySetting?: string
  private readonly relaxedChallengeHosts = new Set<string>()
  private confirmedChallengeHost = ''
  private challengeBannerHost = ''
  private preLogin: { pluginName: string; done: boolean; nextCheckAt: number } | null = null
  private bannerCheckRevision = 0
  private helperBannerKind: HelperBannerKind = 'none'
  private stealthApplied = false
  private headerStealthInstalled = false
  private mainFrameChallengeUrl = ''
  private navigationRevision = 0
  /**
   * All page loads share the single scraper window, so a second navigation
   * cancels the first and both callers would read back the same DOM. Page
   * fetches and pre-login therefore run one at a time.
   */
  private pageQueue: Promise<void> = Promise.resolve()

  private enqueuePageWork<T>(work: () => Promise<T>): Promise<T> {
    const run = this.pageQueue.then(work, work)
    this.pageQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** Image bodies captured from the scraper window via CDP Network. */
  private readonly imageBodyCache = new ImageBodyLruCache()
  private networkCaptureWc: WebContents | null = null
  /** Bumped on cache clear so in-flight getResponseBody cannot write stale pages. */
  private networkCacheGeneration = 0
  /** requestId → URLs seen on that request (including redirects). */
  private readonly networkRequestUrls = new Map<string, Set<string>>()
  /** requestId → metadata for in-flight image responses awaiting body. */
  private readonly pendingImageRequests = new Map<
    string,
    { mimeType: string; status: number; type: string }
  >()
  private readonly onDebuggerMessage = (
    _event: Electron.Event,
    method: string,
    params: unknown
  ): void => {
    this.handleDebuggerNetworkMessage(method, params)
  }
  private readonly actionNetwork = new ActionNetworkCapture()

  constructor(private readonly onWindowClosed?: () => void) {}

  setToolbarPalette(palette: DesktopPalette = 'light'): void {
    if (palette === this.toolbarPalette) return
    this.toolbarPalette = palette
    syncWindowChrome(this.win, palette)
    this.renderHelperToolbar(this.helperBannerKind, this.preLogin?.pluginName)
  }

  setWindowPresentationAllowed(allowed: boolean): void {
    if (this.windowPresentationAllowed === allowed) return
    this.windowPresentationAllowed = allowed
    const win = this.win
    if (!win || win.isDestroyed()) return
    if (!allowed) {
      this.revealAfterUnlock = win.isVisible()
      win.hide()
    } else if (this.revealAfterUnlock) {
      this.revealAfterUnlock = false
      win.showInactive()
    }
  }

  private presentWindow(win: ScraperHelperWindow, focus = false, stealFocus = false): void {
    if (win.isDestroyed()) return
    if (!this.windowPresentationAllowed) {
      this.revealAfterUnlock = true
      return
    }
    if (!win.isVisible()) win.show()
    if (stealFocus) app.focus({ steal: true })
    if (focus) win.focus()
  }

  async initialize(signal?: AbortSignal): Promise<{ targetId: string; toolbarTargetId: string }> {
    signal?.throwIfAborted()
    const win = this.ensureWindow()
    await this.toolbarReady
    await this.ensureStealth(win)
    signal?.throwIfAborted()
    return {
      targetId: win.webContents.getOrCreateDevToolsTargetId(),
      toolbarTargetId: this.helperToolbarView!.webContents.getOrCreateDevToolsTargetId()
    }
  }

  private getSession(): Session {
    if (!this.ses) {
      this.ses = session.defaultSession
      this.ses.setUserAgent(cleanUserAgent())
      this.installHeaderStealth(this.ses)
      app.on('login', (event, webContents, _details, auth, callback) => {
        if (webContents?.session !== this.ses) return
        const credentials = proxyCredentials(this.proxySetting, auth)
        if (!credentials.length) return
        event.preventDefault()
        callback(...credentials)
      })
    }
    return this.ses
  }

  /**
   * Rewrite outgoing request headers on EVERY request (including the first one
   * Cloudflare evaluates) so they look like a real Chrome:
   *  - force the clean, Electron-free User-Agent
   *  - repair `sec-ch-ua` / `sec-ch-ua-full-version-list` to include "Google Chrome",
   *    deduplicating case-variant keys (Chromium emits lowercase `sec-ch-ua`).
   * Electron's native client hints only take effect from the 2nd request, so this
   * deterministic rewrite is what actually fixes the initial challenge.
   */
  private installHeaderStealth(ses: Session): void {
    if (this.headerStealthInstalled) return
    this.headerStealthInstalled = true

    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const profile = getScrapeUaProfile()
      const headers = details.requestHeaders
      let secChUa: string | undefined
      let fullVerList: string | undefined

      // Collect + strip every sec-ch-ua* variant and force the clean UA.
      for (const key of Object.keys(headers)) {
        const lk = key.toLowerCase()
        if (lk === 'sec-ch-ua') {
          secChUa = headers[key]
          delete headers[key]
        } else if (lk === 'sec-ch-ua-full-version-list') {
          fullVerList = headers[key]
          delete headers[key]
        } else if (lk === 'user-agent') {
          delete headers[key]
        }
      }

      headers['User-Agent'] = profile.userAgent
      headers['sec-ch-ua'] = injectGoogleChrome(secChUa, profile.major)
      if (fullVerList) {
        headers['sec-ch-ua-full-version-list'] = injectGoogleChrome(fullVerList, profile.major, true)
      }
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'sec-ch-ua-mobile')) {
        headers['sec-ch-ua-mobile'] = '?0'
      }
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'sec-ch-ua-platform')) {
        headers['sec-ch-ua-platform'] = profile.secChUaPlatform
      }

      callback({ requestHeaders: headers })
    })

    ses.webRequest.onHeadersReceived((details, callback) => {
      if (details.resourceType === 'mainFrame' && details.webContentsId === this.win?.webContents.id) {
        this.mainFrameChallengeUrl =
          getResponseHeader(details.responseHeaders, 'cf-mitigated')?.toLowerCase() === 'challenge' ? details.url : ''
      }
      callback({})
    })
  }

  /** Apply (or clear) a proxy for the scraper session. */
  async setProxy(proxyUrl: string | undefined, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const setting = proxyUrl?.trim() ?? ''
    if (setting !== this.proxySetting) {
      const ses = this.getSession()
      await ses.setProxy(electronProxyConfig(setting))
      await ses.closeAllConnections()
      this.proxySetting = setting
    }
    signal?.throwIfAborted()
  }

  private ensureWindow(): ScraperHelperWindow {
    if (this.win && !this.win.isDestroyed()) return this.win

    const ua = cleanUserAgent()
    this.getSession()

    const win = createScraperHelperWindow({
      width: 1080,
      minWidth: 800,
      height: 820,
      // Resource-only plugins need the session, but no visible verification UI.
      show: false,
      title: '元数据刮削 · 浏览器',
      ...windowChrome(this.toolbarPalette, 'helper'),
      webPreferences: {
        session: this.getSession(),
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    win.setMenu(null)
    win.setMenuBarVisibility(false)
    this.createHelperToolbar(win)
    win.webContents.setUserAgent(ua)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-attach-webview', (event) => event.preventDefault())

    // Keep the banner in sync with login and challenge state.
    const syncBanner = (): void => { void this.syncHelperBanner(win) }
    win.webContents.on('dom-ready', syncBanner)
    win.webContents.on('did-finish-load', syncBanner)
    win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return
      this.navigationRevision++
      this.mainFrameChallengeUrl = ''
    })
    win.on('show', () => {
      if (!this.windowPresentationAllowed) win.hide()
    })

    win.on('closed', () => {
      if (this.win !== win) return
      const toolbar = this.helperToolbarView
      this.helperToolbarView = null
      if (toolbar && !toolbar.webContents.isDestroyed()) toolbar.webContents.close()
      this.teardownNetworkBodyCapture()
      this.clearNetworkImageCache()
      this.win = null
      this.stealthApplied = false
      this.preLogin = null
      this.helperBannerKind = 'none'
      this.relaxedChallengeHosts.clear()
      this.confirmedChallengeHost = ''
      this.challengeBannerHost = ''
      this.mainFrameChallengeUrl = ''
      this.onWindowClosed?.()
    })

    this.win = win
    return win
  }

  private createHelperToolbar(win: ScraperHelperWindow): void {
    const toolbar = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    this.helperToolbarView = toolbar
    win.contentView.addChildView(toolbar)
    toolbar.setBackgroundColor('#00000000')
    const layout = (): void => {
      toolbar.setBounds({ x: 0, y: 0, width: win.contentView.getBounds().width, height: HELPER_TOOLBAR_HEIGHT })
    }
    layout()
    win.on('resize', layout)

    toolbar.webContents.on('will-navigate', (event, url) => {
      if (url.startsWith('data:text/html')) return
      event.preventDefault()
      this.handleHelperToolbarAction(url, win)
    })
    toolbar.webContents.setWindowOpenHandler(({ url }) => {
      this.handleHelperToolbarAction(url, win)
      return { action: 'deny' }
    })
    this.toolbarReady = toolbar.webContents.loadURL(this.buildHelperToolbarDataUrl('none'))
    void this.toolbarReady.catch(() => {}) // initialize() propagates startup failures.
  }

  private buildHelperToolbarDataUrl(kind: HelperBannerKind, pluginName = ''): string {
    return `data:text/html;charset=utf-8,${encodeURIComponent(buildHelperToolbarHtml(kind, pluginName, this.toolbarPalette))}`
  }

  private renderHelperToolbar(kind: HelperBannerKind, pluginName = ''): void {
    const toolbar = this.helperToolbarView
    if (!toolbar || toolbar.webContents.isDestroyed()) return
    void toolbar.webContents.loadURL(this.buildHelperToolbarDataUrl(kind, pluginName)).catch(() => {})
  }

  private handleHelperToolbarAction(url: string, win: ScraperHelperWindow): void {
    if (!url.startsWith(HELPER_TOOLBAR_ACTION_PROTOCOL)) return
    let action = ''
    try {
      const parsed = new URL(url)
      action = parsed.hostname || parsed.pathname.replace(/^\//, '')
    } catch {
      return
    }

    switch (action) {
      case 'refresh':
        if (!win.isDestroyed()) win.webContents.reload()
        break
      case 'save':
        if (!win.isDestroyed()) void this.savePageDebug(win)
        break
      case 'pre-login-done':
        this.completePreLogin(win)
        break
      case 'challenge-passed': {
        if (this.win !== win || win.isDestroyed() || this.helperBannerKind !== 'challenge') break
        const hostname = pageHostname(win.webContents.getURL())
        if (!hostname || hostname !== this.challengeBannerHost) break
        this.relaxedChallengeHosts.add(hostname)
        this.confirmedChallengeHost = hostname
        this.removeHelperBanner(win)
        break
      }
    }
  }

  /**
   * Make the verification window indistinguishable from a real Chrome at the
   * client-hint level. Electron's `setUserAgent` only rewrites the UA string and
   * leaves `sec-ch-ua` / `navigator.userAgentData` reporting "Chromium" without
   * "Google Chrome" — an instant Cloudflare bot flag. We use CDP
   * `Network.setUserAgentOverride` (the same mechanism Chrome DevTools uses) to
   * align the UA string, the client-hint headers AND navigator.userAgentData,
   * injecting the missing "Google Chrome" brand while preserving Chromium's real
   * GREASE token.
   */
  private detachDebugger(wc: WebContents): void {
    this.teardownNetworkBodyCapture()
    try {
      if (wc.debugger.isAttached()) wc.debugger.detach()
    } catch {
      /* ignore */
    }
  }

  private clearNetworkImageCache(): void {
    this.networkCacheGeneration += 1
    this.imageBodyCache.clear()
    this.networkRequestUrls.clear()
    this.pendingImageRequests.clear()
  }

  private teardownNetworkBodyCapture(): void {
    const wc = this.networkCaptureWc
    this.networkCaptureWc = null
    if (!wc || wc.isDestroyed()) return
    try {
      wc.debugger.removeListener('message', this.onDebuggerMessage)
    } catch {
      /* ignore */
    }
  }

  private installNetworkBodyCapture(wc: WebContents): void {
    if (this.networkCaptureWc === wc) return
    this.teardownNetworkBodyCapture()
    this.networkCaptureWc = wc
    wc.debugger.on('message', this.onDebuggerMessage)
  }

  private rememberNetworkRequestUrl(requestId: string, url: string | undefined): void {
    if (!url || !normalizeNetworkUrl(url)) return
    let urls = this.networkRequestUrls.get(requestId)
    if (!urls) {
      urls = new Set()
      this.networkRequestUrls.set(requestId, urls)
    }
    urls.add(url)
  }

  private handleDebuggerNetworkMessage(method: string, params: unknown): void {
    if (!params || typeof params !== 'object') return
    const p = params as Record<string, unknown>
    const requestId = typeof p.requestId === 'string' ? p.requestId : ''
    if (!requestId) return

    if (method === 'Network.requestWillBeSent') {
      const request = p.request as { url?: string; method?: string; postData?: string } | undefined
      this.rememberNetworkRequestUrl(requestId, request?.url)
      const redirect = p.redirectResponse as { url?: string } | undefined
      this.rememberNetworkRequestUrl(requestId, redirect?.url)
      this.actionNetwork.rememberRequest({
        requestId,
        url: request?.url,
        method: request?.method,
        type: typeof p.type === 'string' ? p.type : '',
        postData: request?.postData
      })
      return
    }

    if (method === 'Network.responseReceived') {
      const response = p.response as
        | { url?: string; status?: number; mimeType?: string }
        | undefined
      this.rememberNetworkRequestUrl(requestId, response?.url)
      const type = typeof p.type === 'string' ? p.type : ''
      const status = typeof response?.status === 'number' ? response.status : 0
      const mimeType = typeof response?.mimeType === 'string' ? response.mimeType : ''
      this.actionNetwork.rememberResponse({
        requestId,
        url: response?.url,
        status,
        type
      })
      if (!isImageNetworkResource({ type, mimeType, status })) {
        return
      }
      this.pendingImageRequests.set(requestId, { mimeType, status, type })
      return
    }

    if (method === 'Network.loadingFinished') {
      if (!this.pendingImageRequests.has(requestId)) {
        this.networkRequestUrls.delete(requestId)
        return
      }
      void this.captureNetworkImageBody(requestId)
      return
    }

    if (method === 'Network.loadingFailed') {
      this.pendingImageRequests.delete(requestId)
      this.networkRequestUrls.delete(requestId)
    }
  }

  private async captureNetworkImageBody(requestId: string): Promise<void> {
    const wc = this.networkCaptureWc
    if (!wc || wc.isDestroyed()) return
    if (!wc.debugger.isAttached()) return

    const urls = this.networkRequestUrls.get(requestId)
    this.pendingImageRequests.delete(requestId)
    this.networkRequestUrls.delete(requestId)
    if (!urls?.size) return

    const generation = this.networkCacheGeneration
    try {
      const result = (await wc.debugger.sendCommand('Network.getResponseBody', {
        requestId
      })) as { body?: string; base64Encoded?: boolean }
      if (generation !== this.networkCacheGeneration) return
      const raw = typeof result.body === 'string' ? result.body : ''
      if (!raw) return
      const buf = result.base64Encoded
        ? Buffer.from(raw, 'base64')
        : Buffer.from(raw, 'binary')
      if (!hasImageMagicBytes(buf)) return
      this.imageBodyCache.set(urls, buf)
    } catch {
      /* Body may already be evicted from the debugger; fetchBuffer will fall back. */
    }
  }

  private async applyStealthViaCdp(win: ScraperHelperWindow): Promise<void> {
    const wc = win.webContents
    const profile = getScrapeUaProfile()

    // Load a blank document so navigator.userAgentData is queryable.
    await wc.loadURL('about:blank').catch(() => {})

    // Capture Chromium's *natural* client hints (correct GREASE token).
    let natural: {
      brands?: Brand[]
      mobile?: boolean
      platform?: string
      high?: {
        platform?: string
        platformVersion?: string
        architecture?: string
        bitness?: string
        model?: string
        uaFullVersion?: string
        fullVersionList?: Brand[]
      }
    } | null = null
    try {
      const raw = await wc.executeJavaScript(
        `(async () => {
          const uad = navigator.userAgentData;
          if (!uad) return null;
          let high = {};
          try {
            high = await uad.getHighEntropyValues(['platform','platformVersion','architecture','bitness','model','uaFullVersion','fullVersionList']);
          } catch (e) {}
          return JSON.stringify({ brands: uad.brands, mobile: uad.mobile, platform: uad.platform, high });
        })()`
      )
      if (raw) natural = JSON.parse(raw)
    } catch {
      /* fall back to synthesized values below */
    }

    const { userAgent: ua, major, fullVersion } = profile

    const withGoogleChrome = (list: Brand[] | undefined, fallbackVer: string): Brand[] => {
      let brands = (list && list.length ? list : [{ brand: 'Chromium', version: fallbackVer }]).filter(
        (b) => !/electron|javdex/i.test(b.brand)
      )
      if (!brands.some((b) => b.brand === 'Google Chrome')) {
        const chromium = brands.find((b) => /chromium/i.test(b.brand))
        brands = [...brands, { brand: 'Google Chrome', version: chromium?.version || fallbackVer }]
      }
      return brands
    }

    const brands = withGoogleChrome(natural?.brands, major)
    const fullVersionList = withGoogleChrome(
      natural?.high?.fullVersionList,
      fullVersion
    ).map((b) => ({ brand: b.brand, version: b.version.includes('.') ? b.version : `${b.version}.0.0.0` }))

    const high = natural?.high ?? {}
    const platform = high.platform || natural?.platform || profile.platform
    const platformVersion = high.platformVersion || profile.platformVersion

    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
    await wc.debugger.sendCommand('Network.enable')
    this.installNetworkBodyCapture(wc)
    await wc.debugger.sendCommand('Page.enable')
    await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: STEALTH_DOC_JS })
    await wc.debugger.sendCommand('Network.setUserAgentOverride', {
      userAgent: ua,
      acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8,ja;q=0.7',
      platform,
      userAgentMetadata: {
        brands,
        fullVersionList,
        fullVersion: high.uaFullVersion || fullVersion,
        platform,
        platformVersion,
        architecture: high.architecture || profile.architecture,
        model: high.model || '',
        mobile: !!natural?.mobile,
        bitness: high.bitness || profile.bitness,
        wow64: false
      }
    })
  }

  private async ensureStealth(win: ScraperHelperWindow): Promise<void> {
    if (this.stealthApplied) return
    const wc = win.webContents

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.applyStealthViaCdp(win)
        this.stealthApplied = true
        return
      } catch (err) {
        this.detachDebugger(wc)
        console.warn(
          `[scrapeBrowser] CDP stealth attempt ${attempt}/2 failed:`,
          (err as Error).message
        )
        if (attempt < 2) await this.sleep(250)
      }
    }

    console.warn(
      '[scrapeBrowser] CDP stealth unavailable after retries; HTTP client hints still rewritten via session hook'
    )
  }

  private async readPageChallengeSample(win: ScraperHelperWindow): Promise<string> {
    return win.webContents
      .executeJavaScript(
        `(() => {
          const title = document.title || '';
          const bodyText = ((document.body && document.body.innerText) || '').slice(0, 8000);
          const html = (document.documentElement && document.documentElement.outerHTML || '').slice(0, 30000);
          return title + '\\n' + bodyText + '\\n' + html;
        })()`
      )
      .catch(() => '')
  }

  private async savePageDebug(win: ScraperHelperWindow): Promise<void> {
    const sample = await this.readPageChallengeSample(win)
    const pageUrl = win.webContents.getURL()
    const cfMitigated = this.hasMainFrameChallengeHeader(pageUrl)
    const diagnosis = diagnoseCloudflareChallenge(sample, {
      cfMitigated,
      allowNormalContentOverride: true
    })
    const html = await this.readHtml(win).catch(() => '')
    const suggestedName = (() => {
      try {
        const { hostname, pathname } = new URL(pageUrl)
        const slug = pathname.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'page'
        return `${hostname}-${slug}-${Date.now()}.html`
      } catch {
        return `challenge-debug-${Date.now()}.html`
      }
    })()

    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '保存页面',
      defaultPath: suggestedName,
      filters: [{ name: 'HTML', extensions: ['html'] }]
    })
    if (canceled || !filePath) return

    await fs.writeFile(filePath, html, 'utf8')
    const metaPath = `${filePath.replace(/\.html?$/i, '')}.challenge-meta.json`
    await fs.writeFile(
      metaPath,
      JSON.stringify(
        {
          savedAt: new Date().toISOString(),
          url: pageUrl,
          cfMitigated,
          diagnosis
        },
        null,
        2
      ),
      'utf8'
    )

    const noticePath = path.basename(metaPath)
    await dialog.showMessageBox(win, {
      type: 'info',
      title: '页面已保存',
      message: '页面 HTML 与 challenge 诊断信息已保存。',
      detail: `${path.basename(filePath)}\n${noticePath}`,
      buttons: ['确定']
    })
  }

  private hasMainFrameChallengeHeader(url: string): boolean {
    return !!this.mainFrameChallengeUrl && url.split('#', 1)[0] === this.mainFrameChallengeUrl
  }

  private async isPageChallenge(win: ScraperHelperWindow): Promise<boolean> {
    const cfMitigated = this.hasMainFrameChallengeHeader(win.webContents.getURL())
    const sample = await this.readPageChallengeSample(win)
    return isCloudflareChallengeText(sample, {
      cfMitigated,
      allowNormalContentOverride: true
    })
  }

  private applyHelperBanner(win: ScraperHelperWindow, kind: Exclude<HelperBannerKind, 'none'>): void {
    if (win.isDestroyed()) return
    this.helperBannerKind = kind
    this.renderHelperToolbar(kind, this.preLogin?.pluginName)
  }

  private completePreLogin(win: ScraperHelperWindow): void {
    if (this.win !== win || win.isDestroyed() || !this.preLogin) return
    this.preLogin.done = true
    this.removeHelperBanner(win)
  }

  private showChallengeBanner(win: ScraperHelperWindow, hostname: string): void {
    if (win.isDestroyed() || (this.helperBannerKind === 'challenge' && hostname === this.challengeBannerHost)) return
    this.challengeBannerHost = hostname
    this.applyHelperBanner(win, 'challenge')
    this.presentWindow(win, true, true)
  }

  private removeHelperBanner(win: ScraperHelperWindow): void {
    if (win.isDestroyed() || this.helperBannerKind === 'none') return
    this.helperBannerKind = 'none'
    this.challengeBannerHost = ''
    this.renderHelperToolbar('none')
  }

  private async syncHelperBanner(win: ScraperHelperWindow): Promise<void> {
    const preLogin = this.preLogin
    if (win.isDestroyed() || preLogin?.done) return
    const check = ++this.bannerCheckRevision
    const url = win.webContents.getURL()
    const hostname = pageHostname(url)
    if (!preLogin && this.relaxedChallengeHosts.has(hostname)) {
      // On a confirmed host only the active content wait can escalate.
      if (this.challengeBannerHost !== hostname) this.removeHelperBanner(win)
      return
    }
    const navigation = this.navigationRevision
    if (preLogin) preLogin.nextCheckAt = Infinity
    const challenge = await this.isPageChallenge(win)
    if (check !== this.bannerCheckRevision) return
    if (preLogin) preLogin.nextCheckAt = Date.now() + PRE_LOGIN_CHECK_INTERVAL_MS
    if (win.isDestroyed() || navigation !== this.navigationRevision || url !== win.webContents.getURL() ||
      this.preLogin !== preLogin || preLogin?.done) return
    if (preLogin) {
      // Verification changes only the instructions. Login always needs explicit confirmation.
      const kind = challenge ? 'preLoginChallenge' : 'preLogin'
      if (this.helperBannerKind !== kind) this.applyHelperBanner(win, kind)
      return
    }
    if (this.relaxedChallengeHosts.has(hostname)) return
    if (challenge) this.showChallengeBanner(win, hostname)
    else this.removeHelperBanner(win)
  }

  private consumeChallengeConfirmation(hostname: string): boolean {
    if (!hostname || hostname !== this.confirmedChallengeHost) return false
    this.confirmedChallengeHost = ''
    return true
  }

  /**
   * Load a URL in the verification window and return its HTML once the page is
   * ready — either auto-detected real content, or after the user clicks
   * 「验证通过」. Throws on timeout or if the window is closed.
   *
   * Concurrent calls are queued rather than run in parallel, so a plugin may
   * safely fan out over several URLs without them clobbering each other.
   */
  async fetchPage(
    url: string,
    options: ScrapeBrowserFetchPageOptions = {},
    signal?: AbortSignal
  ): Promise<string> {
    // The timeout budget starts inside loadPageExclusively, so queueing never
    // eats into a caller's timeoutMs.
    return this.enqueuePageWork(() => this.loadPageExclusively(url, options, signal))
  }

  private async loadPageExclusively(
    url: string,
    options: ScrapeBrowserFetchPageOptions,
    signal?: AbortSignal
  ): Promise<string> {
    signal?.throwIfAborted()
    const {
      readySelector = DEFAULT_CONTENT_SELECTOR,
      timeoutMs = 180000,
      settleWhenText,
      returnOnChallenge = false
    } = options
    const settlePattern = settleWhenText?.source
    const settleFlags = settleWhenText?.flags.includes('i') ? 'i' : ''
    const win = this.ensureWindow()
    this.confirmedChallengeHost = ''

    // Align client hints with a real Chrome before hitting Cloudflare.
    await this.ensureStealth(win)

    this.presentWindow(win)

    // Drop previous page images so cover/sample downloads cannot reuse a stale body.
    this.clearNetworkImageCache()

    await win.loadURL(url).catch(() => {
      /* navigation errors are tolerated; we poll the document state below */
    })

    const start = Date.now()
    const waitBudget = new ScrapeBrowserWaitBudget(start, timeoutMs, VERIFICATION_TIMEOUT_MS)
    let stableContentSince = 0
    let lastStableSignature = ''

    while (true) {
      signal?.throwIfAborted()
      if (!this.win || this.win.isDestroyed()) {
        throw new Error('验证窗口已被关闭')
      }

      const navigation = this.navigationRevision
      const info = await win.webContents
        .executeJavaScript(
          `(() => {
            const title = document.title || '';
            const bodyText = (document.body && document.body.innerText) || '';
            const sample = bodyText + ' ' + title;
            const text = sample.slice(0, 5000);
            const hasContent = !!document.querySelector(${JSON.stringify(readySelector)});
            const readyState = document.readyState || '';
            const textLength = text.trim().length;
            const bodyChildCount = document.body ? document.body.children.length : 0;
            const htmlLength = document.documentElement ? document.documentElement.outerHTML.length : 0;
            const pageUrl = location.href;
            let settled = false;
            ${
              settlePattern
                ? `try {
              settled = new RegExp(${JSON.stringify(settlePattern)}, ${JSON.stringify(
                    settleFlags
                  )}).test(text);
            } catch (e) { settled = false; }`
                : 'settled = false;'
            }
            const signature = [pageUrl, title, readyState, textLength, bodyChildCount, htmlLength].join('|');
            return { title, hasContent, settled, readyState, textLength, bodyChildCount, htmlLength, pageUrl, signature };
          })()`
        )
        .catch(() => ({
          title: '',
          hasContent: false,
          settled: false,
          readyState: '',
          textLength: 0,
          bodyChildCount: 0,
          htmlLength: 0,
          pageUrl: '',
          signature: ''
        }))

      if (win.isDestroyed()) throw new Error('验证窗口已被关闭')
      const url = win.webContents.getURL()
      const isChallenge = await this.isPageChallenge(win)
      if (win.isDestroyed()) throw new Error('验证窗口已被关闭')
      const currentDocument = navigation === this.navigationRevision && url === win.webContents.getURL() && info.pageUrl === url
      const hostname = pageHostname(url)
      const relaxed = this.relaxedChallengeHosts.has(hostname)
      const confirmed = currentDocument && this.consumeChallengeConfirmation(hostname)
      // A challenge document can satisfy the generic selector and DOM-settle fallback.
      const expectedContent = currentDocument && (info.settled || options.readySelector !== undefined && info.hasContent)
      const frameIdle = !win.webContents.isLoading() && !win.webContents.isLoadingMainFrame()
      const hasAnyDom =
        info.textLength > 0 || info.bodyChildCount > 0 || info.htmlLength > 200
      const hasTerminalDomState =
        info.readyState === 'complete' &&
        frameIdle &&
        hasAnyDom &&
        Date.now() - start > DOM_SETTLE_MIN_ELAPSED_MS
      const mayResolve = currentDocument && (isChallenge
        ? relaxed && expectedContent
        : info.hasContent || info.settled || hasTerminalDomState)
      const now = Date.now()
      const waitStatus = waitBudget.update(now, { detected: currentDocument && isChallenge, relaxed, expectedContent, confirmed })
      const waiting = waitStatus === 'waiting-for-verification' || waitStatus === 'verification-timeout'
      if (waiting) this.showChallengeBanner(win, hostname)
      else if (currentDocument) this.removeHelperBanner(win)
      if (waitStatus === 'verification-timeout') {
        throw new Error('验证超时：请在弹出的窗口中完成 Cloudflare 验证后点击「验证通过」')
      }
      if (waiting && returnOnChallenge) throw new ScrapeBrowserChallengeError({ url, title: info.title })

      if (confirmed) stableContentSince = 0
      if (mayResolve) {
        if (stableContentSince === 0 || lastStableSignature !== info.signature) {
          stableContentSince = now
          lastStableSignature = info.signature
        }
        if (now - stableContentSince > DOM_SETTLE_STABLE_MS) {
          return this.readHtml(win)
        }
      } else {
        stableContentSince = 0
        lastStableSignature = ''
      }
      if (waitStatus === 'page-timeout') break

      await this.sleep(700, signal)
    }

    this.presentWindow(win, true)
    throw new Error('页面加载超时：请检查 URL 或网络连接后重试')
  }

  private async readHtml(win: ScraperHelperWindow): Promise<string> {
    return win.webContents.executeJavaScript('document.documentElement.outerHTML')
  }

  private async htmlRegion(
    win: ScraperHelperWindow,
    params: Record<string, unknown>
  ): Promise<{ url: string; selector: string; html: string; truncated: boolean }> {
    const selector =
      typeof params.selector === 'string' && params.selector.trim() ? params.selector.trim() : 'body'
    const maxLength =
      typeof params.maxLength === 'number' && Number.isFinite(params.maxLength)
        ? Math.max(200, Math.min(20000, Math.round(params.maxLength)))
        : 12000
    return win.webContents.executeJavaScript(
      `(() => {
        const selector = ${JSON.stringify(selector)};
        const maxLength = ${maxLength};
        const el = document.querySelector(selector) || document.body;
        if (!el) throw new Error('Selector not found: ' + selector);
        const raw = (el.outerHTML || '').replace(/\\s+/g, ' ').trim();
        return {
          url: location.href,
          selector,
          html: raw.slice(0, maxLength),
          truncated: raw.length > maxLength
        };
      })()`
    )
  }

  private async evaluate(win: ScraperHelperWindow, params: Record<string, unknown>): Promise<unknown> {
    const expression =
      typeof params.expression === 'string' ? params.expression.trim() : ''
    const prepared = prepareBrowserEvaluate(
      expression,
      typeof params.timeoutMs === 'number' ? params.timeoutMs : undefined
    )
    return runPreparedBrowserEvaluate({
      execute: () => win.webContents.executeJavaScript(prepared.source),
      timeoutMs: prepared.timeoutMs,
      onTimeout: () => {
        // Reload destroys the timed-out execution context before the helper can serve another request.
        if (!win.isDestroyed()) win.webContents.reload()
      }
    })
  }

  private async pageStatus(
    win: ScraperHelperWindow
  ): Promise<{ url: string; title: string; isChallenge: boolean; imageCacheEntries: number }> {
    const url = win.webContents.getURL()
    const title = await win.webContents.executeJavaScript(`document.title || ''`).catch(() => '')
    const isChallenge = await this.isPageChallenge(win)
    return { url, title, isChallenge, imageCacheEntries: this.imageBodyCache.size }
  }

  async performAction(
    action: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<unknown> {
    signal?.throwIfAborted()
    const win = this.ensureWindow()
    await this.ensureStealth(win)
    this.presentWindow(win)

    switch (action) {
      case 'present':
        this.presentWindow(win, true)
        return this.pageStatus(win)
      case 'waitPreLogin':
        return this.enqueuePageWork(async () => {
          const queued = this.ensureWindow()
          await this.ensureStealth(queued)
          this.presentWindow(queued)
          return this.waitPreLogin(queued, params, signal)
        })
      case 'snapshot':
        return this.snapshot(win, params)
      case 'beginNetworkCapture':
        this.actionNetwork.begin()
        return true
      case 'inspect':
        return this.inspect(win, params)
      case 'click':
        return this.click(win, readSelector(params))
      case 'type':
        return this.type(win, readSelector(params), readText(params), params.clear === true)
      case 'press':
        return this.press(win, readKey(params))
      case 'waitForSelector':
        return this.enqueuePageWork(() => this.waitForSelector(win, readSelector(params), readTimeout(params.timeoutMs), signal))
      case 'wait':
        await this.sleep(readTimeout(params.timeoutMs), signal)
        return true
      case 'html':
        return this.readHtml(win)
      case 'htmlRegion':
        return this.htmlRegion(win, params)
      case 'evaluate':
        return this.evaluate(win, params)
      case 'status':
        return this.pageStatus(win)
      case 'url':
        return win.webContents.getURL()
      default:
        throw new Error(`Unsupported browser action: ${action}`)
    }
  }

  private async waitPreLogin(
    win: ScraperHelperWindow,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ url: string; title: string }> {
    const rawUrl = typeof params.url === 'string' ? params.url.trim() : ''
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      throw new Error('预登录地址无效')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('预登录地址必须是 HTTP 或 HTTPS')
    }
    const pluginName = typeof params.pluginName === 'string' ? params.pluginName.trim() : ''
    const preLogin = { pluginName, done: false, nextCheckAt: Date.now() + PRE_LOGIN_CHECK_INTERVAL_MS }
    this.preLogin = preLogin
    this.applyHelperBanner(win, 'preLogin')
    win.setTitle(pluginName ? `刮削前预登录 · ${pluginName}` : '刮削前预登录')
    this.presentWindow(win, true)
    // A site may keep navigating after login. Confirmation must not wait for
    // loadURL or page inspection to settle before the scraper can continue.
    void win.loadURL(parsed.toString()).catch(() => {
      /* navigation errors are tolerated; the user can refresh from the window menu */
    })
    try {
      while (true) {
        signal?.throwIfAborted()
        if (this.win !== win || win.isDestroyed()) {
          throw new Error('登录窗口已关闭，已取消刮削')
        }
        if (preLogin.done) break
        // A challenge can appear or disappear without a navigation. Never block login on a DOM read.
        if (Date.now() >= preLogin.nextCheckAt) void this.syncHelperBanner(win)
        await this.sleep(250, signal)
      }
      return { url: win.webContents.getURL(), title: win.webContents.getTitle() }
    } finally {
      this.preLogin = null
      if (!win.isDestroyed()) {
        this.removeHelperBanner(win)
        win.setTitle('元数据刮削 · 浏览器')
      }
    }
  }

  private async snapshot(
    win: ScraperHelperWindow,
    params: Record<string, unknown>
  ): Promise<{ url: string; title: string; text: string }> {
    const maxTextLength =
      typeof params.maxTextLength === 'number' && Number.isFinite(params.maxTextLength)
        ? Math.max(200, Math.min(20000, Math.round(params.maxTextLength)))
        : 5000
    return win.webContents.executeJavaScript(
      `(() => {
        const text = ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim();
        return {
          url: location.href,
          title: document.title || '',
          text: text.slice(0, ${maxTextLength})
        };
      })()`
    )
  }

  private async inspect(win: ScraperHelperWindow, params: Record<string, unknown>): Promise<unknown> {
    const maxLinks =
      typeof params.maxLinks === 'number' && Number.isFinite(params.maxLinks)
        ? Math.max(10, Math.min(160, Math.round(params.maxLinks)))
        : 80
    const maxTextLength =
      typeof params.maxTextLength === 'number' && Number.isFinite(params.maxTextLength)
        ? Math.max(200, Math.min(12000, Math.round(params.maxTextLength)))
        : 4000
    const maxRegionHtmlLength =
      typeof params.maxRegionHtmlLength === 'number' && Number.isFinite(params.maxRegionHtmlLength)
        ? Math.max(400, Math.min(8000, Math.round(params.maxRegionHtmlLength)))
        : 2800
    const prioritizeInspectLinksSource = prioritizeInspectLinks.toString()
    const selectInspectLocaleLinksSource = selectInspectLocaleLinks.toString()
    const selectInspectScriptSrcsSource = selectInspectScriptSrcs.toString()
    const inspectLinkRawHrefSource = inspectLinkRawHref.toString()
    const facts = await win.webContents.executeJavaScript(
      `(() => {
        const prioritizeLinks = (${prioritizeInspectLinksSource});
        const selectLocaleLinks = (${selectInspectLocaleLinksSource});
        const selectScriptSrcs = (${selectInspectScriptSrcsSource});
        const rawHrefOf = (${inspectLinkRawHrefSource});
        const cssPath = (el) => {
          if (!el || !el.tagName) return '';
          if (el.id) return '#' + CSS.escape(el.id);
          const parts = [];
          let cur = el;
          while (cur && cur.nodeType === 1 && parts.length < 4) {
            let part = cur.tagName.toLowerCase();
            if (cur.classList && cur.classList.length) {
              part += '.' + Array.from(cur.classList).slice(0, 2).map((c) => CSS.escape(c)).join('.');
            }
            const parent = cur.parentElement;
            if (parent) {
              const same = Array.from(parent.children).filter((child) => child.tagName === cur.tagName);
              if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
            }
            parts.unshift(part);
            cur = parent;
          }
          return parts.join(' > ');
        };
        const compactHtml = (html) => html.replace(/\\s+/g, ' ').trim().slice(0, ${maxRegionHtmlLength});
        const linkRegion = (el) => {
          if (el.closest('nav.breadcrumb, .breadcrumb')) return 'breadcrumb';
          if (el.closest('.attributes, .video-details, #video_info, .movie-info, .info-panel, .panel-block')) {
            return 'metadata';
          }
          return 'other';
        };
        const inspectLinkFlags = (el) => {
          const inContentRegion = Boolean(el.closest(
            'main, article, [role="main"], #content, .content, .main, .grid, #results, .results, .search-results, .search-result, .movie-list'
          ));
          const inNavigationRegion = Boolean(el.closest(
            'nav, header, footer, [role="navigation"], .navbar, .navigation, .nav, .menu, .dropdown-menu'
          ));
          const linkText = (el.innerText || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim();
          const inLocaleRegion = Boolean(el.closest(
            '.language-switcher, .locale-switcher, [class*="language-switch"], [class*="locale-switch"]'
          ));
          const isLocaleLink = Boolean(
            el.hasAttribute('hreflang') ||
            el.hasAttribute('data-language') ||
            el.hasAttribute('data-locale') ||
            inLocaleRegion ||
            /^(?:繁體中文|简体中文|簡體中文|English|日本語|한국의|한국어|Melayu|ไทย|Deutsch|Français|Tiếng Việt|Bahasa Indonesia|Filipino|Português)$/i.test(linkText)
          );
          return { inContentRegion, inNavigationRegion, isLocaleLink };
        };
        const text = ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim();
        const forms = Array.from(document.querySelectorAll('form')).slice(0, 12).map((form) => ({
          selector: cssPath(form),
          action: form.getAttribute('action') || '',
          method: form.getAttribute('method') || 'get',
          inputs: Array.from(form.querySelectorAll('input, textarea, select')).slice(0, 20).map((input) => ({
            selector: cssPath(input),
            name: input.getAttribute('name') || '',
            type: input.getAttribute('type') || input.tagName.toLowerCase(),
            placeholder: input.getAttribute('placeholder') || '',
            value: input.getAttribute('value') || ''
          })),
          buttons: Array.from(form.querySelectorAll('button, input[type="submit"]')).slice(0, 10).map((button) => ({
            selector: cssPath(button),
            text: (button.innerText || button.getAttribute('value') || '').replace(/\\s+/g, ' ').trim(),
            type: button.getAttribute('type') || ''
          }))
        }));
        const looseInputs = Array.from(document.querySelectorAll('input, textarea, select'))
          .filter((input) => !input.closest('form'))
          .slice(0, 20)
          .map((input) => ({
            selector: cssPath(input),
            name: input.getAttribute('name') || '',
            type: input.getAttribute('type') || input.tagName.toLowerCase(),
            placeholder: input.getAttribute('placeholder') || '',
            value: input.getAttribute('value') || ''
          }));
        const scriptSrcCandidates = [];
        for (const script of Array.from(document.querySelectorAll('script[src]'))) {
          const rawHref = script.getAttribute('src') || '';
          let href = '';
          try { href = new URL(rawHref, location.href).toString(); } catch { continue; }
          const item = { href };
          const raw = rawHrefOf(href, rawHref);
          if (raw) item.rawHref = raw;
          scriptSrcCandidates.push(item);
        }
        const scriptSrcs = selectScriptSrcs(scriptSrcCandidates, ${INSPECT_MAX_SCRIPT_SRCS});
        const inlineScripts = [];
        for (const script of Array.from(document.querySelectorAll('script'))) {
          if (script.getAttribute('src')) continue;
          const type = (script.getAttribute('type') || '').toLowerCase();
          if (type === 'application/ld+json') continue;
          const text = (script.textContent || '').replace(/\\s+/g, ' ').trim();
          if (!text) continue;
          inlineScripts.push({
            byteLength: text.length,
            text: text.slice(0, ${INSPECT_INLINE_SCRIPT_TEXT_LIMIT})
          });
          if (inlineScripts.length >= ${INSPECT_MAX_INLINE_SCRIPTS}) break;
        }
        const linkCandidates = Array.from(document.querySelectorAll('a[href]')).map((a) => ({
          element: a,
          href: new URL(a.getAttribute('href'), location.href).toString(),
          rawHref: a.getAttribute('href') || '',
          ...inspectLinkFlags(a)
        }));
        const toLinkItem = (link) => {
          const item = {
            text: (link.element.innerText || link.element.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
            href: link.href,
            region: linkRegion(link.element),
            parentSelector: cssPath(link.element.parentElement)
          };
          const rawHref = rawHrefOf(link.href, link.rawHref);
          return rawHref ? Object.assign(item, { rawHref }) : item;
        };
        const localeLinks = selectLocaleLinks(linkCandidates, ${INSPECT_MAX_LOCALE_LINKS}).map(toLinkItem);
        const links = prioritizeLinks(
          linkCandidates.filter((link) => !link.isLocaleLink),
          ${maxLinks}
        ).map(toLinkItem);
        const regionSpecs = [
          { label: '面包屑导航', selector: 'nav.breadcrumb, .breadcrumb' },
          { label: '元数据属性区', selector: '.attributes, .video-details, #video_info, .movie-info, .info-panel' },
          { label: '标题区', selector: 'h1, .title.is-4, .video-title' },
          { label: '页面主区块', selector: '.main, main, #content, article.page' }
        ];
        const domRegions = [];
        const seenRegionSelectors = new Set();
        for (const spec of regionSpecs) {
          const el = document.querySelector(spec.selector);
          if (!el) continue;
          const selector = cssPath(el);
          if (seenRegionSelectors.has(selector)) continue;
          seenRegionSelectors.add(selector);
          domRegions.push({
            label: spec.label,
            selector,
            html: compactHtml(el.outerHTML)
          });
        }
        const definitionLists = Array.from(document.querySelectorAll('dl'))
          .slice(0, 10)
          .map((dl) => {
            const items = [];
            let currentTerm = '';
            for (const child of Array.from(dl.children)) {
              if (child.tagName === 'DT') {
                currentTerm = (child.innerText || '').replace(/\\s+/g, ' ').trim();
              } else if (child.tagName === 'DD' && currentTerm) {
                items.push({
                  term: currentTerm,
                  value: (child.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 240),
                  valueHtml: compactHtml(child.innerHTML).slice(0, 600)
                });
                currentTerm = '';
              }
            }
            return { selector: cssPath(dl), items };
          })
          .filter((list) => list.items.length > 0);
        const metadataTags = Array.from(document.querySelectorAll(
          'meta[property^="og:"], meta[name^="twitter:"], meta[itemprop]'
        ))
          .slice(0, 30)
          .map((meta) => ({
            key: meta.getAttribute('property') || meta.getAttribute('name') || meta.getAttribute('itemprop') || '',
            content: (meta.getAttribute('content') || '').replace(/\\s+/g, ' ').trim().slice(0, 320)
          }))
          .filter((item) => item.key && item.content);
        const structuredData = [];
        const stringifyStructuredValue = (value) => {
          if (Array.isArray(value)) {
            return value.map(stringifyStructuredValue).filter(Boolean).join(', ');
          }
          if (value && typeof value === 'object') {
            if (typeof value.name === 'string') return value.name;
            if (typeof value.url === 'string') return value.url;
            if (value.ratingValue != null) {
              const count = value.ratingCount ?? value.reviewCount;
              return String(value.ratingValue) + (count != null ? ' (' + String(count) + ')' : '');
            }
            return '';
          }
          return value == null ? '' : String(value);
        };
        for (const [index, script] of Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 10).entries()) {
          try {
            const parsed = JSON.parse(script.textContent || 'null');
            const roots = Array.isArray(parsed) ? parsed : [parsed];
            const nodes = roots.flatMap((root) => root && Array.isArray(root['@graph']) ? root['@graph'] : [root]);
            for (const node of nodes) {
              if (!node || typeof node !== 'object') continue;
              for (const key of ['name', 'headline', 'description', 'image', 'datePublished', 'duration', 'aggregateRating', 'ratingValue', 'genre', 'actor', 'director', 'url', 'birthDate', 'height', 'alternateName', 'nationality']) {
                const value = stringifyStructuredValue(node[key]);
                if (!value) continue;
                structuredData.push({
                  selector: 'script[type="application/ld+json"]:nth-of-type(' + (index + 1) + ')',
                  key,
                  value: value.replace(/\\s+/g, ' ').trim().slice(0, 600)
                });
              }
            }
          } catch {
            // Ignore malformed JSON-LD and continue with visible evidence.
          }
        }
        const labeledRows = [];
        const seenLabeledRows = new Set();
        for (const row of Array.from(document.querySelectorAll('div, li, p, tr'))) {
          if (labeledRows.length >= 48) break;
          const labelElement = Array.from(row.children).find((child) => {
            if (!child.matches('span, strong, b, dt, th')) return false;
            const label = (child.innerText || '').replace(/\\s+/g, ' ').trim();
            return label.length > 0 && label.length <= 40 && /[:：]$/.test(label);
          });
          if (!labelElement) continue;
          const rawLabel = (labelElement.innerText || '').replace(/\\s+/g, ' ').trim();
          const label = rawLabel.replace(/[:：]$/, '');
          const fullText = (row.innerText || '').replace(/\\s+/g, ' ').trim();
          const value = fullText.slice(rawLabel.length).trim();
          if (!label || !value || value.length > 600) continue;
          const selector = cssPath(row);
          const dedupeKey = label + '\\0' + value;
          if (seenLabeledRows.has(dedupeKey)) continue;
          seenLabeledRows.add(dedupeKey);
          labeledRows.push({
            selector,
            label,
            value: value.slice(0, 320),
            links: Array.from(row.querySelectorAll('a[href]'))
              .slice(0, 12)
              .map((link) => new URL(link.getAttribute('href'), location.href).toString())
          });
        }
        return {
          url: location.href,
          title: document.title || '',
          text: text.slice(0, ${maxTextLength}),
          forms,
          looseInputs,
          scriptSrcs,
          inlineScripts,
          links,
          localeLinks,
          domRegions,
          definitionLists,
          metadataTags,
          structuredData: structuredData.slice(0, 48),
          labeledRows
        };
      })()`
    )
    if (facts && typeof facts === 'object' && !Array.isArray(facts)) {
      const recentRequests = this.actionNetwork.take()
      if (recentRequests) {
        (facts as Record<string, unknown>).recentRequests = recentRequests
      }
    }
    return facts
  }

  private async click(win: ScraperHelperWindow, selector: string): Promise<boolean> {
    return win.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) throw new Error('Selector not found: ${escapeJsMessage(selector)}');
        el.scrollIntoView({ block: 'center', inline: 'center' });
        el.click();
        return true;
      })()`
    )
  }

  private async type(
    win: ScraperHelperWindow,
    selector: string,
    text: string,
    clear: boolean
  ): Promise<boolean> {
    return win.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) throw new Error('Selector not found: ${escapeJsMessage(selector)}');
        el.scrollIntoView({ block: 'center', inline: 'center' });
        el.focus();
        if (${clear ? 'true' : 'false'}) el.value = '';
        el.value = (el.value || '') + ${JSON.stringify(text)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`
    )
  }

  private async press(win: ScraperHelperWindow, key: string): Promise<boolean> {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key })
    return true
  }

  private async waitForSelector(
    win: ScraperHelperWindow,
    selector: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<boolean> {
    const started = Date.now()
    const waitBudget = new ScrapeBrowserWaitBudget(started, timeoutMs, VERIFICATION_TIMEOUT_MS)
    while (true) {
      signal?.throwIfAborted()
      if (win.isDestroyed()) throw new Error('验证窗口已被关闭')
      const url = win.webContents.getURL()
      const navigation = this.navigationRevision
      const isChallenge = await this.isPageChallenge(win)
      const hostname = pageHostname(url)
      const relaxed = this.relaxedChallengeHosts.has(hostname)
      const found = win.isDestroyed() || isChallenge && !relaxed
        ? false
        : await win.webContents
            .executeJavaScript(`!!document.querySelector(${JSON.stringify(selector)})`)
            .catch(() => false)
      if (win.isDestroyed()) throw new Error('验证窗口已被关闭')
      const currentDocument = navigation === this.navigationRevision && url === win.webContents.getURL()
      const expectedContent = currentDocument && found
      const confirmed = currentDocument && this.consumeChallengeConfirmation(hostname)
      const waitStatus = waitBudget.update(Date.now(), { detected: currentDocument && isChallenge, relaxed, expectedContent, confirmed })
      if (waitStatus === 'waiting-for-verification' || waitStatus === 'verification-timeout') this.showChallengeBanner(win, hostname)
      else if (currentDocument) this.removeHelperBanner(win)
      if (waitStatus === 'verification-timeout') {
        throw new Error('验证超时：请在弹出的窗口中完成 Cloudflare 验证后点击「验证通过」')
      }
      if (expectedContent) return true
      if (waitStatus === 'page-timeout') break
      await this.sleep(250, signal)
    }
    throw new Error(`Timed out waiting for selector: ${selector}`)
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (!signal) return new Promise((resolve) => setTimeout(resolve, ms))
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = (): void => {
        clearTimeout(timeout)
        reject(signal.reason instanceof Error ? signal.reason : new Error('浏览器操作已取消'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * Download a binary asset through the scraper session (UA, proxy, cookies).
   * Prefers image bodies already loaded in the scraper window (CDP Network cache)
   * to avoid a second HTTP fetch. Falls back to session net.request.
   * During scraping, use session referer (current page origin). Manual imports use
   * `{ referer: 'omit' }` without creating a second page target.
   */
  async fetchBuffer(
    url: string,
    options?: ScrapeBrowserFetchBufferOptions,
    signal?: AbortSignal
  ): Promise<Buffer> {
    signal?.throwIfAborted()
    const cached = this.imageBodyCache.get(url)
    if (cached) {
      if (options?.maxBytes != null && cached.byteLength > options.maxBytes) {
        throw new Error(`资源超过 ${options.maxBytes} 字节上限`)
      }
      return cached
    }
    return (await this.fetchBufferResponse(url, options, signal)).body
  }

  async fetchBufferResponse(
    url: string,
    options?: ScrapeBrowserFetchBufferOptions,
    signal?: AbortSignal
  ): Promise<ScrapeBrowserResourceResponse> {
    signal?.throwIfAborted()
    const ses = this.getSession()
    const profile = getScrapeUaProfile()
    const pageUrl = this.win && !this.win.isDestroyed() ? this.win.webContents.getURL() : undefined
    const headerReferer = Object.entries(options?.headers ?? {}).find(([name]) => name.toLowerCase() === 'referer')?.[1]
    const referer = resolveFetchReferer(options?.referer ?? headerReferer, pageUrl, url)
    const maxBytes = options?.maxBytes
    if (maxBytes != null && (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)) {
      throw new Error('资源体积上限无效')
    }
    return new Promise<ScrapeBrowserResourceResponse>((resolve, reject) => {
      const request = net.request({
        url,
        session: ses,
        useSessionCookies: true,
        redirect: options?.redirect ?? 'follow'
      })
      request.on('login', (auth, callback) => {
        const [username, password] = proxyCredentials(this.proxySetting, auth)
        callback(username, password)
      })
      let settled = false
      let onAbort = (): void => {}
      const finish = <T>(fn: (value: T) => void, value: T): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        fn(value)
      }
      onAbort = (): void => {
        request.abort()
        finish(
          reject,
          signal?.reason instanceof Error ? signal.reason : new Error('浏览器操作已取消')
        )
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      request.setHeader('User-Agent', profile.userAgent)
      if (referer) request.setHeader('Referer', referer)
      for (const [name, value] of Object.entries(options?.headers ?? {})) {
        if (name.toLowerCase() === 'referer') continue
        request.setHeader(name, value)
      }
      const chunks: Buffer[] = []
      request.on('response', (response) => {
        if (response.statusCode >= 400) {
          finish(reject, new Error(`HTTP ${response.statusCode}`))
          response.on('data', () => {})
          return
        }
        const declaredLength = Number(response.headers['content-length']?.[0])
        if (maxBytes != null && Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          request.abort()
          finish(reject, new Error(`资源超过 ${maxBytes} 字节上限`))
          return
        }
        let totalBytes = 0
        response.on('data', (chunk) => {
          const body = Buffer.from(chunk)
          totalBytes += body.byteLength
          if (maxBytes != null && totalBytes > maxBytes) {
            request.abort()
            finish(reject, new Error(`资源超过 ${maxBytes} 字节上限`))
            return
          }
          chunks.push(body)
        })
        response.on('end', () =>
          finish(resolve, {
            statusCode: response.statusCode,
            body: Buffer.concat(chunks),
            etag: response.headers.etag?.[0],
            location: response.headers.location?.[0]
          })
        )
        response.on('error', (error) => finish(reject, error))
      })
      request.on('error', (error) => finish(reject, error))
      request.end()
    })
  }

  close(): void {
    // Keep the persistent Session so cookies and Cloudflare clearance survive window recycling.
    this.clearNetworkImageCache()
    const win = this.win
    this.stealthApplied = false
    if (win && !win.isDestroyed()) {
      this.detachDebugger(win.webContents)
      win.close()
    } else {
      this.teardownNetworkBodyCapture()
    }
  }
}

function readSelector(params: Record<string, unknown>): string {
  if (typeof params.selector !== 'string' || !params.selector.trim()) {
    throw new Error('Browser selector must be a non-empty string')
  }
  return params.selector.trim()
}

function readText(params: Record<string, unknown>): string {
  return params.text == null ? '' : String(params.text)
}

function readKey(params: Record<string, unknown>): string {
  if (typeof params.key !== 'string' || !params.key.trim()) {
    throw new Error('Browser key must be a non-empty string')
  }
  return params.key.trim()
}

function readTimeout(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(250, Math.min(120000, Math.round(value)))
    : 30000
}

function escapeJsMessage(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}
