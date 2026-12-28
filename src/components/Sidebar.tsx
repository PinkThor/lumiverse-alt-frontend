import { useState } from 'preact/hooks'
import {
  appStore,
  characterAvatarUrl,
  closeChat,
  logout,
  newChat,
  openChat,
  selectCharacter,
  setSidebarTab,
  toggleSidebarCollapsed,
  toggleMobileSidebar,
} from '../state/app'
import { useStore } from '../lib/store'
import { Avatar } from './Avatar'
import { relTime } from '../lib/format'
import { GroupCreateModal } from './GroupModals'
import {
  IconPanelCollapse,
  IconPanelExpand,
  IconPlus,
  IconPower,
  IconSettings,
  IconUsers,
} from './Icons'

export function Sidebar() {
  const tab = useStore(appStore, (s) => s.sidebarTab)
  const recentChats = useStore(appStore, (s) => s.recentChats)
  const characters = useStore(appStore, (s) => s.characters)
  const charactersLoading = useStore(appStore, (s) => s.charactersLoading)
  const selectedCharacterId = useStore(appStore, (s) => s.selectedCharacterId)
  const activeChatId = useStore(appStore, (s) => s.activeChatId)
  const user = useStore(appStore, (s) => s.user)
  const wsStatus = useStore(appStore, (s) => s.wsStatus)
  const [query, setQuery] = useState('')
  const [groupCreateOpen, setGroupCreateOpen] = useState(false)
  const mobileOpen = useStore(appStore, (s) => s.mobileSidebarOpen)
  const collapsed = useStore(appStore, (s) => s.sidebarCollapsed)

  const q = query.trim().toLowerCase()
  const filteredChats = q
    ? recentChats.filter(
        (c) =>
          c.character_name?.toLowerCase().includes(q) ||
          c.name?.toLowerCase().includes(q) ||
          c.last_message_preview?.toLowerCase().includes(q),
      )
    : recentChats
  const filteredCharacters = q
    ? characters.filter(
        (c) =>
          c.name?.toLowerCase().includes(q) ||
          (c.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
          (c.preview_description ?? '').toLowerCase().includes(q),
      )
    : characters

  const selectedCharacter = selectedCharacterId
    ? characters.find((c) => c.id === selectedCharacterId)
    : null

  return (
    <aside class={`sidebar ${mobileOpen ? 'mobile-open' : ''} ${collapsed ? 'collapsed' : ''}`}>
      <div class="sidebar-collapsed">
        <button
          type="button"
          class="icon-btn sidebar-toggle"
          onClick={() => toggleSidebarCollapsed(false)}
          title="Expand sidebar"
          aria-label="Expand sidebar"
          aria-controls="sidebar-content"
          aria-expanded="false"
        >
          <IconPanelExpand size={17} />
        </button>
        <button
          type="button"
          class="brand-mark sidebar-home-mark"
          onClick={() => {
            closeChat()
            selectCharacter(null)
            toggleMobileSidebar(false)
          }}
          title="Home"
          aria-label="Home"
        >
          L
        </button>
      </div>
      <div class="sidebar-content" id="sidebar-content">
        <div class="sidebar-head">
          <button
            type="button"
            class="brand brand-btn"
            onClick={() => {
              closeChat()
              selectCharacter(null)
              toggleMobileSidebar(false)
            }}
            title="Home"
            aria-label="Home"
          >
            <span class="brand-mark">L</span>
            <span class="brand-name">Lumiverse</span>
          </button>
          <div class="sidebar-head-actions">
            <span
              class={`conn-dot conn-${wsStatus}`}
              role="img"
              title={wsStatus === 'open' ? 'Connected' : wsStatus === 'connecting' ? 'Connecting…' : 'Disconnected'}
              aria-label={wsStatus === 'open' ? 'Connection status: connected' : wsStatus === 'connecting' ? 'Connection status: connecting' : 'Connection status: disconnected'}
            />
            <button
              type="button"
              class="icon-btn sidebar-toggle"
              onClick={() => toggleSidebarCollapsed(true)}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              aria-controls="sidebar-content"
              aria-expanded="true"
            >
              <IconPanelCollapse size={17} />
            </button>
          </div>
        </div>

      <button
        class="btn new-chat-btn"
        onClick={() => {
          if (selectedCharacter) void newChat(selectedCharacter.id)
          else setSidebarTab('characters')
          toggleMobileSidebar(false)
        }}
      >
        <span aria-hidden="true">＋</span>
        {selectedCharacter ? `New chat with ${selectedCharacter.name}` : 'New chat'}
      </button>

      <button
        type="button"
        class="btn new-group-btn"
        onClick={() => setGroupCreateOpen(true)}
      >
        <IconUsers size={15} />
        New group
      </button>

      <div class="segmented" role="group" aria-label="Library view">
        <button
          type="button"
          aria-pressed={tab === 'chats'}
          class={tab === 'chats' ? 'active' : ''}
          onClick={() => setSidebarTab('chats')}
        >
          Chats
        </button>
        <button
          type="button"
          aria-pressed={tab === 'characters'}
          class={tab === 'characters' ? 'active' : ''}
          onClick={() => setSidebarTab('characters')}
        >
          Characters
        </button>
      </div>

      <input
        class="sidebar-search"
        type="search"
        placeholder={tab === 'chats' ? 'Search chats…' : 'Search characters…'}
        value={query}
        onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
        aria-label="Search"
      />

      <div class="sidebar-scroll">
        {tab === 'chats' && (
          <>
            {filteredChats.length === 0 && (
              <div class="sidebar-empty">{recentChats.length === 0 ? 'No chats yet.' : 'No matches.'}</div>
            )}
            {filteredChats.map((chat) => {
              const chatIsGroup = chat.metadata?.group === true
              const memberCount = Array.isArray(chat.metadata?.character_ids)
                ? chat.metadata.character_ids.length
                : null
              const chatName = chatIsGroup ? chat.name || 'Group chat' : chat.character_name || 'Chat'
              return (
                <button
                  key={chat.id}
                  data-chat-id={chat.id}
                  class={`chat-item ${chat.id === activeChatId ? 'active' : ''}`}
                  onClick={() => {
                    toggleMobileSidebar(false)
                    void openChat(chat.id).catch(() => undefined)
                  }}
                >
                  <Avatar
                    src={chatIsGroup ? null : characterAvatarUrl(chat)}
                    name={chatName}
                    size={38}
                  />
                  <span class="chat-item-main">
                    <span class="chat-item-name" title={chatName}>
                      {chatName}
                    </span>
                    <span
                      class="chat-item-sub"
                      title={chat.last_message_preview?.trim() || chat.name || 'Empty chat'}
                    >
                      {chatIsGroup && memberCount ? `${memberCount} members · ` : ''}
                      {chat.last_message_preview?.trim() || chat.name || 'Empty chat'}
                    </span>
                  </span>
                  <span class="chat-item-time">{relTime(chat.updated_at)}</span>
                </button>
              )
            })}
          </>
        )}

        {tab === 'characters' && (
          <>
            {charactersLoading && filteredCharacters.length === 0 && (
              <div class="sidebar-empty">Loading characters…</div>
            )}
            {!charactersLoading && filteredCharacters.length === 0 && (
              <div class="sidebar-empty">{characters.length === 0 ? 'No characters.' : 'No matches.'}</div>
            )}
            {filteredCharacters.map((character) => (
              <button
                key={character.id}
                class={`character-item ${character.id === selectedCharacterId ? 'active' : ''}`}
                onClick={() => {
                  selectCharacter(character.id)
                  closeChat()
                  toggleMobileSidebar(false)
                }}
              >
                <Avatar
                  src={character.image_id ? `/api/v1/images/${encodeURIComponent(character.image_id)}?size=sm` : null}
                  name={character.name}
                  size={38}
                />
                <span class="chat-item-main">
                  <span class="chat-item-name" title={character.name}>{character.name}</span>
                  <span
                    class="chat-item-sub"
                    title={(character.tags ?? []).slice(0, 3).join(' · ') || character.preview_description?.slice(0, 200) || ''}
                  >
                    {(character.tags ?? []).slice(0, 3).join(' · ') || character.preview_description?.slice(0, 48) || ''}
                  </span>
                </span>
              </button>
            ))}
          </>
        )}
      </div>

      <div class="sidebar-foot">
        <div class="user-chip">
          <Avatar name={user?.name ?? user?.username ?? 'U'} size={30} />
          <div class="user-meta">
            <span class="user-name">{user?.name ?? user?.username ?? 'User'}</span>
            <span class="user-role">{user?.role === 'owner' ? 'Owner' : user?.role || ''}</span>
          </div>
        </div>
        <div class="sidebar-foot-actions">
          <button
            class="icon-btn"
            title="Settings"
            aria-label="Settings"
            onClick={() => appStore.set({ settingsOpen: true })}
          >
            <IconSettings size={16} />
          </button>
          <button class="icon-btn" title="Sign out" aria-label="Sign out" onClick={() => void logout()}>
            <IconPower size={16} />
          </button>
        </div>
      </div>
        {groupCreateOpen && <GroupCreateModal onClose={() => setGroupCreateOpen(false)} />}
      </div>
    </aside>
  )
}
