import { appStore } from '../state/app'
import { useStore } from '../lib/store'
import { Landing } from './Landing'
import { ChatView } from './ChatView'

export function MainView() {
  const activeChatId = useStore(appStore, (s) => s.activeChatId)
  return <main class="main">{activeChatId ? <ChatView /> : <Landing />}</main>
}
