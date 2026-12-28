import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildHelperToolbarHtml, ScrapeBrowserHelperRuntime } from './scrapeBrowserHelperRuntime'

describe('scrape browser helper banner', () => {
  it('distinguishes login preparation from a paused scrape and escapes the site name', () => {
    const html = buildHelperToolbarHtml('preLogin', '<JavDB>')

    assert.match(html, /刮削前预登录 · 请确认 &lt;JavDB&gt; 登录状态/)
    assert.match(html, /class="toolbar-status toolbar-status--info"/)
    assert.doesNotMatch(html, /<JavDB>|刮削已暂停|人机验证/)
    assert.match(buildHelperToolbarHtml('preLogin'), /刮削前预登录 · 请确认登录状态/)

    const duringLogin = buildHelperToolbarHtml('preLoginChallenge', '<JavDB>')
    assert.match(duringLogin, /请先完成人机验证，再确认登录状态/)
    assert.match(duringLogin, /class="toolbar-status toolbar-status--warning"/)
    assert.doesNotMatch(duringLogin, /<JavDB>|刮削已暂停/)
    for (const toolbar of [html, duringLogin]) {
      assert.match(toolbar, /javdex-helper-action:\/\/refresh/)
      assert.match(toolbar, /javdex-helper-action:\/\/pre-login-done">登录完成/)
      assert.doesNotMatch(toolbar, /challenge-passed|保存页面/)
    }

    const challengeHtml = buildHelperToolbarHtml('challenge')
    assert.match(challengeHtml, /刮削已暂停 · 请完成 Cloudflare 人机验证/)
    assert.match(challengeHtml, /class="toolbar-status toolbar-status--warning"/)
    assert.match(challengeHtml, /javdex-helper-action:\/\/challenge-passed">验证通过/)
    assert.match(challengeHtml, /javdex-helper-action:\/\/save/)
    assert.doesNotMatch(challengeHtml, /pre-login-done|登录完成/)
  })

  it('uses the desktop palette only on the helper toolbar', () => {
    assert.match(buildHelperToolbarHtml('challenge', '', 'glass-day'), /<html lang="zh-CN" data-glass="light">/)
    assert.match(buildHelperToolbarHtml('preLogin', '', 'glass-night'), /<html lang="zh-CN" data-glass="dark">/)
    assert.match(buildHelperToolbarHtml('preLogin', '', 'warm'), /<html lang="zh-CN">/)
  })

  it('keeps only a draggable title when no action is required', () => {
    const html = buildHelperToolbarHtml('none', '', 'glass-night')
    assert.match(html, /元数据刮削 · 浏览器/)
    assert.match(html, /app-region: drag/)
    assert.match(html, /env\(titlebar-area-width/)
    assert.doesNotMatch(html, /<nav|javdex-helper-action:/)
  })

  it('changes only the login prompt and ignores stale challenge observations', async () => {
    const win = {
      isDestroyed: () => false,
      webContents: { getURL: () => 'https://example.test/' }
    }
    const renders: string[] = []
    const runtime = new ScrapeBrowserHelperRuntime() as unknown as {
      win: typeof win
      preLogin: { pluginName: string; done: boolean; nextCheckAt: number }
      helperBannerKind: string
      relaxedChallengeHosts: Set<string>
      navigationRevision: number
      isPageChallenge: () => Promise<boolean>
      syncHelperBanner: (window: typeof win) => Promise<void>
      renderHelperToolbar: (kind: string, pluginName?: string) => void
      handleHelperToolbarAction: (url: string, window: typeof win) => void
    }
    runtime.win = win
    runtime.preLogin = { pluginName: 'Test', done: false, nextCheckAt: 0 }
    runtime.helperBannerKind = 'preLogin'
    runtime.renderHelperToolbar = (kind, pluginName) => renders.push([kind, pluginName].join(':'))
    runtime.relaxedChallengeHosts.add('example.test')
    const sync = () => runtime.syncHelperBanner(win)
    runtime.isPageChallenge = async () => true
    await sync()
    await sync()
    assert.deepEqual(renders, ['preLoginChallenge:Test'])
    runtime.handleHelperToolbarAction('javdex-helper-action://challenge-passed', win)
    assert.equal(runtime.preLogin.done, false)

    let resolveOld!: (challenge: boolean) => void
    runtime.isPageChallenge = () => new Promise(resolve => { resolveOld = resolve })
    const older = sync()
    const pending = runtime.isPageChallenge
    runtime.isPageChallenge = async () => false
    await sync()
    resolveOld(true)
    await older
    assert.deepEqual(renders, ['preLoginChallenge:Test', 'preLogin:Test'])
    assert.equal(runtime.preLogin.done, false)

    runtime.isPageChallenge = pending
    const beforeNavigation = sync()
    runtime.navigationRevision++
    resolveOld(true)
    await beforeNavigation
    assert.equal(runtime.helperBannerKind, 'preLogin')
    const beforeLogin = sync()
    runtime.handleHelperToolbarAction('javdex-helper-action://pre-login-done', win)
    resolveOld(true)
    await beforeLogin
    assert.equal(runtime.helperBannerKind, 'none')
    assert.equal(runtime.preLogin.done, true)
  })

  it('continues after login confirmation while navigation and page inspection are pending', async () => {
    let markNavigationStarted!: () => void
    const navigationStarted = new Promise<void>((resolve) => { markNavigationStarted = resolve })
    const unfinishedNavigation = new Promise<void>(() => {})
    const win = {
      isDestroyed: () => false,
      isVisible: () => true,
      setTitle: () => {},
      focus: () => {},
      loadURL: () => {
        markNavigationStarted()
        return unfinishedNavigation
      },
      webContents: {
        executeJavaScript: () => unfinishedNavigation,
        getURL: () => 'https://javdb.com/',
        getTitle: () => 'JavDB'
      }
    }
    const runtime = new ScrapeBrowserHelperRuntime() as unknown as {
      win: typeof win
      waitPreLogin: (window: typeof win, params: Record<string, unknown>) => Promise<{ url: string; title: string }>
      syncHelperBanner: (window: typeof win) => Promise<void>
      completePreLogin: (window: typeof win) => void
    }
    runtime.win = win

    const result = runtime.waitPreLogin(win, { url: 'https://javdb.com/', pluginName: 'JavDB' })
    await navigationStarted
    void runtime.syncHelperBanner(win)
    runtime.completePreLogin(win)

    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      assert.deepEqual(await Promise.race([
        result,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Login confirmation remained blocked by navigation')), 1000)
        })
      ]), { url: 'https://javdb.com/', title: 'JavDB' })
    } finally {
      if (timer) clearTimeout(timer)
    }
  })
})
