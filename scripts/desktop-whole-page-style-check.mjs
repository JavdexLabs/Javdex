import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { checkPersonalLibrary, checkRemoteLibraryCreation, checkSingleVersionEditor, checkStudioLibraryCreation } from './css-module-migration/personal-library-check.mjs'
import { checkLibraryToolbar } from './css-module-migration/library-toolbar-check.mjs'
import { checkSettingsPage } from './css-module-migration/settings-page-check.mjs'
import { installStableScreenshots } from './lib/stable-screenshot.mjs'

const repo = process.cwd()
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-whole-pages-'))
const stackContexts = [
  { name: 'home', videoPrefix: '/home/video', back: '/', depth: 1 },
  { name: 'search', videoPrefix: '/search/video', back: '/search', depth: 1, query: '?q=FIX&lib=3', backQuery: { q: 'FIX' } },
  { name: 'pending', videoPrefix: '/pending/video', back: '/pending', depth: 1 },
  { name: 'actress', videoPrefix: '/actresses/1', back: '/actresses/1', depth: 2 },
  { name: 'playlist', videoPrefix: '/playlists/1', back: '/playlists/1', depth: 2 },
  ...[['director', 'd'], ['series', 's'], ['maker', 'o'], ['publisher', 'o']].map(([name, segment]) =>
    ({ name, videoPrefix: `/facet/${name}/${segment}/1`, back: `/facet/${name}/${segment}/1`, depth: 2 }))
]
const surfaces = [
  { name: 'home', scenario: 'home-startup', route: '/', toolbar: '首页工具栏', method: 'home.load', ready: '近期添加', states: ['ready'] },
  { name: 'search', route: '/search?q=FIX', toolbar: '搜索工具栏', ready: 'FIX-001', states: ['ready'] },
  { name: 'personalLibrary', scenario: 'personal', route: '/libraries/3', ready: '海岸公路 · 秋日旅行记录', states: ['ready'] },
  { name: 'studioLibraryCreate', route: '/libraries/3', ready: 'FIX-001', states: ['ready'] },
  { name: 'remoteLibraryCreate', scenario: 'catalog-remote', route: '/libraries/3', ready: 'FIX-001', states: ['ready'] },
  { name: 'library', route: '/libraries/3', toolbar: '媒体库工具栏', search: '搜索', method: 'videos.list', ready: 'FIX-001', empty: '媒体库为空', error: '读取影片失败' },
  { name: 'actresses', route: '/actresses', toolbar: '演员工具栏', search: '搜索演员', method: 'actresses.listPage', ready: '样式验收演员 1：长名称', empty: '暂无演员数据', error: '演员列表加载失败' },
  { name: 'playlists', route: '/playlists', toolbar: '清单工具栏', search: '搜索清单', method: 'playlists.listPage', ready: '样式验收清单 1：较长中文名称', empty: '暂无自定义清单', error: '播放清单加载失败' },
  ...[['director', '导演', 'directors'], ['series', '系列', 'series'], ['maker', '制作商', 'organizations'], ['publisher', '发行商', 'organizations']].map(([name, label, group]) =>
    ({ name, route: `/facet/${name}`, toolbar: `${label}工具栏`, search: `搜索${label}`, method: `${group}.page`, ready: '样式验收分类 1：较长中文名称', empty: `暂无${label}资料`, error: `${label}加载失败` })),
  { name: 'pending', route: '/pending', ready: '没有待确认项', error: '待确认扫描读取失败', states: ['ready', 'loading', 'error'] },
  ...[
    ['scan', 'scan:11', 'scan.getPendingGroup', 'FIX-001 · 确认资源归属', '正在读取扫描详情…', '扫描详情读取失败'],
    ['scrape', 'scrape:21', 'scrape.getPending', '选择刮削结果', '正在读取候选…', '候选读取失败'],
    ['actress', 'actress:合成共享名称', 'actressScrape.getConflict', '合成共享名称 · 确认名称归属', '正在读取演员冲突详情…', '演员冲突详情读取失败']
  ].map(([name, item, method, ready, loading, error]) => ({ name: `pending-${name}`, scenario: `pending-${name}`,
    route: `/pending?type=${name}&item=${encodeURIComponent(item)}`,
    method, ready, loading, error, empty: '此待确认项已不存在', pending: name })),
  { name: 'pluginDev', scenario: 'plugin-dev', route: '/settings/plugin-dev', method: 'pluginDev.snapshot',
    ready: '合成恢复消息', empty: '未配置模型', loading: '插件开发用途尚未配置可用模型。', error: '开发工作区模型配置读取失败' },
  { name: 'settings', route: '/settings/overview/status', ready: '影片刮削概览', states: ['ready'] },
  { name: 'settings-offline', scenario: 'catalog-disconnected', route: '/settings/overview/status', ready: '查看资料库连接', states: ['ready'] },
  { name: 'appearance', route: '/settings/appearance/theme', ready: '封面比例', states: ['ready'] },
  { name: 'avatar', route: '/settings/appearance/avatar', ready: '智能头像构图', states: ['ready'] },
  { name: 'privacy', route: '/settings/appearance/privacy', ready: '保护范围', method: 'settings.startupPassword', states: ['ready'] },
  { name: 'player', route: '/settings/storage/player', ready: '保存续播进度', method: 'thisComputer.get', states: ['ready'] },
  { name: 'models-local', route: '/settings/models/local', ready: '存储与维护', method: 'settings.getLocalModels', states: ['ready'] },
  { name: 'plugins', route: '/settings/plugins/video', ready: '暂无影片插件', states: ['ready'] },
  { name: 'plugins-installed', scenario: 'plugins-installed', route: '/settings/plugins/video', ready: '合成开发插件', states: ['ready'] },
  { name: 'librarySettings', route: '/settings/library/sources?library=3', ready: '尚未添加来源目录', states: ['ready'] },
  { name: 'librarySettings-recognition', route: '/settings/library/recognition?library=3', ready: '版本识别', states: ['ready'] },
  ...[['general', '身份与侧栏显示'], ['scraping', '默认影片刮削器'], ['display', '媒体库列表默认值'], ['danger', '归档媒体库']].map(([tab, ready]) =>
    ({ name: `librarySettings-${tab}`, route: `/settings/library/${tab}?library=3`, ready, states: ['ready'] })),
  { name: 'actressPlugins', route: '/settings/plugins/actress', ready: '暂无演员插件', states: ['ready'] },
  ...[['usage', '应用默认模型'], ['providers', '配置连接，管理可用模型'], ['advanced', '配置连接，管理可用模型']].map(([tab, ready]) =>
    ({ name: `models-${tab}`, route: `/settings/models/${tab}`, ready, method: 'settings.getModelManagement', states: ['ready'] })),
  { name: 'legacyConnection', route: '/settings/network/mode', ready: '资料库配置', method: 'thisComputer.get', states: ['ready'] },
  { name: 'catalogConnection', route: '/settings/storage/mode', ready: '资料库位置', method: 'thisComputer.get', states: ['ready'] },
  { name: 'storageAssets', route: '/settings/storage/assets', ready: '资源存储', states: ['ready'] },
  { name: 'backup', route: '/settings/storage/backup', ready: '操作记录 · 0', method: 'backup.control', states: ['ready'] },
  { name: 'nfoExport', route: '/settings/storage/export', ready: '一次性导出，不自动同步。', method: 'nfoExport.getOptions', states: ['ready'] },
  { name: 'webAccess', route: '/settings/network/web', ready: '服务配置', method: 'webAccess.status', states: ['ready'] },
  { name: 'proxy', route: '/settings/network/proxy', ready: '默认连接', states: ['ready'] },
  { name: 'about', route: '/settings/about/info', ready: '项目信息', states: ['ready'] },
  { name: 'videoDetail', route: '/libraries/3/video/1', detail: true, back: '/libraries/3', method: 'videos.get', ready: '样式验收影片详情：较长中文标题', empty: '未找到该影片', error: '读取影片失败' },
  { name: 'actressDetail', route: '/actresses/1', detail: true, back: '/actresses', method: 'actresses.profile', ready: '样式验收演员详情：较长中文名称', empty: '未找到该演员', error: '演员资料读取失败' },
  { name: 'playlistDetail', route: '/playlists/1', detail: true, back: '/playlists', method: 'playlists.metadata', ready: '样式验收清单详情：较长中文名称', empty: '未找到该清单', error: '清单读取失败' },
  ...[['director', 'd', '导演', 'directors'], ['series', 's', '系列', 'series'], ['maker', 'o', '机构', 'organizations'], ['publisher', 'o', '机构', 'organizations']].map(([name, segment, label, group]) =>
    ({ name: `${name}Detail`, route: `/facet/${name}/${segment}/1`, detail: true, back: `/facet/${name}`, method: `${group}.get`, ready: '样式验收分类详情：较长中文名称', empty: `${label}不存在`, error: `${label}资料加载失败` })),
  ...stackContexts.map(context => ({ name: `stackVideo-${context.name}`, scenario: 'stack-video', detail: true,
    route: `${context.videoPrefix}/2${context.query ?? ''}`, back: context.back, backQuery: context.backQuery,
    backAbsentQuery: context.query ? ['lib'] : [],
    depth: context.depth, method: 'videos.get', ready: '样式验收影片详情：较长中文标题', empty: '未找到该影片', error: '读取影片失败' })),
  ...[...stackContexts, { name: 'library', videoPrefix: '/libraries/3/video', depth: 1 }].map(context => ({
    name: `stackActress-${context.name}`, scenario: 'stack-actress', detail: true,
    route: `${context.videoPrefix}/1/actress/2${context.name === 'actress' ? '?relatedVideoOffset=60' : context.query ?? ''}`, back: `${context.videoPrefix}/1`,
    backQuery: context.name === 'actress' ? { relatedVideoOffset: '60' } : context.query ? { q: 'FIX', lib: '3' } : undefined,
    backAbsentQuery: ['actressVideoOffset'], depth: context.depth + 1,
    method: 'actresses.profile', ready: '样式验收演员详情：较长中文名称', empty: '未找到该演员', error: '演员资料读取失败' })),
  { name: 'stackActress-pendingDirect', scenario: 'stack-actress', route: '/pending/actress/2', detail: true,
    back: '/pending', depth: 1, method: 'actresses.profile', ready: '样式验收演员详情：较长中文名称', empty: '未找到该演员', error: '演员资料读取失败' }
]
// Explicit partial acceptance can leave an independently tracked business failure
// red in the default run. Always disclose omissions; never silently skip a route.
const skippedSurfaces = new Set((process.env.JAVDEX_WHOLE_PAGE_SKIP ?? '').split(',').map(name => name.trim()).filter(Boolean))
const requestedSurfaces = new Set((process.env.JAVDEX_WHOLE_PAGE ?? '').split(',').map(name => name.trim()).filter(Boolean))
const themes = (process.env.JAVDEX_WHOLE_PAGE_THEMES ?? 'graphite,light').split(',')

async function checkHomeLoading(page, id, screenshot) {
  const shortcuts = page.getByRole('region', { name: '内置清单' })
  await shortcuts.locator('[data-playlist-skeleton]').nth(2).waitFor()
  await page.evaluate(() => document.fonts.ready)
  const layout = () => page.locator(
    '#home-discovery > *, #home-recent > *, [data-playlist-skeleton], [data-playlist-card]'
  ).evaluateAll(nodes => nodes.map(node => {
    const { x, y, width, height } = node.getBoundingClientRect()
    return [x, y, width, height]
  }))
  const initial = await layout()
  assert.equal(await page.locator('[data-video-card]').count(), 0)
  assert.ok(await page.locator('[data-poster-skeleton]').count() >= 2)
  await page.screenshot({ path: screenshot, caret: 'hide' })
  await page.evaluate(() => window.fixtureHome.history())
  await shortcuts.locator('[data-playlist-card]:nth-child(3)').waitFor()
  assert.deepEqual(await layout(), initial, `${id}: history occupies the third slot`)
  await page.evaluate(() => window.fixtureHome.shortcuts())
  await shortcuts.locator('[data-playlist-card]').nth(2).waitFor()
  await page.evaluate(() => window.fixtureHome.posters())
  await page.locator('#home-recent [data-video-card]').first().waitFor()
  assert.deepEqual(await layout(), initial, `${id}: home cards replace skeletons in place`)
  assert.equal(await page.locator('[data-poster-skeleton], [data-playlist-skeleton]').count(), 0)
}

async function checkGlassButtonGroup(panel, selector, id) {
  const geometry = await panel.evaluate((el, selector) => {
    const frame = el.getBoundingClientRect()
    const radius = node => parseFloat(getComputedStyle(node).borderTopLeftRadius)
    const buttons = [...el.querySelectorAll(selector)].filter(button => button.getClientRects().length)
    const inset = buttons[0].getBoundingClientRect().left - frame.left
    return {
      inset, expected: radius(el) - inset,
      buttons: buttons.map(button => ({ radius: radius(button), top: button.getBoundingClientRect().top - frame.top }))
    }
  }, selector)
  assert.ok(geometry.inset > 0, `${id}: the glass frame needs a visible inset`)
  for (const button of geometry.buttons) {
    assert.equal(button.top, geometry.inset, `${id}: keep the frame inset even`)
    assert.equal(button.radius, geometry.expected, `${id}: use concentric button corners`)
  }
}

async function checkGlassChrome(page, titleBar, scope, surface, id) {
  const expected = await page.evaluate(() => {
    const swatch = document.createElement('div')
    swatch.style.background = 'var(--surface-chrome)'
    swatch.style.boxShadow = 'var(--shadow-chrome)'
    document.body.append(swatch)
    const { backgroundColor, backgroundImage, boxShadow } = getComputedStyle(swatch)
    swatch.remove()
    return { backgroundColor, backgroundImage, boxShadow, extraBorder: false, backdropFilter: 'none', opacity: '1' }
  })
  assert.notEqual(expected.boxShadow, 'none', `${id}: glass chrome needs a visible edge`)
  const panels = [
    page.locator('#desktop-sidebar'),
    titleBar.getByRole('group', { name: '浏览历史', exact: true }),
    titleBar.getByRole('group', { name: '窗口快捷操作', exact: true })
  ]
  if (surface.detail) {
    const actions = scope.getByRole('toolbar', { name: /操作$/ })
    panels.push(actions)
    await checkGlassButtonGroup(actions, 'button', id)
  }
  if (surface.toolbar) panels.push(page.getByRole('group', { name: surface.toolbar, exact: true }))
  if (surface.name === 'pluginDev') panels.push(page.locator('[data-workbench-part="toolbar"]'))
  if (surface.name === 'plugins-installed') panels.push(page.getByRole('search'))
  if (surface.name === 'appearance') {
    const nav = page.getByRole('navigation', { name: '设置分类' })
    panels.push(nav)
    await checkGlassButtonGroup(nav, 'a', id)
  }
  for (const panel of panels) {
    const actual = await panel.evaluate(async el => {
      // The rail fades in on mount, including a short transition with reduced motion.
      await Promise.all(el.getAnimations().map(animation => animation.finished))
      const style = getComputedStyle(el)
      const { backgroundColor, backgroundImage, boxShadow, backdropFilter, opacity } = style
      const extraBorder = ['Top', 'Right', 'Bottom', 'Left'].some(side =>
        parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Color`] !== 'rgba(0, 0, 0, 0)')
      return { backgroundColor, backgroundImage, boxShadow, extraBorder, backdropFilter, opacity }
    })
    assert.deepEqual(actual, expected, `${id}: ${panel} must match the docked player surface`)
  }
}

for (const name of [...skippedSurfaces, ...requestedSurfaces]) {
  assert.ok(surfaces.some(surface => surface.name === name), `Unknown whole-page surface: ${name}`)
}
let server, browser
const results = []
try {
  server = await createServer({ configFile: false, root: path.join(repo, 'scripts/css-module-migration'),
    cacheDir: path.join(output, '.vite'), plugins: [react()],
    // This dependency is imported by the actual appearance worker only after route entry.
    // Discover it up front so Vite does not replace its dependency graph during acceptance.
    optimizeDeps: { include: ['@mediapipe/tasks-vision'] },
    resolve: { alias: { '@shared': path.join(repo, 'packages/contracts/src'),
      react: path.join(repo, 'node_modules/react'), 'react-dom': path.join(repo, 'node_modules/react-dom') } },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [repo] } } })
  await server.listen()
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const base = `http://127.0.0.1:${server.httpServer.address().port}/whole-pages.html`
  for (const width of [1440, 1000]) for (const theme of themes) for (const surface of surfaces) {
    if (requestedSurfaces.size && !requestedSurfaces.has(surface.name)) continue
    if (skippedSurfaces.has(surface.name)) continue
    for (const state of surface.states ?? ['ready', 'empty', 'loading', 'error']) {
      const height = width === 1440 ? 900 : 640
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
      page.setDefaultTimeout(10_000)
      installStableScreenshots(page)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      const id = `${surface.name}-${width}-${theme}-${state}`
      try {
        await page.goto(`${base}?theme=${theme}&state=${state}&scenario=${surface.scenario ?? ''}#${surface.route}`)
        // The first route also waits for Vite to transform the desktop module graph.
        await page.locator('aside nav').waitFor(results.length ? {} : { timeout: 45_000 })
        await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme)
        if (surface.method) await page.waitForFunction(method => window.fixtureCalls.some(call => call.name === method), surface.method)
        if (surface.search) {
          await page.getByRole('searchbox', { name: surface.search, exact: true }).waitFor()
          await page.waitForFunction(method => window.fixtureCalls.some(call => call.name === method), surface.method)
        }
        const scope = surface.detail ? page.locator('[data-detail-pane]').last() : page
        const titleBar = page.getByRole('group', { name: '窗口工具栏', exact: true })
        const videoDetail = surface.method === 'videos.get'
        const membership = titleBar.getByRole('group', { name: /^当前媒体库：/ })
        if (surface.depth) await page.waitForFunction(depth => document.querySelectorAll('[data-detail-pane]').length === depth, surface.depth)
        if (state === 'ready') await scope.getByText(surface.ready, { exact: false }).first().waitFor()
        else if (state === 'error') await scope.getByText(surface.error, { exact: false }).first().waitFor()
        else if (state === 'empty') await scope.getByText(surface.empty, { exact: false }).first().waitFor()
        else if (surface.loading) await scope.getByText(surface.loading, { exact: false }).first().waitFor()
        else await scope.getByRole('status').first().waitFor()
        if (surface.search && state === 'error') {
          await scope.locator('[data-width][aria-live="polite"]').filter({ hasText: /^数量未知$/ }).waitFor()
        }
        if (videoDetail && state === 'ready') {
          const stars = scope.getByRole('group', { name: '当前评分 3 星，共 5 星' }).getByRole('button')
          await stars.first().waitFor()
          const readings = await stars.evaluateAll(buttons => buttons.map(button => {
            const { width, height } = button.getBoundingClientRect()
            return { width, height, glyph: getComputedStyle(button.firstElementChild, '::before').content }
          }))
          assert.deepEqual(readings.map(star => star.glyph), ['"★"', '"★"', '"★"', '"☆"', '"☆"'], id)
          assert.ok(readings.every(star => star.width >= 24 && star.height >= 24), `${id}: rating targets`)
          if (surface.name === 'videoDetail') {
            const ratings = scope.getByRole('group', { name: '评分', exact: true })
            const link = ratings.getByRole('link')
            assert.equal(await link.getAttribute('title'), '在浏览器中打开 JavDB')
            await link.hover()
            await link.press('Enter')
            assert.equal(await page.evaluate(() => window.openedRatingUrl), 'https://ratings.test/1')
            await link.blur()
            await page.mouse.move(0, 0)
            const [personal, external, firstStar, lastStar, score] = await Promise.all([
              ratings.getByText('自定义评分', { exact: true }), ratings.getByText('外部评分', { exact: true }),
              stars.first(), stars.last(), ratings.getByText('4.6', { exact: true })
            ].map(item => item.boundingBox()))
            assert.ok(personal && external && firstStar && lastStar && score, `${id}: visible ratings`)
            assert.ok(Math.abs(personal.y - external.y) < 1 && external.x >= lastStar.x + lastStar.width,
              `${id}: external rating occupies its own column`)
            if (width === 1000) {
              assert.ok(firstStar.y >= personal.y + personal.height && score.y >= external.y + external.height,
                `${id}: compact rating labels sit above their values`)
            } else {
              assert.ok(firstStar.x >= personal.x + personal.width && score.x >= external.x + external.width,
                `${id}: wide rating labels sit next to their values`)
            }
          }
        }
        if (state === 'error' && ['actresses.profile', 'playlists.metadata'].includes(surface.method)) {
          assert.equal(await scope.getByText(surface.empty, { exact: true }).count(), 0, id)
          assert.ok(await scope.getByRole('button', { name: '重试', exact: true }).isEnabled(), id)
        }
        const info = titleBar.locator('[data-detail-title]')
        const back = titleBar.getByRole('button', { name: '后退', exact: true })
        if (surface.detail) {
          assert.equal(await page.locator('[data-detail-pane]').getByRole('button', { name: '返回', exact: true }).count(), 0)
          assert.ok(await back.isEnabled())
          assert.equal(await info.count(), !videoDetail && state === 'ready' ? 1 : 0, 'only the visible detail contributes its context')
        }
        if (videoDetail) {
          assert.equal(await membership.count(), state === 'ready' ? 1 : 0)
          if (state === 'ready') {
            assert.ok(await membership.isVisible())
            assert.equal(await membership.getByRole('button').count(), 0, 'a single library is informational')
          }
        } else if (surface.detail) {
          assert.equal(await membership.count(), 0, 'a nested page must not show the covered video library')
        }
        if (surface.detail && state === 'ready' && !videoDetail) {
          await scope.getByText('FIX-001', { exact: true }).first().waitFor()
          await info.getByText(surface.ready, { exact: true }).waitFor()
          await info.getByText(surface.scenario === 'stack-actress' ? '共 24 部' : '共 48 部', { exact: true }).waitFor()
          assert.ok(await info.evaluate(el => el.scrollWidth <= el.clientWidth), id + ': title controls must fit')
          if (surface.name === 'playlistDetail') {
            const cards = scope.locator('[data-video-card]')
            const personal = cards.filter({ hasText: '海边散步' })
            await personal.getByText('个人拍摄', { exact: true }).waitFor()
            assert.equal(await personal.getByText('海边散步', { exact: true }).count(), 1)
            assert.equal(await personal.getByText('未刮削').count(), 0)
            await cards.filter({ hasText: 'FIX-001' }).getByText('未刮削').waitFor()
            const filter = info.getByRole('button', { name: '资源筛选', exact: true })
            if (width === 1000) {
              // Exercise the reduced title area beside native window controls on the right.
              await titleBar.evaluate(el => el.style.setProperty('--window-safe-end', '148px'))
              await filter.getByText('资源筛选', { exact: true }).waitFor({ state: 'hidden' })
              assert.ok((await filter.boundingBox()).width <= 40)
              assert.ok(await info.evaluate(el => el.scrollWidth <= el.clientWidth))
            }
            await filter.press('Enter')
            const dialog = page.getByRole('dialog', { name: '清单影片资源筛选' })
            await dialog.locator('input:focus').waitFor()
            assert.ok(await dialog.getByRole('checkbox').first().evaluate(el => el === document.activeElement))
            await page.keyboard.press('Space')
            await dialog.getByRole('checkbox', { checked: true }).first().waitFor()
            await dialog.getByRole('button', { name: '完成' }).click()
            await info.getByText('匹配 48 / 共 48 部').waitFor()
            assert.ok(await info.evaluate(el => el.scrollWidth <= el.clientWidth))
            await titleBar.evaluate(el => el.style.removeProperty('--window-safe-end'))
            await info.getByText('资源筛选 · 1', { exact: true }).waitFor()
            const activeFilter = info.getByRole('button', { name: '资源筛选 · 1' })
            const activeFilterId = await activeFilter.getAttribute('aria-controls')
            assert.ok(await activeFilter.evaluate(el => el === document.activeElement))
            await activeFilter.press('Enter')
            await dialog.locator('input:focus').waitFor()
            await scope.getByRole('button', { name: '编辑', exact: true }).press('Enter')
            const editor = page.getByRole('dialog', { name: '编辑播放清单' })
            await editor.waitFor()
            await page.keyboard.press('Escape')
            await editor.waitFor({ state: 'hidden' })
            await dialog.waitFor()
            await dialog.getByRole('button', { name: '重置' }).click()
            await page.keyboard.press('Escape')
            await dialog.waitFor({ state: 'hidden' })
            assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-controls')), activeFilterId)
            await info.getByText('共 48 部', { exact: true }).waitFor()
            await info.getByRole('button', { name: '发行', exact: true }).click()
            await info.getByRole('button', { name: '发行', pressed: true }).waitFor()
            await info.getByRole('button', { name: '加入', exact: true }).click()
            await info.getByText('共 48 部', { exact: true }).waitFor()
          }
          if (surface.name === 'seriesDetail') {
            await info.getByRole('button', { name: '发布时间降序' }).click()
            await info.getByRole('button', { name: '发布时间升序' }).click()
            await info.getByRole('button', { name: '发布时间降序' }).waitFor()
            await info.getByText('共 48 部', { exact: true }).waitFor()
          }
        }
        if (surface.name === 'home') await checkHomeLoading(page, id, path.join(output, `${id}-loading.png`))
        if (theme.startsWith('glass-') && state === 'ready') await checkGlassChrome(page, titleBar, scope, surface, id)
        await page.screenshot({ path: path.join(output, `${id}.png`), caret: 'hide' })
        // Keep the independently discovered error-contract mismatch red-capable;
        // the geometry matrix does not claim that every business message is correct.
        if (process.env.JAVDEX_WHOLE_PAGE_ERROR_TEXT === '1' && state === 'error') {
          assert.equal(await page.getByText('undefined', { exact: true }).count(), 0, `${id}: missing error message`)
        }
        const metrics = await page.evaluate(() => {
          const aside = document.querySelector('aside').getBoundingClientRect()
          return { sidebarWidth: aside.width, sidebarLeft: aside.left, documentWidth: document.documentElement.scrollWidth,
            documentHeight: document.documentElement.scrollHeight, viewportWidth: innerWidth, viewportHeight: innerHeight }
        })
        if (surface.route.startsWith('/settings/') && surface.name !== 'pluginDev') {
          metrics.settings = await checkSettingsPage({ page, name: surface.name, width, id, output })
          const previous = results.find(item => item.width === width && item.metrics.settings)
          if (previous) assert.deepEqual(metrics.settings.nav, previous.metrics.settings.nav, `${id}: setting navigation moved`)
        }
        if (surface.name === 'plugins-installed') {
          const toolbar = page.getByRole('search')
          const plugin = page.getByRole('listitem', { name: '合成开发插件' })
          await toolbar.getByRole('button', { name: '插件排序' }).press('Enter')
          await page.getByRole('option', { name: '字段覆盖' }).click()
          await toolbar.getByPlaceholder('插件名、站点、字段').fill('fixture-no-match')
          await plugin.waitFor({ state: 'hidden' })
          await toolbar.getByRole('button', { name: '清空' }).click()
          await plugin.waitFor()
        }
        if (surface.depth) {
          metrics.detailDepth = await page.locator('[data-detail-pane]').count()
          assert.equal(metrics.detailDepth, surface.depth)
          if (surface.name === 'stackActress-actress') {
            metrics.actressIds = await page.evaluate(() => [...new Set(window.fixtureCalls
              .filter(call => call.name === 'actresses.profile').map(call => call.args[0]))].sort())
            assert.deepEqual(metrics.actressIds, [1, 2], `${id}: parent and leaf must read distinct actresses`)
            if (state === 'ready') {
              assert.equal(await page.evaluate(() => new URLSearchParams(location.hash.split('?')[1]).get('relatedVideoOffset')), '60', `${id}: parent offset survives child initialization`)
            }
          }
          const stacked = await page.locator('[data-detail-pane]').evaluateAll(panes => panes.slice(0, -1).every(pane =>
            pane.dataset.stacked === 'true' && [...pane.children].filter(el => !el.hasAttribute('data-detail-pane-overlay')).every(el =>
              getComputedStyle(el).opacity === '0' && getComputedStyle(el).pointerEvents === 'none')))
          assert.equal(stacked, true, `${id}: parent detail must be visually and pointer obscured`)
        }
        const sidebarSpace = (width > 1120 ? 210 : 176) + (theme.startsWith('glass-') ? 12 : 0)
        assert.equal(metrics.sidebarLeft + metrics.sidebarWidth, sidebarSpace, `${id}: sidebar moved the workspace`)
        assert.equal(metrics.documentWidth, width, `${id}: horizontal overflow`)
        assert.equal(metrics.documentHeight, height, `${id}: outer scroll instead of pane scroll`)
        assert.deepEqual(await page.evaluate(() => window.fixtureUnexpected), [], `${id}: unknown API calls`)
        assert.deepEqual(errors, [], `${id}: browser exceptions`)
        if (surface.name === 'personalLibrary') await checkPersonalLibrary(page, path.join(output, `${id}-versions.png`))
        if (surface.name === 'remoteLibraryCreate') await checkRemoteLibraryCreation(page)
        if (surface.name === 'studioLibraryCreate') await checkStudioLibraryCreation(page, path.join(output, id))
        if (surface.name === 'home') {
          if (!theme.startsWith('glass-')) {
            const [bar, search] = await Promise.all([titleBar.boundingBox(),
              page.getByRole('searchbox', { name: '跨媒体库搜索' }).boundingBox()])
            const inset = search.y - (bar.y + bar.height)
            assert.ok(inset >= 4 && inset <= 8, `${id}: allow focus ring clearance below the title bar (got ${inset}px)`)
          }
          const recent = page.locator('#home-recent')
          const discovery = page.locator('#home-discovery')
          const toggle = page.locator('button[aria-controls="home-recent"]')
          const columns = await recent.evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length)
          const cards = grid => grid.locator('[data-video-card]').count()
          assert.equal(await cards(recent), columns, `${id}: recent starts with one row`)
          assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
          await toggle.click()
          assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
          assert.equal(await cards(recent), 12)
          assert.equal(await cards(discovery), columns, `${id}: discovery stays collapsed`)
          await toggle.press('Enter')
          assert.equal(await cards(recent), columns, `${id}: recent collapses again`)
        }
        if (surface.search && state === 'ready') {
          const input = page.getByRole('searchbox', { name: surface.search, exact: true })
          if (surface.name === 'library') {
            const libraryName = '样式验收媒体库：较长中文名称'
            await titleBar.getByText(libraryName, { exact: true }).waitFor()
            assert.equal(await titleBar.getByText('媒体库', { exact: true }).count(), 0)
            assert.equal(await page.locator('main').getByText(libraryName, { exact: true }).count(), 0)
            await checkLibraryToolbar({ page, width, height, theme, id })
            const first = page.locator('[data-video-card]').first()
            await first.hover()
            await first.getByRole('button', { name: '播放 FIX-001', exact: true }).click()
            await page.waitForFunction(() => window.fixtureCalls.some(({ name, args }) =>
              name === 'player.play' && args[0] === 3 && args[1] === 1 && args[2] === 'card'))
            const more = page.getByRole('button', { name: 'FIX-001 功能菜单', exact: true })
            await more.press('Enter')
            const addToList = page.getByRole('menuitem', { name: '加入清单', exact: true })
            await addToList.press('Enter')
            const picker = page.getByRole('dialog', { name: /^加入播放清单/ })
            await picker.waitFor()
            await page.keyboard.press('Escape')
            await picker.waitFor({ state: 'hidden' })
            assert.ok(await more.evaluate(el => el === document.activeElement), `${id}: closing the picker restores the card menu trigger`)
          }
          if (surface.name === 'actresses') {
            const header = page.getByRole('group', { name: surface.toolbar, exact: true })
            const filter = header.getByRole('button', { name: '筛选', exact: true })
            await input.press('Tab')
            assert.ok(await filter.evaluate(el => el === document.activeElement), `${id}: search leads into the joined filter`)
            await filter.press('Enter')
            const dialog = page.getByRole('dialog', { name: '筛选演员' })
            await dialog.waitFor()
            const panel = await dialog.boundingBox()
            assert.ok(Math.abs(panel.x * 2 + panel.width - width) < 2, `${id}: filter is centered`)
            await dialog.getByRole('button', { name: '年龄预设范围' }).click()
            await page.getByRole('option', { name: '25–29岁', exact: true }).click()
            const waitAge = max => page.waitForFunction(expected => window.fixtureCalls.some(({ name, args }) =>
              name === 'actresses.listPage' && args[0]?.filters?.age?.max === expected), max)
            await waitAge(29)
            assert.equal(await dialog.getByLabel('年龄下限').inputValue(), '25')
            assert.equal(await dialog.getByLabel('年龄上限').inputValue(), '29')
            await dialog.getByLabel('年龄上限').fill('31')
            await waitAge(31)
            await dialog.getByLabel('作品数下限').fill('0')
            await dialog.getByRole('group', { name: '血型' }).getByRole('button', { name: 'A', exact: true }).click()
            await page.waitForFunction(() => window.fixtureCalls.some(({ name, args }) =>
              name === 'actresses.listPage' && args[0]?.filters?.age?.max === 31 && args[0].filters.works?.min === 0 && args[0].filters.blood?.includes('A')))
            await page.screenshot({ path: path.join(output, `${id}-filters.png`) })
            await dialog.getByRole('button', { name: '重置' }).click()
            await dialog.getByRole('button', { name: '查看结果' }).press('Escape')
            await dialog.waitFor({ state: 'hidden' })
            assert.ok(await filter.evaluate(el => el === document.activeElement), `${id}: dismissal restores focus`)
          }
          if (surface.name === 'actresses' && theme.startsWith('glass-')) {
            const header = page.getByRole('group', { name: surface.toolbar, exact: true })
            const gender = header.getByRole('group', { name: '性别筛选' }).getByRole('button', { pressed: true })
            const sort = header.getByRole('group', { name: '排序字段' }).getByRole('button', { pressed: true })
            assert.equal(await gender.evaluate(el => getComputedStyle(el, '::before').backgroundColor),
              await sort.evaluate(el => getComputedStyle(el).backgroundColor), `${id}: selected filters and sort share their tint`)
            const card = page.locator('[data-actress-card]').first()
            const before = (await card.boundingBox()).y
            await card.hover()
            await card.getByRole('button', { name: /^选择 / }).click()
            await header.getByRole('toolbar', { name: '多选操作' }).waitFor()
            assert.ok(Math.abs((await card.boundingBox()).y - before) < 1, `${id}: multi-select preserves the list position`)
            await header.getByRole('button', { name: '取消选择' }).click()
          }
          if (surface.name === 'director' && theme.startsWith('glass-') && width === 1000) {
            const header = page.getByRole('group', { name: surface.toolbar })
            const add = header.getByRole('button', { name: '新增' })
            const [field, action, sort] = await Promise.all([input.boundingBox(), add.boundingBox(),
              header.getByRole('group', { name: '排序字段' }).boundingBox()])
            assert.ok(sort.y >= field.y + field.height, `${id}: sort wraps below the search field`)
            const gap = await header.evaluate(el => parseFloat(getComputedStyle(el.firstElementChild).columnGap))
            assert.ok(Math.abs(action.x - field.x - field.width - gap) <= 1, `${id}: the count below does not shorten the search field`)
            await input.press('Tab')
            assert.ok(await add.evaluate(el => el === document.activeElement), `${id}: Tab follows the first row`)
          }
          await input.focus()
          await page.keyboard.press('Tab')
          const focus = await page.evaluate(() => {
            const el = document.activeElement
            const box = el.getBoundingClientRect()
            return { interactive: el.matches('button, a[href], input, select'), focusVisible: el.matches(':focus-visible'),
              right: box.right, bottom: box.bottom, left: box.left, top: box.top }
          })
          assert.equal(focus.interactive, true)
          assert.equal(focus.focusVisible, true)
          assert.ok(focus.left >= 0 && focus.top >= 0 && focus.right <= width && focus.bottom <= height)
          await page.screenshot({ path: path.join(output, `${id}-focus.png`), caret: 'hide' })
          metrics.focus = focus
          metrics.scroll = await page.evaluate(() => {
            const el = [...document.querySelectorAll('#root div')].find(node =>
              !node.closest('aside') && node.scrollHeight > node.clientHeight + 1 &&
              ['auto', 'scroll'].includes(getComputedStyle(node).overflowY))
            if (!el) return null
            el.setAttribute('data-fixture-scroll-target', '')
            el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * 0.75)
            return { viewportHeight: el.clientHeight, contentHeight: el.scrollHeight, top: el.scrollTop,
              overflowY: getComputedStyle(el).overflowY, gutter: getComputedStyle(el).scrollbarGutter }
          })
          assert.ok(metrics.scroll?.top > 0, `${id}: fixture must exercise the real list scroll container`)
          assert.equal(await page.evaluate(() => scrollY), 0)
          assert.equal(metrics.scroll.gutter, 'stable')
          await page.screenshot({ path: path.join(output, `${id}-scrolled.png`), caret: 'hide' })
          await page.locator('[data-fixture-scroll-target]').evaluate(el => { el.scrollTop = 0 })
          // Style acceptance uses settled scroll geometry. Preserve a separate red-capable
          // rapid-input repro for the existing continuous-list URL/draft race; do not hide it
          // with a production change or call the settled path a race-condition fix.
          if (process.env.JAVDEX_WHOLE_PAGE_RAPID_INPUT !== '1') {
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
          }
          await input.fill('fixture-no-match')
          await page.waitForFunction(() => new URLSearchParams(location.hash.split('?')[1]).get('q') === 'fixture-no-match')
          await page.getByText('没有匹配', { exact: false }).first().waitFor()
          assert.equal(await input.inputValue(), 'fixture-no-match')
          assert.equal(await input.evaluate(el => el === document.activeElement), true)
          await page.screenshot({ path: path.join(output, `${id}-search-empty.png`), caret: 'hide' })
          await input.fill('')
          await page.waitForFunction(() => !new URLSearchParams(location.hash.split('?')[1]).has('q'))
          await page.getByText(surface.ready, { exact: false }).first().waitFor()
          await page.screenshot({ path: path.join(output, `${id}-search-restored.png`), caret: 'hide' })
        }
        if (surface.detail && state === 'ready') {
          if (surface.depth > 1) await page.locator('[data-detail-pane]').nth(surface.depth - 2).evaluate(el => { el.dataset.fixtureParentRetained = 'true' })
          await back.focus()
          await page.keyboard.press('Tab')
          await page.keyboard.press('Shift+Tab')
          assert.equal(await back.evaluate(el => el === document.activeElement && el.matches(':focus-visible')), true)
          metrics.focus = await back.evaluate(el => {
            const { left, top, right, bottom } = el.getBoundingClientRect()
            return { left, top, right, bottom, focusVisible: el.matches(':focus-visible') }
          })
          assert.ok(metrics.focus.left >= 0 && metrics.focus.top >= 0 && metrics.focus.right <= width && metrics.focus.bottom <= height)
          await page.screenshot({ path: path.join(output, `${id}-focus.png`), caret: 'hide' })
          metrics.scroll = await scope.evaluate(pane => {
            const el = [...pane.querySelectorAll('div')].find(node =>
              node.scrollHeight > node.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(node).overflowY))
            if (!el) return null
            el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * 0.75)
            return { viewportHeight: el.clientHeight, contentHeight: el.scrollHeight, top: el.scrollTop,
              gutter: getComputedStyle(el).scrollbarGutter }
          })
          if (surface.method !== 'videos.get') assert.ok(metrics.scroll, `${id}: related videos must exercise detail scrolling`)
          if (metrics.scroll) {
            assert.ok(metrics.scroll.top > 0)
            assert.equal(metrics.scroll.gutter, 'stable')
            assert.equal(await page.evaluate(() => scrollY), 0)
            await page.screenshot({ path: path.join(output, `${id}-scrolled.png`), caret: 'hide' })
          }
          if (surface.name === 'videoDetail') await checkSingleVersionEditor(page, path.join(output, id))
          // Settled style acceptance is separate from the red-capable rapid-return repro.
          // The latter deliberately preserves scroll/anchor navigation timing.
          if (process.env.JAVDEX_WHOLE_PAGE_RAPID_RETURN !== '1') {
            await scope.evaluate(pane => {
              for (const node of pane.querySelectorAll('div')) {
                if (['auto', 'scroll'].includes(getComputedStyle(node).overflowY)) node.scrollTop = 0
              }
            })
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
          }
          await back.click()
          await page.waitForFunction(route => location.hash.split('?')[0] === `#${route}`, surface.back)
          await page.waitForFunction(depth => document.querySelectorAll('[data-detail-pane]').length === depth, (surface.depth ?? 1) - 1)
          if (videoDetail) assert.equal(await membership.count(), 0)
          if (surface.depth > 1) assert.equal(await page.locator('[data-detail-pane]').last().getAttribute('data-fixture-parent-retained'), 'true', `${id}: parent must stay mounted`)
          if (surface.backQuery) {
            const query = await page.evaluate(() => Object.fromEntries(new URLSearchParams(location.hash.split('?')[1])))
            for (const [key, value] of Object.entries(surface.backQuery)) assert.equal(query[key], value, `${id}: retained ${key}`)
            for (const key of surface.backAbsentQuery ?? []) assert.equal(key in query, false, `${id}: detail-only ${key} must be removed`)
          }
          await page.screenshot({ path: path.join(output, `${id}-returned.png`), caret: 'hide' })
          assert.equal(await page.evaluate(() => location.hash.split('?')[0]), `#${surface.back}`)
          if (!surface.depth) {
            // Direct entry replaced the orphan detail. A normal visit must retain forward history.
            const context = videoDetail ? membership : info
            assert.ok(await back.isDisabled())
            await page.evaluate(route => window.fixtureNavigate(route), surface.route)
            await context.waitFor()
            await back.click()
            await context.waitFor({ state: 'detached' })
            await titleBar.getByRole('button', { name: '前进', exact: true }).click()
            await context.waitFor()
            assert.equal(await page.evaluate(() => location.hash), `#${surface.route}`)
          }
        }
        if ((surface.pending || surface.name === 'pluginDev') && state === 'ready') {
          // Exercise only local presentation state. No confirmation, Agent run,
          // installation, or catalog mutation is exposed by this read-only fixture.
          const focusTarget = surface.name === 'pluginDev'
            ? page.getByRole('button', { name: '连接设置', exact: true })
            : surface.pending === 'scan'
              ? page.getByRole('button', { name: '分配 FIX-001-合成资源-1.mp4', exact: true })
              : surface.pending === 'scrape'
                ? page.locator('input[name="source-1"]').first()
                : page.getByRole('radio', { name: /合成现有演员/ })
          await focusTarget.focus()
          await page.keyboard.press('Tab')
          await page.keyboard.press('Shift+Tab')
          metrics.focus = await focusTarget.evaluate(el => {
            const { left, top, right, bottom } = el.getBoundingClientRect()
            return { left, top, right, bottom, focusVisible: el.matches(':focus-visible') }
          })
          assert.equal(metrics.focus.focusVisible, true)
          assert.ok(metrics.focus.left >= 0 && metrics.focus.top >= 0 && metrics.focus.right <= width && metrics.focus.bottom <= height)
          await page.screenshot({ path: path.join(output, `${id}-focus.png`), caret: 'hide' })
          if (surface.name === 'pluginDev') {
            metrics.scroll = await page.locator('[data-conversation-log]').evaluate(el => {
              el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * 0.5)
              return { top: el.scrollTop, viewportHeight: el.clientHeight, contentHeight: el.scrollHeight,
                gutter: getComputedStyle(el).scrollbarGutter }
            })
            assert.ok(metrics.scroll.top > 0, `${id}: restored messages must exercise conversation scrolling`)
            await page.screenshot({ path: path.join(output, `${id}-scrolled.png`), caret: 'hide' })
            await page.getByRole('button', { name: '查看代码', exact: true }).click()
            await page.getByRole('dialog', { name: '插件代码 · 合成开发插件', exact: true }).waitFor()
            await page.screenshot({ path: path.join(output, `${id}-code.png`), caret: 'hide' })
            await page.keyboard.press('Escape')
            await page.getByRole('dialog').waitFor({ state: 'detached' })
            await page.getByRole('button', { name: '连接设置', exact: true }).click()
            await page.getByRole('dialog', { name: 'Agent 连接配置', exact: true }).waitFor()
            await page.screenshot({ path: path.join(output, `${id}-connection.png`), caret: 'hide' })
            await page.keyboard.press('Escape')
            await page.getByRole('dialog').waitFor({ state: 'detached' })
            const tabs = page.getByRole('tablist', { name: 'Agent 面板', exact: true })
            await tabs.getByRole('tab', { name: '结果', exact: true }).click()
            await page.getByText('暂无运行结果', { exact: true }).waitFor()
            await page.screenshot({ path: path.join(output, `${id}-result.png`), caret: 'hide' })
            await tabs.getByRole('tab', { name: /对话/ }).click()
            const feedback = page.locator('#plugin-dev-panel-conversation').getByRole('textbox')
            await feedback.fill('合成反馈草稿：只检查输入，不发送。')
            assert.equal(await feedback.inputValue(), '合成反馈草稿：只检查输入，不发送。')
            await back.click()
            const leave = page.getByRole('dialog', { name: '未安装的插件更改', exact: true })
            await leave.getByRole('button', { name: '留在本页', exact: true }).click()
            assert.equal(await feedback.inputValue(), '合成反馈草稿：只检查输入，不发送。')
            await back.click()
            await leave.getByRole('button', { name: '仍要离开', exact: true }).click()
            await page.waitForURL(/#\/settings\/plugins\/video$/)
          } else if (surface.pending === 'scan') {
            const confirm = page.getByRole('button', { name: '确认全部分配', exact: true })
            assert.equal(await confirm.isDisabled(), true)
            for (let resource = 1; resource <= 8; resource++) {
              await page.getByRole('button', { name: `分配 FIX-001-合成资源-${resource}.mp4`, exact: true }).click()
              await page.getByRole('option', { name: '新建影片 1', exact: true }).click()
            }
            assert.equal(await confirm.isEnabled(), true)
            await page.locator('input[name="primary-1"]').last().check()
            assert.equal(await page.locator('input[name="primary-1"]').last().isChecked(), true)
            await page.screenshot({ path: path.join(output, `${id}-selected.png`), caret: 'hide' })
            await focusTarget.click()
            await page.getByRole('option', { name: '选择归属…', exact: true }).click()
            assert.equal(await confirm.isDisabled(), true)
          } else if (surface.pending === 'scrape') {
            const confirm = page.getByRole('button', { name: '应用所选候选', exact: true })
            assert.equal(await confirm.isDisabled(), true)
            await focusTarget.check()
            assert.equal(await confirm.isEnabled(), true)
            await page.screenshot({ path: path.join(output, `${id}-selected.png`), caret: 'hide' })
            await page.getByText('更多处理', { exact: true }).click()
            await page.getByRole('button', { name: '丢弃全部候选', exact: true }).click()
            await page.getByRole('dialog', { name: '丢弃影片刮削候选？', exact: true }).waitFor()
            await page.screenshot({ path: path.join(output, `${id}-discard-preview.png`), caret: 'hide' })
            await page.keyboard.press('Escape')
            await page.getByRole('dialog').waitFor({ state: 'detached' })
          } else {
            await focusTarget.check()
            await page.getByText('拟定归属：合成现有演员', { exact: true }).waitFor()
            await page.screenshot({ path: path.join(output, `${id}-selected.png`), caret: 'hide' })
            await page.getByRole('tab', { name: '来源详情', exact: true }).click()
            await page.locator('#actress-conflict-panel-source').waitFor()
            await page.screenshot({ path: path.join(output, `${id}-source.png`), caret: 'hide' })
            await page.getByRole('tab', { name: '处理', exact: true }).click()
          }
          assert.equal(await page.evaluate(() => scrollY), 0)
        }
        assert.deepEqual(await page.evaluate(() => window.fixtureUnexpected), [], `${id}: unexpected interaction API`)
        assert.deepEqual(errors, [], `${id}: interaction exceptions`)
        results.push({ name: surface.name, width, height, theme, state, metrics,
          calls: await page.evaluate(() => [...new Set(window.fixtureCalls.map(call => call.name))]) })
      } catch (error) {
        console.error(JSON.stringify({ id, errors, unexpected: await page.evaluate(() => window.fixtureUnexpected ?? []),
          detailPaneCount: await page.locator('[data-detail-pane]').count(),
          location: await page.evaluate(() => ({ hash: location.hash, input: document.querySelector('input[type="search"]')?.value })),
          body: await page.locator('body').innerText() }))
        throw error
      } finally { await page.close() }
    }
  }
  assert.ok(results.length > 0, 'No whole-page surfaces were exercised')
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(results, null, 2))
  console.log(JSON.stringify({ output, passed: results.length, skippedSurfaces: [...skippedSurfaces] }))
} finally {
  await browser?.close()
  await server?.close()
}
