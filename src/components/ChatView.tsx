import { useEffect } from 'preact/hooks'
import { useStore } from '../lib/store'
import {
  appStore,
  characterAvatarUrl,
  closeChat,
  deleteActiveChat,
  regenerateMessage,
  renameActiveChat,
  setSpatialMapOpen,
  setThemeMode,
  stopGeneration,
  toast,
  toggleMobileSidebar,
} from '../state/app'
import { isSpatialMapTab, spindleUi } from '../spindle/state'
import { activeHarnessTurn, harnessStore, isHarnessActive, stopActiveHarnessTurn } from '../harness/store'
import { isActiveState } from '../harness/protocol'
import { Avatar } from './Avatar'
import { MessageList } from './MessageList'
import { Composer } from './Composer'
import { HarnessTurnPanel } from './HarnessTurnPanel'
import { IconBack, IconMap, IconMenu, IconMoon, IconPencil, IconSun, IconTrash } from './Icons'

export function ChatView() {
  const chat = useStore(appStore, (s) => s.activeChat)
  const characters = useStore(appStore, (s) => s.activeCharacters)
  const themeMode = useStore(appStore, (s) => {
    const local = localStorage.getItem('lv.themeMode')
    return local === 'light' || local === 'dark' ? local : s.startup.theme?.mode ?? 'dark'
  })
  const mapTabAvailable = useStore(spindleUi, (s) => s.drawerTabs.some(isSpatialMapTab))
  const mapOpen = useStore(appStore, (s) => s.mapOpen)
  const isGroup = chat?.metadata?.group === true
  const isTemporary = chat?.metadata?.temporary === true
  const noPreset = isTemporary && chat?.metadata?.no_preset === true
  const groupIds: string[] = Array.isArray(chat?.metadata?.character_ids)
    ? chat.metadata.character_ids.filter((id: unknown): id is string => typeof id === 'string')
    : []
  const character = isGroup
    ? characters.find((item) => item.id === chat?.character_id) ?? characters[0]
    : characters[0]
  const title = isGroup
    ? chat?.name || characters.map((item) => item.name).join(', ') || 'Group chat'
    : character?.name || chat?.name || 'Chat'
  const subtitle = isGroup
    ? `${groupIds.length || characters.length} member${(groupIds.length || characters.length) === 1 ? '' : 's'}`
    : isTemporary
      ? `Temporary chat${noPreset ? ' · no preset' : ''}`
      : chat?.name || 'Conversation'

  // Keyboard map for navigation: Escape stops a generation and the scroll keys
  // move the transcript. Plain ArrowLeft/ArrowRight deliberately do nothing;
  // arrow keys are too easy to hit while reading, and each swipe is an
  // explicit click on the message controls. Only the deliberate
  // Ctrl/Cmd+ArrowRight chord requests a background swipe (when the host's
  // swipe-gestures setting is enabled).
  useEffect(() => {
    let scrollRaf = 0
    let scrollTarget: number | null = null
    const cancelScrollAnimation = () => {
      if (scrollRaf) cancelAnimationFrame(scrollRaf)
      scrollRaf = 0
      scrollTarget = null
    }
    const animateScroll = (el: HTMLElement, requested: number) => {
      const max = Math.max(0, el.scrollHeight - el.clientHeight)
      const target = Math.min(max, Math.max(0, Math.round(requested)))
      if ((window as any).__lvRealReducedMotion === true) {
        cancelScrollAnimation()
        el.scrollTop = target
        return
      }
      const start = el.scrollTop
      if (Math.abs(target - start) < 1) {
        cancelScrollAnimation()
        return
      }
      cancelScrollAnimation()
      scrollTarget = target
      const started = performance.now()
      const duration = 190
      const frame = (now: number) => {
        const progress = Math.min(1, (now - started) / duration)
        const eased = 1 - Math.pow(1 - progress, 3)
        el.scrollTop = start + (target - start) * eased
        if (progress < 1) {
          scrollRaf = requestAnimationFrame(frame)
        } else {
          scrollRaf = 0
          scrollTarget = null
        }
      }
      scrollRaf = requestAnimationFrame(frame)
    }
    const onManualScroll = () => cancelScrollAnimation()
    window.addEventListener('wheel', onManualScroll, { passive: true })
    window.addEventListener('touchstart', onManualScroll, { passive: true })

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (target?.closest('[role="dialog"], .spindle-drawer')) return
      const state = appStore.get()
      // Ctrl/Cmd+ArrowRight: generate a swipe in the background for the tail reply.
      if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowRight' && !e.altKey && !e.shiftKey) {
        if (state.startup.swipeGesturesEnabled === false) return
        if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
        if ((window.getSelection()?.toString() ?? '').length > 0) return
        if (!state.activeChatId || state.streaming) return
        if (isHarnessActive(harnessStore.get())) {
          toast('info', 'Swipe generation is disabled in Harness mode. Switch to Normal mode to use normal generation.')
          return
        }
        const messages = state.messages
        const tail = messages[messages.length - 1]
        if (!tail || tail.is_user) return
        if (tail.swipe_id < (tail.swipes?.length ?? 1) - 1) return
        e.preventDefault()
        void regenerateMessage(tail.id, { background: true })
        return
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return
      if (e.key === 'Escape') {
        if (isHarnessActive(harnessStore.get())) {
          const turn = activeHarnessTurn()
          if (turn?.view && isActiveState(turn.view.state)) {
            e.preventDefault()
            stopActiveHarnessTurn()
            return
          }
        }
        if (!state.streaming) return
        e.preventDefault()
        void stopGeneration()
        return
      }
      const scroller = document.getElementById('message-scroller')
      if (
        scroller &&
        ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)
      ) {
        if (e.shiftKey) return
        if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
        e.preventDefault()
        const page = Math.max(120, Math.round(scroller.clientHeight * 0.85))
        const step = e.key === 'PageUp' || e.key === 'PageDown' ? page : Math.max(64, Math.round(scroller.clientHeight * 0.12))
        const base = scrollTarget ?? scroller.scrollTop
        let next = base
        if (e.key === 'ArrowUp') next = base - step
        else if (e.key === 'ArrowDown') next = base + step
        else if (e.key === 'PageUp') next = base - page
        else if (e.key === 'PageDown') next = base + page
        else if (e.key === 'Home') next = 0
        else if (e.key === 'End') next = scroller.scrollHeight
        animateScroll(scroller, next)
        return
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('wheel', onManualScroll)
      window.removeEventListener('touchstart', onManualScroll)
      cancelScrollAnimation()
    }
  }, [])
  const avatar = character ? characterAvatarUrl(character) : null

  return (
    <section class="chat-view" data-component="ChatView">
      <header class="chat-header" data-component="ChatHeader">
        <button class="icon-btn mobile-menu-btn" onClick={() => toggleMobileSidebar()} title="Chats" aria-label="Open navigation">
          <IconMenu size={18} />
        </button>
        <button class="icon-btn back-btn" onClick={closeChat} title="Home" aria-label="Back to home">
          <IconBack size={18} />
        </button>
        <Avatar src={avatar} name={character?.name || 'Chat'} size={32} />
        <div class="chat-title-wrap">
          <span class="chat-title-row">
            <span class="chat-title" title={title}>{title}</span>
            {isGroup && <span class="chat-mode-chip">Group</span>}
            {isTemporary && <span class="chat-mode-chip">Temporary</span>}
          </span>
          <span class="chat-sub" title={subtitle}>{subtitle}</span>
        </div>
        <span data-spindle-mount="chat_header_left" data-spindle-scope="chat" style="display:contents" />
        <span data-spindle-mount="chat_header_center" data-spindle-scope="chat" style="display:contents" />
        <span data-spindle-mount="chat_header_right" data-spindle-scope="chat" style="display:contents" />
        <div class="chat-header-actions">
          <button
            type="button"
            class={`map-toggle-btn${mapOpen ? ' is-active' : ''}`}
            aria-label="Map"
            aria-pressed={mapOpen}
            aria-controls="spatial-map-pane"
            disabled={!mapTabAvailable}
            title={
              mapTabAvailable
                ? mapOpen
                  ? 'Hide the Spatial Map'
                  : 'Open the Spatial Map for this chat'
                : 'Spatial Map is loading'
            }
            onClick={() => setSpatialMapOpen(!mapOpen)}
          >
            <IconMap size={16} />
            <span class="map-toggle-label">Map</span>
          </button>
          <span class="chat-header-divider" aria-hidden="true" />
          <button
            class="icon-btn"
            title="Rename chat"
            aria-label="Rename chat"
            onClick={() => {
              const current = appStore.get().activeChat?.name ?? ''
              const next = window.prompt('Chat name', current)
              if (next != null && next.trim() && next.trim() !== current) void renameActiveChat(next.trim())
            }}
          >
            <IconPencil size={16} />
          </button>
          <button
            class="icon-btn"
            title="Delete chat"
            aria-label="Delete chat"
            onClick={() => {
              if (window.confirm('Delete this chat and all of its messages?')) void deleteActiveChat()
            }}
          >
            <IconTrash size={16} />
          </button>
          <button
            class="icon-btn"
            title="Toggle theme"
            aria-label="Toggle theme"
            onClick={() => setThemeMode(themeMode === 'dark' ? 'light' : 'dark')}
          >
            {themeMode === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
          </button>
        </div>
      </header>
      <span data-spindle-mount="chat_top_dock" data-spindle-scope="chat" style="display:contents" />
      <div class="chat-column chatColumn">
        <MessageList />
      </div>
      <span data-spindle-mount="chat_bottom_dock" data-spindle-scope="chat" style="display:contents" />
      <HarnessTurnPanel />
      <Composer />
    </section>
  )
}
