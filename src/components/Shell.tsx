import { appStore, toggleMobileSidebar } from '../state/app'
import { useStore } from '../lib/store'
import { Sidebar } from './Sidebar'
import { MainView } from './MainView'
import { Toasts } from './Toasts'
import { SettingsModal } from './SettingsModal'
import { SpindleLayer } from '../spindle/SpindleLayer'
import { SpatialMapPane } from './SpatialMapPane'

export function Shell() {
  const settingsOpen = useStore(appStore, (s) => s.settingsOpen)
  const drawerOpen = useStore(appStore, (s) => s.drawerOpen)
  const mapOpen = useStore(appStore, (s) => s.mapOpen)
  const activeChatId = useStore(appStore, (s) => s.activeChatId)
  const mobileSidebarOpen = useStore(appStore, (s) => s.mobileSidebarOpen)
  return (
    <div
      class="shell"
      data-drawer-open={drawerOpen ? 'true' : 'false'}
      data-map-open={mapOpen && activeChatId ? 'true' : 'false'}
    >
      <Sidebar />
      {mobileSidebarOpen && <div class="sidebar-backdrop" onClick={() => toggleMobileSidebar(false)} />}
      <MainView />
      {mapOpen && activeChatId && <SpatialMapPane />}
      <SpindleLayer />
      {settingsOpen && <SettingsModal />}
      <Toasts />
    </div>
  )
}
