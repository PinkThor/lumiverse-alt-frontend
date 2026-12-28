import { useEffect } from 'preact/hooks'
import { appStore, boot } from './state/app'
import { useStore } from './lib/store'
import { Login } from './components/Login'
import { Shell } from './components/Shell'

export function App() {
  const phase = useStore(appStore, (s) => s.phase)

  useEffect(() => {
    void boot()
    const onUnauthorized = () => {
      if (appStore.get().phase === 'ready') {
        appStore.set({ phase: 'login', bootError: 'Your session expired. Sign in again.' })
      }
    }
    window.addEventListener('lv:unauthorized', onUnauthorized)
    return () => window.removeEventListener('lv:unauthorized', onUnauthorized)
  }, [])

  if (phase === 'booting') {
    return (
      <div class="boot-screen">
        <span class="brand-mark">L</span>
        <span>Loading Lumiverse…</span>
      </div>
    )
  }
  if (phase === 'login') return <Login />
  return <Shell />
}
