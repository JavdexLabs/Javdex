import { mkdir, readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'

const root = new URL('../', import.meta.url)
const publicDir = 'apps/desktop/src/renderer/public'
const source = await readFile(new URL('resources/icon.svg', root))
const sizes = [16, 24, 32, 48, 64, 128, 192, 256, 512, 1024]
const pngs = new Map()
for (const size of sizes) {
  // Render the vector at the target resolution to keep small edges antialiased.
  pngs.set(size, await sharp(source).resize(size, size).png().toBuffer())
}

function windowsIcon() {
  const frames = [16, 24, 32, 48, 64, 128, 256]
  // ICONDIR followed by one 16-byte ICONDIRENTRY per embedded RGBA PNG.
  const directory = Buffer.alloc(6 + 16 * frames.length)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(frames.length, 4)
  let offset = directory.length
  for (const [index, size] of frames.entries()) {
    const entry = 6 + 16 * index
    const dimension = size === 256 ? 0 : size
    directory[entry] = dimension
    directory[entry + 1] = dimension
    directory.writeUInt16LE(1, entry + 4)
    directory.writeUInt16LE(32, entry + 6)
    directory.writeUInt32LE(pngs.get(size).length, entry + 8)
    directory.writeUInt32LE(offset, entry + 12)
    offset += pngs.get(size).length
  }
  return Buffer.concat([directory, ...frames.map(size => pngs.get(size))])
}

function macIcon() {
  const frames = {
    icp4: 16, icp5: 32, ic07: 128, ic08: 256, ic09: 512,
    ic11: 32, ic12: 64, ic13: 256, ic14: 512, ic10: 1024
  }
  function chunk(type, data) {
    const header = Buffer.alloc(8)
    header.write(type, 'ascii')
    header.writeUInt32BE(header.length + data.length, 4)
    return Buffer.concat([header, data])
  }
  return chunk('icns', Buffer.concat(Object.entries(frames).map(
    ([type, size]) => chunk(type, pngs.get(size))
  )))
}

const write = (path, data) => writeFile(new URL(path, root), data)
await mkdir(new URL('build/icons/', root), { recursive: true })
await mkdir(new URL(publicDir, root), { recursive: true })
for (const [size, png] of pngs) {
  if (size !== 192) await write(`build/icons/${size}x${size}.png`, png)
  if (size !== 24 && size !== 192) await write(`build/icon-${size}.png`, png)
  if ([16, 32, 48, 192, 512].includes(size)) await write(`${publicDir}/icon-${size}.png`, png)
}
await write('resources/icon.png', pngs.get(1024))
await write('build/icon.png', pngs.get(512))
await write(`${publicDir}/icon.png`, pngs.get(32))
await write('website/assets/icon.png', pngs.get(256))
for (const [name, data] of [['icon.ico', windowsIcon()], ['icon.icns', macIcon()]]) {
  await write(`build/${name}`, data)
  await write(`build/icons/${name}`, data)
}

// Only Electron.app needs a precomposed Dock tile. The 692px artwork matches the
// 644px visible mark macOS renders from the unframed ICNS on a 1024px canvas.
const dockBackground = await readFile(new URL('resources/icon-mac-dev-background.svg', root))
const dockMark = await sharp(source).resize(692, 692).png().toBuffer()
await write('build/icon-mac-dev.png', await sharp(dockBackground).composite([{ input: dockMark }]).png().toBuffer())

// Use the original paths, including the faces underneath the play mark. Render
// their tones first, then use the result as the macOS template's alpha channel.
const trayTones = new Map([
  ['#95cbeb', '#ffffff'],
  ['#5ba7d9', '#c0c0c0'],
  ['#1880be', '#808080'],
  ['#fff', '#000000'] // Knock out the entire triangle, including the face behind it.
])
const trayFaces = source.toString().replace(/fill="([^"]+)"/g, (_, color) => {
  if (!trayTones.has(color)) throw new Error(`Missing menu bar tone for ${color}`)
  return `fill="${trayTones.get(color)}"`
})
// Center the original silhouette (x 125–945, y 36–988) in a 16 × 18 pt slot.
// At 56 source units per point the mark is 17 pt tall, with half a point above and below.
const trayMask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="18" viewBox="87 8 896 1008">${trayFaces}</svg>`)
for (const [suffix, scale] of [['', 1], ['@2x', 2]]) {
  const density = 72 * scale
  const { data: alpha, info: { width, height } } = await sharp(trayMask, { density })
    .flatten({ background: '#000' }).extractChannel('red').raw().toBuffer({ resolveWithObject: true })
  const png = await sharp({ create: { width, height, channels: 3, background: '#000' } })
    .joinChannel(alpha, { raw: { width, height, channels: 1 } })
    .withMetadata({ density }).png().toBuffer()
  await write(`resources/trayTemplate${suffix}.png`, png)
}
console.log('Generated application and menu bar icons')
