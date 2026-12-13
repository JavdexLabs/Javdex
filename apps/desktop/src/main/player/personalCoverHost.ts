// One authorized source per process. Receive it over private IPC, never argv.
import { isPersonalCoverSource } from './personalCoverSource'
import { isDecoderStream } from './strmPlayback'
import { createRequire } from 'node:module'
import path from 'node:path'

const port = process.parentPort
const runtime = process.argv[2]
if (!port || !runtime || !path.isAbsolute(runtime)) throw new Error('Invalid cover host')
const addon = createRequire(import.meta.url)(runtime) as {
  software: { pickCover(file: string, command: string): Buffer | null; personalCover(file: string): Buffer | null }
}
port.once('message', (event) => {
  const file: unknown = event.data
  const mode = process.argv[3]
  const stream = mode === 'streamProbe' || mode === 'streamPicker' || mode === 'streamCapture'
  const accepts = stream ? isDecoderStream : isPersonalCoverSource
  if (!accepts(file)) return process.exit(2)
  if (mode === 'streamProbe') {
    port.once('message', ({ data }) => {
      if (data !== 'resolution') return process.exit(2)
      port.postMessage(addon.software.pickCover(file, 'resolution'))
    })
    return
  }
  if (mode === 'picker' || mode === 'streamPicker') {
    port.on('message', ({ data }) => port.postMessage(addon.software.pickCover(file, data)))
  } else port.postMessage(addon.software.personalCover(file))
})
