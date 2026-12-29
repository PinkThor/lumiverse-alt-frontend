import { useEffect, useRef, useState } from 'preact/hooks'
import { api_ } from '../api/app'
import {
  appStore,
  characterAvatarUrl,
  newChat,
  newTemporaryChat,
  openChat,
  selectCharacter,
  toggleMobileSidebar,
} from '../state/app'
import { useStore } from '../lib/store'
import { Avatar } from './Avatar'
import { relTime } from '../lib/format'
import { IconBack, IconEyeOff, IconFlask, IconMenu } from './Icons'

const CARD_BLUR_KEY = 'lv.cardBlur'
const HIDDEN_CHATS_KEY = 'lv.hiddenLandingChats'
const HIDDEN_CHARACTERS_KEY = 'lv.hiddenLandingCharacters'

function storedCardBlur(): boolean {
  try {
    return localStorage.getItem(CARD_BLUR_KEY) !== 'off'
  } catch {
    return true
  }
}

function storedHiddenIds(key: string): string[] {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

function persistHiddenIds(key: string, ids: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(ids))
  } catch {
    /* ignore */
  }
}

function HiddenCardsMenu(props: {
  chats: Array<{ id: string; name: string }>
  characters: Array<{ id: string; name: string }>
  onRestoreChat: (id: string) => void
  onRestoreCharacter: (id: string) => void
  onRestoreAll: () => void
}) {
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        wrapperRef.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  const count = props.chats.length + props.characters.length
  return (
    <div class="hidden-menu" ref={wrapperRef}>
      <button
        type="button"
        class="landing-chip landing-chip-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((previous) => !previous)}
        title="Hidden cards"
      >
        Hidden{count > 0 ? ` (${count})` : ''}
      </button>
      {open && (
        <div class="hidden-menu-pop" role="dialog" aria-label="Hidden landing cards">
          {count === 0 && <p class="hidden-menu-empty">No hidden cards.</p>}
          {props.chats.length > 0 && (
            <>
              <p class="hidden-menu-title">Chats</p>
              {props.chats.map((chat) => (
                <div class="hidden-menu-row" key={chat.id}>
                  <span title={chat.name}>{chat.name}</span>
                  <button type="button" class="btn small" onClick={() => props.onRestoreChat(chat.id)}>
                    Show
                  </button>
                </div>
              ))}
            </>
          )}
          {props.characters.length > 0 && (
            <>
              <p class="hidden-menu-title">Characters</p>
              {props.characters.map((character) => (
                <div class="hidden-menu-row" key={character.id}>
                  <span title={character.name}>{character.name}</span>
                  <button type="button" class="btn small" onClick={() => props.onRestoreCharacter(character.id)}>
                    Show
                  </button>
                </div>
              ))}
            </>
          )}
          {count > 0 && (
            <button type="button" class="btn small" onClick={props.onRestoreAll}>
              Show all
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function TemporaryChatMenu() {
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        wrapperRef.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    requestAnimationFrame(() => firstRef.current?.focus())
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  function start(noPreset: boolean) {
    setOpen(false)
    void newTemporaryChat(noPreset)
  }

  return (
    <div class="temp-menu" ref={wrapperRef}>
      <button
        type="button"
        class="temp-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((previous) => !previous)}
        title="Temporary chat"
        aria-label="Temporary chat"
      >
        <IconFlask size={14} />
        <span class="temp-label">Temporary chat</span>
      </button>
      {open && (
        <div class="temp-menu-pop" role="dialog" aria-label="Start a temporary chat">
          <button type="button" ref={firstRef} onClick={() => start(false)}>
            With current preset
          </button>
          <button type="button" onClick={() => start(true)}>
            No preset
          </button>
          <p class="temp-menu-note">Temporary chats are deleted when you return home.</p>
        </div>
      )}
    </div>
  )
}

function artUrl(item: {
  character_id: string
  character_image_id: string | null
  character_avatar_path: string | null
}): string | null {
  const base = characterAvatarUrl(item)
  if (!base) return null
  if (base.includes('?size=')) return base.replace('?size=sm', '?size=lg')
  return `${base}?size=lg`
}

function HomeLanding() {
  const recentGrouped = useStore(appStore, (s) => s.recentGrouped)
  const characters = useStore(appStore, (s) => s.characters)
  const user = useStore(appStore, (s) => s.user)
  const [cardBlur, setCardBlur] = useState(storedCardBlur)
  const [hiddenChats, setHiddenChats] = useState<string[]>(() => storedHiddenIds(HIDDEN_CHATS_KEY))
  const [hiddenCharacters, setHiddenCharacters] = useState<string[]>(() => storedHiddenIds(HIDDEN_CHARACTERS_KEY))

  function toggleCardBlur() {
    setCardBlur((previous) => {
      const next = !previous
      try {
        localStorage.setItem(CARD_BLUR_KEY, next ? 'on' : 'off')
      } catch {
        /* ignore */
      }
      return next
    })
  }

  function hideChat(id: string) {
    setHiddenChats((previous) => {
      if (previous.includes(id)) return previous
      const next = [...previous, id]
      persistHiddenIds(HIDDEN_CHATS_KEY, next)
      return next
    })
  }

  function hideCharacter(id: string) {
    setHiddenCharacters((previous) => {
      if (previous.includes(id)) return previous
      const next = [...previous, id]
      persistHiddenIds(HIDDEN_CHARACTERS_KEY, next)
      return next
    })
  }

  function restoreChat(id: string) {
    setHiddenChats((previous) => {
      const next = previous.filter((item) => item !== id)
      persistHiddenIds(HIDDEN_CHATS_KEY, next)
      return next
    })
  }

  function restoreCharacter(id: string) {
    setHiddenCharacters((previous) => {
      const next = previous.filter((item) => item !== id)
      persistHiddenIds(HIDDEN_CHARACTERS_KEY, next)
      return next
    })
  }

  function restoreAll() {
    setHiddenChats([])
    setHiddenCharacters([])
    persistHiddenIds(HIDDEN_CHATS_KEY, [])
    persistHiddenIds(HIDDEN_CHARACTERS_KEY, [])
  }

  const visibleRecent = recentGrouped
    .filter((item) => !hiddenChats.includes(item.latest_chat_id))
    .slice(0, 6)
  const visibleCharacters = characters
    .filter((character) => !hiddenCharacters.includes(character.id))
    .slice(0, 12)
  const hiddenChatRows = hiddenChats.map((id) => {
    const item = recentGrouped.find((entry) => entry.latest_chat_id === id)
    const name = item
      ? item.is_group
        ? item.group_name || item.latest_chat_name || item.character_name || 'Group chat'
        : item.character_name
      : 'Hidden chat'
    return { id, name }
  })
  const hiddenCharacterRows = hiddenCharacters.map((id) => ({
    id,
    name: characters.find((character) => character.id === id)?.name ?? 'Hidden character',
  }))

  return (
    <div class="landing" data-card-blur={cardBlur ? 'on' : 'off'}>
      <div class="landing-inner">
        <header class="landing-head">
          <button
            class="icon-btn mobile-menu-btn"
            onClick={() => toggleMobileSidebar()}
            title="Chats"
            aria-label="Open navigation"
          >
            <IconMenu size={18} />
          </button>
          <div class="landing-hero">
            <span class="landing-mark" aria-hidden="true">
              L
            </span>
            <div>
              <h1>Lumiverse</h1>
              <button
                type="button"
                class="landing-sub landing-sub-btn"
                onClick={() => {
                  if (recentGrouped[0]) void openChat(recentGrouped[0].latest_chat_id).catch(() => undefined)
                  else appStore.set({ sidebarTab: 'characters' })
                }}
              >
                Continue your story
              </button>
            </div>
          </div>
          <div class="landing-head-actions">
            <TemporaryChatMenu />
            <button
              type="button"
              class="landing-chip landing-chip-btn"
              aria-pressed={cardBlur}
              onClick={toggleCardBlur}
              title="Toggle card background blur"
            >
              Card blur: {cardBlur ? 'On' : 'Off'}
            </button>
            <HiddenCardsMenu
              chats={hiddenChatRows}
              characters={hiddenCharacterRows}
              onRestoreChat={restoreChat}
              onRestoreCharacter={restoreCharacter}
              onRestoreAll={restoreAll}
            />
            <span class="landing-chip">Efficiency renderer</span>
            {user?.name && <span class="landing-chip landing-chip-user">{user.name}</span>}
          </div>
        </header>
        <div data-spindle-mount="landing_hero" data-spindle-scope="landing" />

        <section class="landing-section">
          <h2>Continue</h2>
          {visibleRecent.length === 0 && (
            <div class="landing-empty">
              <p class="landing-empty-title">No recent chats</p>
              <p class="landing-empty-sub">Start a conversation with a character to begin</p>
            </div>
          )}
            <div class="recent-grid art-grid">
              {visibleRecent.map((item) => {
                const art = artUrl(item)
                const name = item.is_group
                  ? item.group_name || item.latest_chat_name || item.character_name || 'Group chat'
                  : item.character_name
                return (
                  <div class="art-card-wrap" key={item.latest_chat_id}>
                    <button
                      class="art-card"
                      style={{ '--art-accent': 'var(--accent)' }}
                      onClick={() => void openChat(item.latest_chat_id).catch(() => undefined)}
                    >
                      {art ? (
                        <span class="art-card-bg" style={{ backgroundImage: `url("${art}")` }} aria-hidden="true" />
                      ) : (
                        <span class="art-card-letter" aria-hidden="true">
                          {name.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <span class="art-card-scrim" aria-hidden="true" />
                      <span class="art-card-body">
                        <span class="art-card-name" title={name}>{name}</span>
                        <span class="art-card-meta">
                          <span>{relTime(item.updated_at)}</span>
                          {item.chat_count > 1 && (
                            <span class="art-card-count" title={`${item.chat_count} chats`}>
                              {item.chat_count}
                            </span>
                          )}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      class="art-card-hide"
                      title="Hide from landing"
                      aria-label={`Hide ${name} from landing`}
                      onClick={() => hideChat(item.latest_chat_id)}
                    >
                      <IconEyeOff size={14} />
                    </button>
                  </div>
                )
              })}
            </div>
        </section>

        <section class="landing-section">
          <h2>Characters</h2>
          <div class="character-grid">
            {visibleCharacters.map((character) => {
              const art = character.image_id
                ? `/api/v1/images/${encodeURIComponent(character.image_id)}?size=lg`
                : null
              return (
                <div class="art-card-wrap" key={character.id}>
                  <button
                    class="character-card art-card character-tile"
                    onClick={() => {
                      appStore.set({ sidebarTab: 'characters' })
                      selectCharacter(character.id)
                    }}
                  >
                    {art ? (
                      <span class="art-card-bg" style={{ backgroundImage: `url("${art}")` }} aria-hidden="true" />
                    ) : (
                      <span class="art-card-letter" aria-hidden="true">
                        {character.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <span class="art-card-scrim" aria-hidden="true" />
                    <span class="art-card-body">
                      <span class="art-card-name" title={character.name}>{character.name}</span>
                      <span class="character-card-desc" title={character.preview_description?.slice(0, 200) || ''}>
                        {character.preview_description?.slice(0, 70) || ' '}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    class="art-card-hide"
                    title="Hide from landing"
                    aria-label={`Hide ${character.name} from landing`}
                    onClick={() => hideCharacter(character.id)}
                  >
                    <IconEyeOff size={14} />
                  </button>
                </div>
              )
            })}
          </div>
          {characters.length === 0 && <div class="muted-note">No characters found.</div>}
        </section>
      </div>
    </div>
  )
}

function CharacterDetail() {
  const selectedCharacterId = useStore(appStore, (s) => s.selectedCharacterId)
  const characters = useStore(appStore, (s) => s.characters)
  const chats = useStore(appStore, (s) => s.characterChats)
  const loading = useStore(appStore, (s) => s.characterChatsLoading)
  const character = characters.find((c) => c.id === selectedCharacterId)
  if (!character) return <HomeLanding />
  const avatar = character.image_id
    ? `/api/v1/images/${encodeURIComponent(character.image_id)}?size=lg`
    : null
  return (
    <div class="landing">
      <div class="landing-inner">
        <button class="link-btn link-btn-icon" onClick={() => selectCharacter(null)}>
          <IconBack size={15} /> All characters
        </button>
        <div class="character-detail">
          <Avatar src={avatar} name={character.name} size={104} className="character-detail-avatar" />
          <div class="character-detail-main">
            <h1>{character.name}</h1>
            <div class="tag-row">
              {(character.tags ?? []).slice(0, 8).map((tag) => (
                <span key={tag} class="tag">
                  {tag}
                </span>
              ))}
            </div>
            <p class="character-detail-desc">
              {character.description || character.preview_description || 'No description.'}
            </p>
            <div class="row gap-8">
              <button class="btn primary" onClick={() => void newChat(character.id)}>
                New chat
              </button>
              {chats[0] && (
                <button class="btn" onClick={() => void openChat(chats[0].id).catch(() => undefined)}>
                  Continue latest
                </button>
              )}
            </div>
          </div>
        </div>
        <section class="landing-section">
          <h2>Chats with {character.name}</h2>
          {loading && <div class="muted-note">Loading chats…</div>}
          {!loading && chats.length === 0 && <div class="muted-note">No chats yet.</div>}
          <div class="character-chat-list">
            {chats.map((chat) => (
              <button key={chat.id} class="character-chat-row" onClick={() => void openChat(chat.id).catch(() => undefined)}>
                <span class="character-chat-name">{chat.name}</span>
                <span class="character-chat-meta">
                  {chat.message_count != null ? `${chat.message_count} messages` : ''}
                  {chat.updated_at ? ` · ${relTime(chat.updated_at)}` : ''}
                </span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}

export function Landing() {
  const selected = useStore(appStore, (s) => s.selectedCharacterId)
  // The original sweeps leftover temporary chats when the landing mounts.
  // Landing unmounts as soon as a chat opens, so a just-created temp chat is
  // not swept by this timer.
  useEffect(() => {
    const timer = setTimeout(() => {
      void api_.deleteTemporaryChats().catch(() => undefined)
    }, 1800)
    return () => clearTimeout(timer)
  }, [])
  return selected ? <CharacterDetail /> : <HomeLanding />
}
