import { modelState } from './local-models.mjs'
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { OverlayHistoryProvider } from '../../apps/desktop/src/renderer/src/interaction/OverlayHistoryContext'
import { SETTINGS_GROUPS } from '../../apps/desktop/src/renderer/src/settings/settingsRoutes'
import { applyTheme } from '../../apps/desktop/src/renderer/src/theme'
import '../../apps/desktop/src/renderer/src/styles/global.css'

window.React = React
let webStatus = { enabled: true, running: true, port: 8088, username: 'viewer', hasPassword: true,
  urls: ['http://192.168.1.20:8088'], devices: [], sessions: 0, pairingUntil: 0, pairingActivity: [], error: null }
window.api = { settings: { getLocalModels: async () => modelState, onLocalModelsChanged: () => () => {} },
  webAccess: { status: async () => webStatus,
    pairOpen: async () => { webStatus = { ...webStatus, pairingUntil: Date.now() + 300000 }; return webStatus },
    pairInspect: async () => ({ name: '合成测试设备', expires: Date.now() + 60000, remember: true }) } }
const [{ default: SettingsWorkspaceShell }, { default: LocalModelsPanel }, { default: LocalModelUsagePanel }, { default: WebAccessPanel }] = await Promise.all([
  import('../../apps/desktop/src/renderer/src/components/settings/SettingsWorkspaceShell'),
  import('../../apps/desktop/src/renderer/src/components/settings/LocalModelsPanel'),
  import('../../apps/desktop/src/renderer/src/components/settings/LocalModelUsagePanel'),
  import('../../apps/desktop/src/renderer/src/components/settings/WebAccessPanel')
])
window.setSettingsTheme = applyTheme
applyTheme('slate')
function Fixture() {
  const [group, setGroup] = useState('models')
  const [tab, setTab] = useState('local')
  return <div style={{ display: 'flex', height: '100vh', minWidth: 0 }}>
    <aside style={{ width: 220, flex: '0 0 auto', padding: 24, background: 'var(--surface-panel)' }}>JAVDEX</aside>
    <main style={{ display: 'flex', flex: 1, minWidth: 0 }}>
      <SettingsWorkspaceShell activeGroup={SETTINGS_GROUPS.find(item => item.id === group)} activeTab={tab}
        onNavigate={(next, selected) => { setGroup(next); setTab(selected ?? (next === 'network' ? 'web' : 'local')) }} onTabKeyDown={() => {}}>
        {group === 'network' ? <WebAccessPanel /> : tab === 'usage' ? <LocalModelUsagePanel /> : <LocalModelsPanel />}
      </SettingsWorkspaceShell>
    </main>
  </div>
}
createRoot(document.getElementById('root')).render(<MemoryRouter><OverlayHistoryProvider><Fixture /></OverlayHistoryProvider></MemoryRouter>)
