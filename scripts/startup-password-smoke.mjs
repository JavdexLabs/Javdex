// Real Electron windows with isolated profiles. Run after npm run build.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { _electron as electron } from 'playwright-core'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-password-smoke-'))
const userData = path.join(root, 'desktop')
const freshProfile = path.join(root, 'cold-start')
const passwordFile = 'startup-password.json'
const original = '测试 启动密码 一'
const replacement = '测试 启动密码 二'

async function launch(profile) {
  fs.mkdirSync(profile, { recursive: true })
  const env = { ...process.env, JAVDEX_TEST_USER_DATA: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  return electron.launch({ args: ['.'], env })
}

async function waitForMain(window) {
  await window.waitForFunction(async () => Boolean(await window.api?.settings?.get()))
}

async function checkPasswordLayout(dialog, height) {
  const metrics = await dialog.evaluate(el => {
    const body = el.querySelector('[data-modal-part="body"]')
    return { height: el.getBoundingClientRect().height, overflow: body.scrollHeight - body.clientHeight }
  })
  assert.equal(metrics.height, height)
  assert.equal(metrics.overflow, 0, 'all password fields should be fully visible before validation')
}

async function enterPassword(window, value) {
  const input = window.getByLabel('启动密码', { exact: true })
  await input.fill(value)
  await window.getByRole('button', { name: '解锁', exact: true }).click()
}

const reservation = net.createServer()
await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve))
const { port } = reservation.address()
await new Promise(resolve => reservation.close(resolve))
const origin = `http://127.0.0.1:${port}`
const browse = origin + '/api/session'

let application
try {
  application = await launch(userData)
  const main = await application.firstWindow()
  await waitForMain(main)
  await main.evaluate(() => { window.location.hash = '/settings/appearance/privacy' })
  await main.getByRole('button', { name: '设置密码', exact: true }).click()
  const enable = main.getByRole('dialog', { name: '设置启动密码' })
  await checkPasswordLayout(enable, 304)
  await enable.locator('input[name=password]').fill(original)
  await enable.locator('input[name=confirmation]').fill(original)
  await enable.getByRole('button', { name: '保存', exact: true }).click()
  await main.getByRole('button', { name: '修改密码', exact: true }).click()
  const change = main.getByRole('dialog', { name: '修改启动密码' })
  await checkPasswordLayout(change, 352)
  await change.getByLabel('当前密码').fill(original)
  await change.locator('input[name=password]').fill(replacement)
  await change.locator('input[name=confirmation]').fill(replacement)
  await change.getByRole('button', { name: '保存', exact: true }).click()
  await change.waitFor({ state: 'hidden' })
  const saved = path.join(userData, passwordFile)
  assert.ok(!fs.readFileSync(saved, 'utf8').includes(replacement))

  await main.evaluate(port => window.api.webAccess.apply({
    enabled: true, port, username: 'viewer', password: 'synthetic web password'
  }), port)
  assert.equal((await fetch(browse)).status, 401)
  await main.evaluate(() => window.api.settings.update({ closeToTray: true }))
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  assert.equal(await (await application.browserWindow(main)).evaluate(win => win.isVisible()), false)
  await assert.rejects(main.evaluate(() => window.api.settings.get()), /非主窗口/)
  assert.equal((await fetch(browse)).status, 401)
  assert.equal((await fetch(origin + '/System/Info/Public')).status, 200)
  const login = await fetch(origin + '/api/login', {
    method: 'POST',
    headers: { Origin: origin, 'X-Javdex-Client': 'web', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'viewer', password: 'synthetic web password' })
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  assert.equal((await fetch(origin + '/api/collections', { headers: { Cookie: cookie } })).status, 200)

  const trayUnlock = application.waitForEvent('window')
  await application.evaluate(({ app }) => { app.emit('second-instance') })
  const unlock = await trayUnlock
  await unlock.getByRole('heading', { name: '解锁 Javdex' }).waitFor()
  assert.deepEqual(await unlock.evaluate(() => ({ api: typeof window.api, methods: Object.keys(window.startupUnlock).sort() })),
    { api: 'undefined', methods: ['quit', 'status', 'unlock'] })
  assert.equal(await (await application.browserWindow(main)).evaluate(win => win.isVisible()), false)
  await enterPassword(unlock, original)
  await unlock.getByText('密码有误。').waitFor()
  const trayUnlocked = unlock.waitForEvent('close')
  await enterPassword(unlock, replacement)
  await trayUnlocked
  assert.equal(await (await application.browserWindow(main)).evaluate(win => win.isVisible()), true)
  await waitForMain(main)

  fs.mkdirSync(freshProfile)
  fs.copyFileSync(saved, path.join(freshProfile, passwordFile))
  fs.copyFileSync(path.join(userData, 'web-access.json'), path.join(freshProfile, 'web-access.json'))
  await application.close()
  await assert.rejects(fetch(browse))
  application = await launch(freshProfile)
  const cold = await application.firstWindow()
  await cold.getByRole('heading', { name: '解锁 Javdex' }).waitFor()
  assert.deepEqual(application.windows(), [cold])
  assert.equal(fs.existsSync(path.join(freshProfile, 'desktop-work.db')), false)
  assert.equal(fs.existsSync(path.join(freshProfile, 'data', 'library.db')), false)
  await assert.rejects(fetch(browse))
  const ready = application.waitForEvent('window')
  const coldClosed = cold.waitForEvent('close')
  await enterPassword(cold, replacement)
  let freshMain = await ready
  await coldClosed
  await waitForMain(freshMain)
  assert.equal(fs.existsSync(path.join(freshProfile, 'desktop-work.db')), true)
  assert.equal(fs.existsSync(path.join(freshProfile, 'data', 'library.db')), true)
  await freshMain.waitForFunction(async () => (await window.api.webAccess.status()).running)
  assert.equal((await fetch(browse)).status, 401)

  if (process.platform === 'darwin') {
    const closed = freshMain.waitForEvent('close')
    await (await application.browserWindow(freshMain)).evaluate(win => win.close())
    await closed
    const [dock] = await Promise.all([
      application.waitForEvent('window'),
      application.evaluate(({ app }) => { app.emit('activate', {}, false) })
    ])
    await dock.getByRole('heading', { name: '解锁 Javdex' }).waitFor()
    const dockReady = application.waitForEvent('window')
    await enterPassword(dock, replacement)
    freshMain = await dockReady
    await waitForMain(freshMain)
  }

  await freshMain.evaluate(() => { window.location.hash = '/settings/appearance/privacy' })
  await freshMain.getByRole('button', { name: '关闭密码', exact: true }).click()
  const disable = freshMain.getByRole('dialog', { name: '关闭启动密码' })
  await checkPasswordLayout(disable, 248)
  await disable.getByLabel('当前密码').fill(original)
  await disable.getByRole('button', { name: '关闭启动密码', exact: true }).click()
  await disable.getByText('当前密码有误').waitFor()
  await disable.getByLabel('当前密码').fill(replacement)
  await disable.getByRole('button', { name: '关闭启动密码', exact: true }).click()
  await freshMain.getByRole('button', { name: '设置密码', exact: true }).waitFor()
  assert.equal(fs.existsSync(path.join(freshProfile, passwordFile)), false)

  console.log('Startup password setup, change, tray unlock, web continuity, cold startup and verified disable PASS')
} finally {
  await application?.close()
  fs.rmSync(root, { recursive: true, force: true })
}
