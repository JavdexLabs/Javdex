// One authorized source per process. Receive it over private IPC, never argv.
import { isPersonalCoverSource } from './personalCoverSource'
import { createRequire } from 'node:module'
import path from 'node:path'

const port = process.parentPort
const runtime = process.argv[2]
if (!port || !runtime || !path.isAbsolute(runtime)) throw new Error('Invalid cover host')
const addon = createRequire(import.meta.url)(runtime) as {
  software: { personalCover(file: string): Buffer | null }
}
port.once('message', (event) => {
  const file: unknown = event.data
  if (!isPersonalCoverSource(file)) return process.exit(2)
  port.postMessage(addon.software.personalCover(file))
})
