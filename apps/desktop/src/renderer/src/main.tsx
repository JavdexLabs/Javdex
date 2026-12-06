import React from 'react'
import ReactDOM from 'react-dom/client'
import { createHashRouter, RouterProvider } from 'react-router-dom'
import App from './App'
import QueryProvider from './query/QueryProvider'
import { restoreCachedPrivacyMode } from './privacyMode'
import { desktopPalette } from '@shared/desktop/appearance'
import { applyTheme, readCachedAppearance } from './theme'
import './styles/global.css'

applyTheme(desktopPalette(readCachedAppearance()))
restoreCachedPrivacyMode()

const router = createHashRouter([{ path: '*', element: <QueryProvider><App /></QueryProvider> }])

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>
)
