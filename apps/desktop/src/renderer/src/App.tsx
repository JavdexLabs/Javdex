import { NotesShell } from './notes/NotesPage'
import { useDesktopSession } from './desktop/DesktopSessionContext'
import { lazy, Suspense, useEffect } from 'react'
import { Routes, Route, Navigate, useParams } from 'react-router-dom'
import ResetListStateOnReload from './listView/ResetListStateOnReload'
import Layout from './components/Layout'
import LibraryShell from './components/LibraryShell'
import HomeShell from './components/HomeShell'
import GlobalSearchShell from './components/GlobalSearchShell'
import LegacyLibraryRedirect from './components/LegacyLibraryRedirect'
import ActressShell from './components/ActressShell'
import FacetShell from './components/FacetShell'
import DetailPage from './pages/DetailPage'
import ActressDetailPage from './pages/ActressDetailPage'
import OrganizationDetailPage from './pages/OrganizationDetailPage'
import DirectorDetailPage from './pages/DirectorDetailPage'
import SeriesDetailPage from './pages/SeriesDetailPage'
import { ClipPlaylistsShell } from './notes/ClipPlaylists'
import ClipPlaylistDetail from './notes/ClipPlaylistDetail'
import PlaylistShell from './components/PlaylistShell'
import PlaylistDetailPage from './pages/PlaylistDetailPage'
import EmptyState from './components/EmptyState'
import PendingCenterShell from './components/PendingCenterShell'
import TaskCenterPage from './tasks/TaskCenterPage'
import MediaLibrarySettingsPage from './pages/MediaLibrarySettingsPage'
import { PluginDevLeaveGuardProvider } from './components/pluginDev/PluginDevLeaveGuard'
import { ToastProvider } from './components/Toast'
import { DisplayModeProvider } from './components/DisplayModeContext'
import { ThemeProvider, useTheme } from './components/ThemeProvider'
import { AppBackgroundProvider } from './components/AppBackgroundContext'
import { ImagePreviewOverlayProvider } from './components/ImagePreviewOverlayContext'
import { OverlayHistoryProvider } from './interaction/OverlayHistoryContext'
import { NavigationGuardProvider } from './interaction/NavigationGuard'
import { AvatarAutoCropBatchProvider } from './contexts/AvatarAutoCropBatchContext'
import { installDisableInputSpellcheck } from './installDisableInputSpellcheck'
import { ROUTE_PATH, ROUTE_SEGMENT } from './listView/routePaths'
import { facetListPath } from './listView/facetRoutes'
import { isFacetType, supportsFacetDetail, type FacetDetailKind } from './facet'
import { pendingCenterPath } from './listView/pendingRoutes'
import { SETTINGS_GROUPS, settingsPath } from './settings/settingsRoutes'
import {
  SettingsPluginDevOutlet,
  SettingsSectionOutlet
} from './settings/SettingsRouteOutlet'
import { AgentMetadataCollectorProvider } from './components/agentMetadata/AgentMetadataCollectorContext'
import { PlaylistImportProvider } from './components/playlistImport/PlaylistImportContext'
import SettingsLeaveGuard from './settings/SettingsLeaveGuard'

const SettingsPage = lazy(() => import('./pages/SettingsPage'))

function FacetDetailRoute({
  kind,
  children
}: {
  kind: FacetDetailKind
  children: JSX.Element
}): JSX.Element {
  const { type } = useParams()
  if (supportsFacetDetail(type, kind)) return children
  return <Navigate to={isFacetType(type) ? facetListPath(type) : ROUTE_PATH.home} replace />
}

function AppContent(): JSX.Element {
  const { privacyMode } = useTheme()
  const imagePreviewEnabled = !(
    privacyMode.privacyModeEnabled &&
    privacyMode.privacyModeScopes.includes('imagePreview')
  )
  return (
    <ToastProvider>
      <AvatarAutoCropBatchProvider>
        <PlaylistImportProvider>
          <AgentMetadataCollectorProvider>
          <DisplayModeProvider>
            <AppBackgroundProvider>
              <OverlayHistoryProvider>
              <NavigationGuardProvider>
              <ImagePreviewOverlayProvider previewEnabled={imagePreviewEnabled}>
                <PluginDevLeaveGuardProvider>
                  <SettingsLeaveGuard>
                  <Layout>
                  <ResetListStateOnReload />
                  <Routes>
                    <Route path={ROUTE_PATH.home} element={<HomeShell />}>
                      <Route index element={null} />
                      <Route path={ROUTE_SEGMENT.homeVideo} element={<DetailPage />}>
                        <Route path={ROUTE_SEGMENT.detailActress} element={<ActressDetailPage fromVideo />} />
                      </Route>
                    </Route>
                    <Route path={ROUTE_PATH.notes} element={<NotesShell />}>
                      <Route index element={null} />
                      <Route path={ROUTE_SEGMENT.notesVideo} element={<DetailPage />}>
                        <Route path={ROUTE_SEGMENT.detailActress} element={<ActressDetailPage fromVideo />} />
                      </Route>
                    </Route>
                    <Route path={ROUTE_PATH.search} element={<GlobalSearchShell />}>
                      <Route index element={null} />
                      <Route path={ROUTE_SEGMENT.searchVideo} element={<DetailPage />}>
                        <Route path={ROUTE_SEGMENT.detailActress} element={<ActressDetailPage fromVideo />} />
                      </Route>
                    </Route>
                    <Route path={ROUTE_PATH.mediaLibrary} element={<LibraryShell />}>
                      <Route index element={null} />
                      <Route path={ROUTE_SEGMENT.mediaLibraryVideo} element={<DetailPage />}>
                        <Route path={ROUTE_SEGMENT.detailActress} element={<ActressDetailPage fromVideo />} />
                      </Route>
                      <Route
                        path={ROUTE_SEGMENT.mediaLibrarySettings}
                        element={<MediaLibrarySettingsPage />}
                      />
                    </Route>
                    <Route
                      path={ROUTE_PATH.legacyLibrary}
                      element={<LegacyLibraryRedirect />}
                    />
                    <Route
                      path={ROUTE_PATH.libraryDetail}
                      element={<LegacyLibraryRedirect detail />}
                    />
                    <Route
                      path={ROUTE_PATH.libraryActressStack}
                      element={<LegacyLibraryRedirect detail />}
                    />
                    <Route path={ROUTE_PATH.actresses} element={<ActressShell />}>
                      <Route index element={null} />
                      <Route
                        path={ROUTE_SEGMENT.actressConflicts}
                        element={<Navigate to={pendingCenterPath({ type: 'actress' })} replace />}
                      />
                      <Route path={ROUTE_SEGMENT.actressDetail} element={<ActressDetailPage />}>
                        <Route path={ROUTE_SEGMENT.actressVideo} element={<DetailPage />}>
                          <Route
                            path={ROUTE_SEGMENT.detailActress}
                            element={<ActressDetailPage fromVideo />}
                          />
                        </Route>
                      </Route>
                    </Route>
                    <Route path={ROUTE_PATH.clipPlaylists} element={<ClipPlaylistsShell />}>
                      <Route index element={null} />
                      <Route path={ROUTE_SEGMENT.clipPlaylistDetail} element={<ClipPlaylistDetail />} />
                    </Route>
                    <Route path={ROUTE_PATH.playlists} element={<PlaylistShell />}>
                      <Route index element={null} />
                      <Route path={ROUTE_SEGMENT.playlistDetail} element={<PlaylistDetailPage />}>
                        <Route path={ROUTE_SEGMENT.playlistVideo} element={<DetailPage />}>
                          <Route
                            path={ROUTE_SEGMENT.detailActress}
                            element={<ActressDetailPage fromVideo />}
                          />
                        </Route>
                      </Route>
                    </Route>
                    <Route path={ROUTE_PATH.facetList} element={<FacetShell />}>
                      <Route index element={null} />
                      <Route
                        path={ROUTE_SEGMENT.organizationDetail}
                        element={
                          <FacetDetailRoute kind="organization">
                            <OrganizationDetailPage />
                          </FacetDetailRoute>
                        }
                      >
                        <Route path={ROUTE_SEGMENT.organizationVideo} element={<DetailPage />}>
                          <Route
                            path={ROUTE_SEGMENT.detailActress}
                            element={<ActressDetailPage fromVideo />}
                          />
                        </Route>
                      </Route>
                      <Route
                        path={ROUTE_SEGMENT.directorDetail}
                        element={
                          <FacetDetailRoute kind="director">
                            <DirectorDetailPage />
                          </FacetDetailRoute>
                        }
                      >
                        <Route path={ROUTE_SEGMENT.directorVideo} element={<DetailPage />}>
                          <Route
                            path={ROUTE_SEGMENT.detailActress}
                            element={<ActressDetailPage fromVideo />}
                          />
                        </Route>
                      </Route>
                      <Route
                        path={ROUTE_SEGMENT.seriesDetail}
                        element={
                          <FacetDetailRoute kind="series">
                            <SeriesDetailPage />
                          </FacetDetailRoute>
                        }
                      >
                        <Route path={ROUTE_SEGMENT.seriesVideo} element={<DetailPage />}>
                          <Route
                            path={ROUTE_SEGMENT.detailActress}
                            element={<ActressDetailPage fromVideo />}
                          />
                        </Route>
                      </Route>
                    </Route>
                    <Route path={ROUTE_PATH.settings} element={<Suspense fallback={<EmptyState loading />}><SettingsPage /></Suspense>}>
                      <Route index element={<Navigate to={settingsPath('overview')} replace />} />
                      {SETTINGS_GROUPS.flatMap((group) =>
                        group.tabs.map((tab) => (
                          <Route
                            key={`${group.id}:${tab.id}`}
                            path={`${group.id}/${tab.id}`}
                            element={<SettingsSectionOutlet />}
                          />
                        ))
                      )}
                      {/* Let SettingsPage canonicalize legacy links before the wildcard redirects to overview. */}
                      <Route path="library/recognition" element={<SettingsSectionOutlet />} />
                      <Route path="network/mode" element={<SettingsSectionOutlet />} />
                      <Route path="models/advanced" element={<SettingsSectionOutlet />} />
                      <Route path="plugin-dev" element={<SettingsPluginDevOutlet />} />
                      <Route
                        path="*"
                        element={<Navigate to={settingsPath('overview')} replace />}
                      />
                    </Route>
                    <Route path={ROUTE_PATH.pending} element={<PendingCenterShell />}>
                      <Route index element={null} />
                      <Route path={ROUTE_SEGMENT.detailActress} element={<ActressDetailPage />} />
                      <Route path={ROUTE_SEGMENT.pendingVideo} element={<DetailPage />}>
                        <Route path={ROUTE_SEGMENT.detailActress} element={<ActressDetailPage fromVideo />} />
                      </Route>
                    </Route>
                    <Route path={ROUTE_PATH.tasks} element={<TaskCenterPage />}>
                      <Route path={ROUTE_SEGMENT.noteTaskVideo} element={<DetailPage />}>
                        <Route path={ROUTE_SEGMENT.detailActress} element={<ActressDetailPage fromVideo />} />
                      </Route>
                      <Route path={ROUTE_SEGMENT.scanTaskVideo} element={<DetailPage />}>
                        <Route path={ROUTE_SEGMENT.detailActress} element={<ActressDetailPage fromVideo />} />
                      </Route>
                    </Route>
                    <Route path="*" element={<Navigate to={ROUTE_PATH.home} replace />} />
                  </Routes>
                  </Layout>
                  </SettingsLeaveGuard>
                </PluginDevLeaveGuardProvider>
              </ImagePreviewOverlayProvider>
              </NavigationGuardProvider>
              </OverlayHistoryProvider>
            </AppBackgroundProvider>
          </DisplayModeProvider>
          </AgentMetadataCollectorProvider>
        </PlaylistImportProvider>
      </AvatarAutoCropBatchProvider>
    </ToastProvider>
  )
}

export default function App(): JSX.Element {
  const { session } = useDesktopSession()
  useEffect(() => installDisableInputSpellcheck(), [])

  return (
    <ThemeProvider>
      <AppContent key={session.catalogId} />
    </ThemeProvider>
  )
}
