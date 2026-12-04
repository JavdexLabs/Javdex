import { contextBridge, ipcRenderer } from 'electron'
import { STARTUP_UNLOCK_IPC, type StartupUnlockApi } from '../../../../packages/contracts/src/desktop/startupPassword'

const startupUnlock: StartupUnlockApi = {
  status: () => ipcRenderer.invoke(STARTUP_UNLOCK_IPC.status),
  unlock: (password) => ipcRenderer.invoke(STARTUP_UNLOCK_IPC.unlock, password),
  quit: () => ipcRenderer.invoke(STARTUP_UNLOCK_IPC.quit)
}
contextBridge.exposeInMainWorld('startupUnlock', startupUnlock)
