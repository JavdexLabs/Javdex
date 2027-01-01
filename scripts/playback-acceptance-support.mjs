// Test-only host. Never imported by the application or exposed through renderer IPC.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import electron from 'electron'
import { _electron } from 'playwright-core'
export { recordAcceptanceCleanup } from './playback-acceptance-cleanup.mjs'

export const root = process.cwd()
export const output = process.env.JAVDEX_PLAYBACK_ACCEPTANCE_OUTPUT
  ? path.resolve(process.env.JAVDEX_PLAYBACK_ACCEPTANCE_OUTPUT) : path.join(root, 'out/playback-acceptance')
const acceptanceProcesses = new WeakMap()
export const acceptanceProcess = application => acceptanceProcesses.get(application) ?? application.process()

export function createAcceptanceDirectory(suffix = '') {
  assert.match(suffix, /^[a-z-]*$/)
  fs.mkdirSync(output, { recursive: true })
  return fs.mkdtempSync(path.join(os.tmpdir(), `javdex-playback-acceptance-${suffix}`))
}

function macAcceptanceBundle(originalPlist) {
  const version = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)/.exec(originalPlist)?.[1]
  assert.match(version ?? '', /^\d+\.\d+\.\d+(?:[.-][a-zA-Z0-9.-]+)?$/, 'Electron bundle has a safe version')
  return path.join(root, 'out/playback-acceptance', `Javdex Playback Acceptance-${version}.app`)
}

export function seedAcceptanceCatalog(directory, media, { personal = false, personalRoot } = {}) {
  assert.ok(path.basename(directory).startsWith('javdex-playback-acceptance-'))
  const seeded = spawnSync(electron, ['--require', './scripts/register-test-paths.cjs', '--import', 'tsx',
    'scripts/playback-acceptance-seed.ts', ...(personal ? ['--personal'] : personalRoot ? ['--personal-root', personalRoot] : []), ...media], {
    cwd: root, stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', JAVDEX_TEST_USER_DATA: directory }
  })
  if (seeded.error) throw seeded.error
  assert.equal(seeded.status, 0, 'isolated acceptance catalog creation failed')
  return JSON.parse(fs.readFileSync(path.join(directory, 'targets.json'), 'utf8'))
}

export async function launchAcceptance(directory, logName = 'application.log', args = [], fixtureKey) {
  assert.ok(['darwin', 'win32', 'linux'].includes(process.platform), 'unsupported desktop acceptance host')
  assert.match(logName, /^[a-z-]+\.log$/)
  assert.ok(process.platform !== 'darwin' || !process.env.JAVDEX_PLAYBACK_ACCEPTANCE_APP_PATH,
    'A development application override is not supported by the isolated macOS acceptance bundle')
  if (process.platform !== 'darwin' || process.env.JAVDEX_PLAYBACK_ACCEPTANCE_EXECUTABLE) {
    if (process.platform === 'linux' && !args.some(v => /^--javdex-(?:x11|wayland)$/.test(v))) args = [...args, process.env.WAYLAND_DISPLAY && !process.env.DISPLAY ? '--javdex-wayland' : '--javdex-x11']
    const env = { ...process.env, JAVDEX_TEST_USER_DATA: directory }
    delete env.ELECTRON_RUN_AS_NODE
    const packaged = process.env.JAVDEX_PLAYBACK_ACCEPTANCE_EXECUTABLE
    const developmentApp = process.env.JAVDEX_PLAYBACK_ACCEPTANCE_APP_PATH
    assert(!(packaged && developmentApp), 'Select one acceptance application source')
    if (developmentApp) assert.ok(path.isAbsolute(developmentApp) && fs.statSync(path.join(developmentApp, 'package.json')).isFile(), 'development acceptance application must exist')
    let cwd = root
    if (packaged) {
      assert.ok(path.isAbsolute(packaged) && fs.statSync(packaged).isFile(), 'packaged acceptance executable must exist')
      const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'Path'
      env[pathKey] = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32') + path.delimiter + process.env.SystemRoot : '/usr/bin:/bin'
      delete env.JAVDEX_MPV_PREFIX
      cwd = path.join(directory, 'empty-cwd')
      fs.mkdirSync(cwd, { recursive: true })
    }
    const application = await _electron.launch({ executablePath: packaged ?? electron,
      args: packaged ? args : [developmentApp ?? root, ...args], cwd, env, timeout: 30000 })
    acceptanceProcesses.set(application, application.process())
    application.process().stderr.on('data', chunk => fs.appendFileSync(path.join(output, logName), chunk))
    return application
  }
  const original = path.resolve(path.dirname(electron), '../..')
  const originalPlist = fs.readFileSync(path.join(original, 'Contents/Info.plist'), 'utf8')
  const bundle = macAcceptanceBundle(originalPlist)
  const version = plist => /<key>CFBundleVersion<\/key>\s*<string>([^<]+)/.exec(plist)?.[1]
  if (fs.existsSync(bundle)) {
    assert.equal(version(fs.readFileSync(path.join(bundle, 'Contents/Info.plist'), 'utf8')), version(originalPlist),
      'acceptance Electron bundle is stale; preserve it elsewhere and rerun')
  } else {
    fs.cpSync(original, bundle, { recursive: true, verbatimSymlinks: true })
    fs.writeFileSync(path.join(bundle, 'Contents/Info.plist'), originalPlist
      .replace(/(<key>CFBundleIdentifier<\/key>\s*<string>)[^<]+/, '$1com.javdex.playback-acceptance')
      .replace(/(<key>CFBundle(?:DisplayName|Name)<\/key>\s*<string>)[^<]+/g, '$1Javdex Playback Acceptance'))
  }
  const env = { ...process.env, JAVDEX_TEST_USER_DATA: directory }
  delete env.ELECTRON_RUN_AS_NODE
  if (env.JAVDEX_ACCEPTANCE_NO_KEYCHAIN === '1' && fixtureKey) env.JAVDEX_FIXTURE_SESSION_KEY = fixtureKey
  const entry = env.JAVDEX_ACCEPTANCE_NO_KEYCHAIN === '1'
    ? [path.join(root, 'scripts/playback-acceptance-no-keychain.cjs'), root] : [root]
  const application = await _electron.launch({ executablePath: path.join(bundle, 'Contents/MacOS/Electron'),
    args: [...entry, ...args], cwd: root, env, timeout: 30000 })
  acceptanceProcesses.set(application, application.process())
  application.process().stderr.on('data', chunk => fs.appendFileSync(path.join(output, logName), chunk))
  return application
}

export async function waitForValue(read, predicate, description, timeout = 20000) {
  const deadline = Date.now() + timeout
  let value
  do {
    value = await read()
    if (predicate(value)) return value
    await new Promise(resolve => setTimeout(resolve, 100))
  } while (Date.now() < deadline)
  throw new Error(`${description}: ${JSON.stringify(value)}`)
}

// A native fullscreen transition or screenshot can restore the system pointer and hide
// the toolbar between visibility and click. Reveal it again only if it actually disappeared.
export async function revealFullscreenControls(page) {
  await page.mouse.move(120, 120)
  await page.waitForFunction(() => Math.abs(innerWidth - screen.width) < 4 && Math.abs(innerHeight - screen.height) < 48)
  await page.waitForFunction(() => document.hasFocus() && document.visibilityState === 'visible')
  const bottom = await page.evaluate(() => innerHeight)
  await waitForValue(async () => {
    await page.mouse.move(270, bottom - 42)
    await page.mouse.move(220, bottom - 35, { steps: 3 })
    return page.getByRole('slider', { name: '播放进度', exact: true }).isVisible()
  }, visible => visible, 'show fullscreen playback controls', 5000)
}

export async function clickFullscreenControl(page, target) {
  await waitForValue(async () => {
    await revealFullscreenControls(page)
    const rect = await target.boundingBox({ timeout: 1000 }).catch(() => null)
    if (!rect) return false
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
    if (!await target.isVisible()) return false
    try {
      await target.click({ timeout: 650 })
      return true
    } catch (error) {
      if (error.name !== 'TimeoutError' || await target.isVisible()) throw error
      return false
    }
  }, value => value, 'fullscreen toolbar target', 5000)
}

// An isolated host stops publishing after its final lease is returned. Keep an
// observed high-water mark separately; absence after teardown is not a zero or
// an over-budget sample, and a live producer must still report its real value.
export function observeTextureLeasePeak(previous, sample) {
  if (sample.alive || sample.peakOutstanding !== undefined) {
    assert.ok(Number.isSafeInteger(sample.peakOutstanding) && sample.peakOutstanding >= 0
      && sample.peakOutstanding <= 3, 'live/native texture lease high-water mark must remain within three slots')
    return Math.max(previous, sample.peakOutstanding)
  }
  return previous
}

export const waitForState = (page, predicate, description, timeout) =>
  waitForValue(() => page.evaluate(() => window.api.playback.snapshot()), predicate, description, timeout)

// Read the active isolated host; observing evidence must never load libmpv into
// Electron main. Project fields because raw tracks can contain private locators.
export const nativeEvidence = application => application.evaluate(() => {
  const request = { cpu: { alive: false }, gpu: { alive: false } }
  process.getBuiltinModule('diagnostics_channel').channel('javdex.playback.host.statistics').publish(request)
  const state = request.cpu.alive ? request.cpu : request.gpu
  // Native production does not prove physical screen presentation.
  return { alive: state.alive, loadedFiles: state.loadedFiles, pid: state.pid,
    renderedFrames: state.nativeFrames, presentedFrames: undefined,
    pixelWidth: state.pixelWidth, pixelHeight: state.pixelHeight,
    subtitleId: state.sid, subtitleCommandsPending: state.subtitleCommandsPending,
    commandErrors: state.commandErrors, position: state['time-pos'], audioPosition: state['audio-pts'],
    audioTracks: JSON.parse(state['track-list'] ?? '[]').filter(track => track.type === 'audio').map(track => ({
      id: track.id, title: track.title, language: track.lang, codec: track.codec, channels: track['demux-channel-count']
    })) }
})

// Session selection is optimistic; wait for the actual producer and current
// physical viewport before comparing subtitle pixels.
export const waitForNativeFrame = (application, page, subtitleId) => waitForValue(async () => {
  const native = await nativeEvidence(application)
  const canvas = await page.evaluate(() => {
    const c = document.querySelector('[data-playback-surface]'), r = c.getBoundingClientRect()
    return { width: c.videoWidth ?? c.width, height: c.videoHeight ?? c.height, expectedWidth: Math.round(r.width * devicePixelRatio), expectedHeight: Math.round(r.height * devicePixelRatio) }
  })
  return { native, canvas }
}, ({ native, canvas }) => native.alive && native.renderedFrames > 0
  && canvas.width === canvas.expectedWidth && canvas.height === canvas.expectedHeight
  && native.pixelWidth === canvas.width && native.pixelHeight === canvas.height
  && (subtitleId === undefined || native.subtitleId === String(subtitleId ?? 'no') && native.subtitleCommandsPending === 0),
'native frame geometry/subtitle acknowledgement', 5000)

export const captureAcceptanceImage = (application, projection) => waitForValue(() => application.evaluate(async (dependencies, projection) => {
  const { BrowserWindow } = dependencies
  const window = BrowserWindow.getAllWindows()[0]
  const geometry = `(() => {
    const canvas = document.querySelector('[data-playback-surface]'), r = canvas.getBoundingClientRect();
    const root = canvas.closest('[data-playback-session]');
    const toolbar = root.querySelector('input[aria-label="播放进度"]')?.parentElement.parentElement;
    const rendererFullscreen = root.dataset.rendererFullscreen === 'true';
    const controlsTop = rendererFullscreen && root.dataset.controlsVisible === 'true' && toolbar ? toolbar.getBoundingClientRect().top - r.y : undefined;
    return { x: r.x, y: r.y, width: r.width, height: r.height, windowWidth: innerWidth,
      controlsTop, rendererFullscreen };
  })()`
  const rect = await window.webContents.executeJavaScript(geometry)
  const image = await window.webContents.capturePage()
  const after = await window.webContents.executeJavaScript(geometry)
  if (JSON.stringify(rect) !== JSON.stringify(after)) return null
  const scale = image.getSize().width / rect.windowWidth
  const crop = image.crop({ x: Math.round(rect.x * scale), y: Math.round(rect.y * scale), width: Math.round(rect.width * scale), height: Math.round(rect.height * scale) })
  const frame = { ...crop.getSize(), data: crop.toBitmap(),
    controlsTop: rect.controlsTop === undefined ? undefined : Math.round(rect.controlsTop * scale), rendererFullscreen: rect.rendererFullscreen }
  // Inspect large bitmaps where they were captured. A 5K BGRA frame is 59 MB;
  // serializing it to the controller and back can exhaust a readiness deadline
  // on the first stale image, before the actual new frame has been sampled.
  return projection ? (0, eval)('(' + projection.inspect + ')')(dependencies, { ...projection.options, frame }) : frame
}, projection), Boolean, 'stable compositor capture geometry', 5000)

// One-shot render readback for acceptance only. Frames never cross product IPC.
export async function captureAcceptanceFrame(application, directory, name, { baseline = false, compare = false, whiteBounds = false } = {}) {
  assert.match(name, /^[a-z0-9-]+$/)
  const relative = path.relative(output, path.resolve(directory))
  assert.ok(!relative.startsWith('..') && !path.isAbsolute(relative), 'frame output must remain in ignored acceptance artifacts')
  const inspect = ({ app, nativeImage }, { directory, name, baseline, compare, whiteBounds, frame }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json')
    require('node:fs').writeFileSync(require('node:path').join(directory, name + '.png'),
      nativeImage.createFromBitmap(frame.data, { width: frame.width, height: frame.height }).toPNG())
    let visiblePixels = 0, differentPixels = 0, bottom = -1
    const differentQuadrants = { topLeft: 0, topRight: 0, bottomLeft: 0, bottomRight: 0 }
    const changedColors = { cyan: 0, magenta: 0, green: 0, yellow: 0, red: 0, white: 0 }
    let left = frame.width, top = frame.height, right = -1, whiteBottom = -1, whitePixels = 0
    const previous = globalThis.playbackAcceptanceBaseline
    if (compare && (!previous || previous.width !== frame.width || previous.height !== frame.height)) throw new Error('frame comparison geometry changed')
    for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) {
      const offset = (y * frame.width + x) * 4
      const blue = frame.data[offset], green = frame.data[offset + 1], red = frame.data[offset + 2]
      if (blue > 30 || green > 30 || red > 30) visiblePixels++
      if (compare && (Math.abs(blue - previous.data[offset]) > 50 || Math.abs(green - previous.data[offset + 1]) > 50 || Math.abs(red - previous.data[offset + 2]) > 50)) {
        differentPixels++; bottom = y
        differentQuadrants[(y < frame.height / 2 ? 'top' : 'bottom') + (x < frame.width / 2 ? 'Left' : 'Right')]++
        // Small ASS glyphs can consist entirely of antialiased coverage over
        // gray. Identify their hue by channel separation, not full opacity.
        if (blue > 96 && green > 96 && blue > red + 48 && green > red + 48) changedColors.cyan++
        if (blue > 96 && red > 96 && blue > green + 48 && red > green + 48) changedColors.magenta++
        if (green > 96 && green > blue + 48 && green > red + 48) changedColors.green++
        if (red > 96 && green > 96 && red > blue + 48 && green > blue + 48) changedColors.yellow++
        if (red > 96 && red > green + 48 && red > blue + 48) changedColors.red++
        if (red > 180 && green > 180 && blue > 180) changedColors.white++
      }
      if (whiteBounds && blue > 220 && green > 220 && red > 220) {
        whitePixels++
        left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); whiteBottom = Math.max(whiteBottom, y)
      }
    }
    if (baseline) globalThis.playbackAcceptanceBaseline = frame
    // Keep the baseline for bounded readiness reads. A later explicit baseline
    // replaces it; consuming it on the first stale frame prevents real retries.
    return { width: frame.width, height: frame.height, controlsTop: frame.controlsTop, rendererFullscreen: frame.rendererFullscreen,
      visiblePixels, differentPixels, bottom,
      differentQuadrants, changedColors, whitePixels,
      whiteBounds: whiteBounds && right >= left ? { x: left, y: top, width: right - left + 1, height: whiteBottom - top + 1 } : null,
      sha256: require('node:crypto').createHash('sha256').update(frame.data).digest('hex') }
  }
  return captureAcceptanceImage(application, { inspect: inspect.toString(), options: { directory: path.resolve(directory), name, baseline, compare, whiteBounds } })
}

export async function closeAcceptance(application) {
  const child = acceptanceProcess(application)
  const exited = () => child.exitCode != null || child.signalCode != null
  const exitWithin = ms => new Promise(resolve => {
    if (exited()) return resolve()
    const done = () => { clearTimeout(timer); child.off('exit', done); resolve() }
    const timer = setTimeout(done, ms)
    child.once('exit', done)
  })
  let forced = false
  // Keep the main inspector attached until async product disposal has settled.
  // Playwright close() detaches it immediately after app.quit().
  // A Windows modal dialog can keep quit/inspector evaluation pending. Wait on
  // the owned process instead so the timeout also covers that evaluation.
  void application.evaluate(({ app }) => app.quit()).catch(() => {})
  await exitWithin(8000)
  if (!exited()) {
    forced = true
    // Playwright's Windows launcher owns an Electron process tree. Killing only
    // the launcher can leave a modal browser process alive and close() waiting.
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
    child.kill('SIGTERM')
    await exitWithin(2000)
    if (!exited()) {
      child.kill('SIGKILL')
      await waitForValue(exited, Boolean, 'owned acceptance process did not exit', 5000)
    }
  }
  await application.close().catch(() => {})
  return { forced, code: child.exitCode, signal: child.signalCode }
}
