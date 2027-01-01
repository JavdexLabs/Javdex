import { workerData } from 'node:worker_threads'

// Linux Electron uses Sharp's WASM backend. Its pthreads inherit --import and
// must be able to start while Sharp is waiting synchronously for a worker.
if (workerData !== 'em-pthread') {
  await import('./register-test-styles.mjs')
  await import('tsx')
  await import('./register-library-test-host.ts')
}
