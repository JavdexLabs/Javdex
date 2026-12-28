import { app, protocol, WebContentsView } from 'electron'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ScrapeBrowserHelperRuntime } from '../apps/desktop/src/main/scrapers/scrapeBrowserHelperRuntime'

const output = resolve('out/scraper-banner-check')
mkdirSync(resolve(output, 'profile'), { recursive: true })
app.setPath('userData', resolve(output, 'profile'))
// Keep the transparent test window rendering and receiving synthetic page clicks.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

app.whenReady().then(async () => {
  protocol.handle('https', request => {
    const title = request.url.endsWith('/challenge') ? 'Just a moment...' : 'Sign in'
    return new Response(`<title>${title}</title><body style="margin:0"><button style="width:100px;height:32px" onclick="document.title='clicked'">Login</button></body>`,
      { headers: { 'content-type': 'text/html' } })
  })
  const runtime = new ScrapeBrowserHelperRuntime()
  const helper = runtime as unknown as {
    ensureWindow(): Electron.BaseWindow & { webContents: Electron.WebContents }
    helperToolbarView: WebContentsView
    waitPreLogin(win: Electron.BaseWindow, params: { url: string; pluginName: string }): Promise<unknown>
  }
  const win = helper.ensureWindow()
  win.setOpacity(0)
  win.setFocusable(false)
  win.setIgnoreMouseEvents(true)
  win.setSkipTaskbar(true)
  win.showInactive()
  const toolbar = helper.helperToolbarView.webContents
  const page = win.contentView.children.find(v => v instanceof WebContentsView && v.webContents === win.webContents)!
  const check = async (name: string, message: string, actions: string[]) => {
    const deadline = Date.now() + 5000
    let current = ''
    do {
      await delay(50)
      current = await toolbar.executeJavaScript('document.querySelector(".toolbar-message")?.textContent').catch(() => '')
    } while (current !== message && Date.now() < deadline)
    assert.equal(current, message)
    assert.deepEqual(await toolbar.executeJavaScript('Array.from(document.links, a => a.textContent)'), actions)
    assert.equal(await toolbar.executeJavaScript(`(() => {
      const text = document.querySelector('.toolbar-message')
      return text.scrollWidth <= text.clientWidth && document.body.scrollWidth <= innerWidth
    })()`), true, 'the message and actions must fit the window')
    assert.equal(page.getBounds().y, 46)
    assert.equal(page.getBounds().height, win.contentView.getBounds().height - 46)
    await delay(250)
    const image = await toolbar.capturePage().catch(async () => {
      // On first paint Chromium can still be waiting for the display surface.
      await delay(500)
      return toolbar.capturePage()
    })
    writeFileSync(resolve(output, name + '.png'), image.toPNG())
  }
  try {
    const login = '刮削前预登录 · 请确认 Test 登录状态'
    const loginActions = ['刷新页面', '登录完成']
    const verifyFirst = '请先完成人机验证，再确认登录状态'
    const idle = '元数据刮削 · 浏览器'
    await check('idle', idle, [])
    const result = helper.waitPreLogin(win, { url: 'https://example.test/challenge', pluginName: 'Test' })
    await check('challenge-at-login', verifyFirst, loginActions)
    await win.webContents.executeJavaScript("document.title = 'Sign in'")
    for (const [width, palette] of [[1080, 'light'], [800, 'glass-night'], [1200, 'glass-day']] as const) {
      win.setSize(width, 820)
      runtime.setToolbarPalette(palette)
      await delay(150)
      await check('login-' + palette, login, loginActions)
      win.webContents.sendInputEvent({ type: 'mouseDown', x: 25, y: 15, button: 'left', clickCount: 1 })
      win.webContents.sendInputEvent({ type: 'mouseUp', x: 25, y: 15, button: 'left', clickCount: 1 })
      await delay(100)
      assert.equal(win.webContents.getTitle(), 'clicked', 'page input must receive clicks')
      await win.webContents.executeJavaScript("document.title = 'Sign in'")
    }
    await win.webContents.executeJavaScript("document.title = 'Just a moment...'")
    await check('same-page-challenge', verifyFirst, loginActions)
    await win.webContents.loadURL('https://example.test/login')
    await check('login-after-navigation', login, loginActions)
    await toolbar.executeJavaScript('document.querySelector(".toolbar-action--primary").click()')
    await check('completed', idle, [])
    await result
    win.setSize(800, 640)
    runtime.setToolbarPalette('graphite')
    await win.webContents.loadURL('https://example.test/challenge')
    await check('scrape-challenge', '刮削已暂停 · 请完成 Cloudflare 人机验证', ['刷新页面', '保存页面', '验证通过'])
    await toolbar.executeJavaScript('document.querySelector(".toolbar-action--primary").click()')
    await check('verified', idle, [])
    console.log('PASS: toolbar bounds, page input, pre-login transitions and verification actions')
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    win.destroy()
    app.exit(Number(process.exitCode ?? 0))
  }
})
