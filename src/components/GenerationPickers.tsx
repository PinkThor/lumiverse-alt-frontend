import { useEffect, useRef, useState } from 'preact/hooks'
import { appStore, effectivePersona, selectActiveConnection, selectActivePreset, selectChatPersona } from '../state/app'
import { useStore } from '../lib/store'
import { Avatar } from './Avatar'
import { PromptBehaviorModal } from './PromptBehaviorModal'
import { IconConnection, IconSliders, IconUser, IconX } from './Icons'

type PickerKind = 'persona' | 'connection' | 'preset'

export function GenerationPickers() {
  const persona = useStore(appStore, (s) => effectivePersona(s))
  const connections = useStore(appStore, (s) => s.connections)
  const personas = useStore(appStore, (s) => s.personas)
  const activeProfileId = useStore(appStore, (s) => s.activeProfileId)
  const activeLoomPresetId = useStore(appStore, (s) => s.activeLoomPresetId)
  const presetRegistry = useStore(appStore, (s) => s.presetRegistry)
  const activeChat = useStore(appStore, (s) => s.activeChat)
  const temporary = activeChat?.metadata?.temporary === true
  const noPreset = temporary && activeChat?.metadata?.no_preset === true
  const chatPersonaOverride =
    typeof activeChat?.metadata?.active_persona_id === 'string' ? activeChat.metadata.active_persona_id : null
  const pinnedConnection =
    typeof activeChat?.metadata?.connection_profile_id === 'string'
      ? activeChat.metadata.connection_profile_id
      : null
  const currentConnection =
    connections.find((c) => c.id === pinnedConnection) ??
    connections.find((c) => c.id === activeProfileId)
  const currentPreset = presetRegistry.find((p) => p.id === activeLoomPresetId)

  const [open, setOpen] = useState<PickerKind | null>(null)
  const [query, setQuery] = useState('')
  const [editorPresetId, setEditorPresetId] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    const onDown = (event: MouseEvent) => {
      if (!(event.target as Element | null)?.closest('.gen-pickers')) close(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close(true)
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    requestAnimationFrame(() => searchRef.current?.focus())
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  function close(restoreFocus = true) {
    setOpen(null)
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus())
  }

  function toggle(kind: PickerKind, event: MouseEvent) {
    triggerRef.current = event.currentTarget as HTMLButtonElement
    setOpen((previous) => (previous === kind ? null : kind))
  }

  const normalized = query.trim().toLowerCase()
  const filteredPersonas = normalized
    ? personas.filter((p) =>
        [p.name, p.title, p.description].some((value) => (value || '').toLowerCase().includes(normalized)),
      )
    : personas
  const filteredConnections = normalized
    ? connections.filter((c) =>
        [c.name, c.provider, c.model].some((value) => (value || '').toLowerCase().includes(normalized)),
      )
    : connections
  const filteredPresets = normalized
    ? presetRegistry.filter((p) => (p.name || '').toLowerCase().includes(normalized))
    : presetRegistry

  const title = open === 'persona' ? 'Persona' : open === 'connection' ? 'Connection' : 'Preset'

  return (
    <div class="gen-pickers">
      <button
        type="button"
        class="composer-action picker-trigger"
        onClick={(event) => toggle('persona', event)}
        disabled={temporary}
        aria-haspopup="dialog"
        aria-expanded={open === 'persona'}
        title={
          temporary
            ? 'Temporary chats do not use a persona'
            : `Persona: ${persona?.name || 'None'}`
        }
        aria-label={
          temporary
            ? 'Persona: temporary chats do not use a persona'
            : `Persona: ${persona?.name || 'None'}`
        }
      >
        <IconUser size={16} />
      </button>
      <button
        type="button"
        class="composer-action picker-trigger"
        onClick={(event) => toggle('connection', event)}
        aria-haspopup="dialog"
        aria-expanded={open === 'connection'}
        title={`Connection: ${currentConnection?.name || 'None'}`}
        aria-label={`Connection: ${currentConnection?.name || 'None'}`}
      >
        <IconConnection size={16} />
      </button>
      <button
        type="button"
        class="composer-action picker-trigger"
        onClick={(event) => toggle('preset', event)}
        aria-haspopup="dialog"
        aria-expanded={open === 'preset'}
        title={`Preset: ${noPreset ? 'No preset' : currentPreset?.name || 'None'}`}
        aria-label={`Preset: ${noPreset ? 'No preset' : currentPreset?.name || 'None'}`}
      >
        <IconSliders size={16} />
      </button>
      {open && (
        <div class="picker-pop" role="dialog" aria-label={`${title} picker`}>
          <div class="picker-head">
            <span class="picker-title">{title}</span>
            <button
              type="button"
              class="icon-btn small"
              onClick={() => close(true)}
              aria-label="Close picker"
            >
              <IconX size={14} />
            </button>
          </div>
          <input
            ref={searchRef}
            class="picker-search"
            type="search"
            placeholder={`Search ${title.toLowerCase()}…`}
            aria-label={`Search ${title.toLowerCase()}`}
            autoFocus
            value={query}
            onInput={(event) => setQuery((event.target as HTMLInputElement).value)}
          />
          <div class="picker-list">
            {open === 'persona' && (
              <>
                {temporary && (
                  <div class="picker-note">Temporary chats do not use a persona.</div>
                )}
                {!temporary && chatPersonaOverride && (
                  <button
                    type="button"
                    class="picker-row"
                    onClick={() => {
                      void selectChatPersona(null)
                      close(true)
                    }}
                  >
                    <span class="picker-row-main">
                      <span class="picker-row-name">Use my default persona</span>
                      <span class="picker-row-sub">Clears this chat's persona override</span>
                    </span>
                  </button>
                )}
                {filteredPersonas.map((item) => {
                  const current = persona?.id === item.id
                  return (
                    <button
                      type="button"
                      key={item.id}
                      class={`picker-row${current ? ' active' : ''}`}
                      aria-pressed={current}
                      onClick={() => {
                        void selectChatPersona(item.id)
                        close(true)
                      }}
                    >
                      <Avatar name={item.name} size={28} />
                      <span class="picker-row-main">
                        <span class="picker-row-name">{item.name}</span>
                        {item.title && <span class="picker-row-sub">{item.title}</span>}
                      </span>
                      {current && <span class="picker-check" aria-hidden="true">✓</span>}
                    </button>
                  )
                })}
                {filteredPersonas.length === 0 && <div class="picker-empty">No personas match.</div>}
              </>
            )}
            {open === 'connection' && (
              <>
                {pinnedConnection && (
                  <div class="picker-note">
                    This chat is pinned to {currentConnection?.name || 'a connection'}; the global default will not be used here.
                  </div>
                )}
                {filteredConnections.map((item) => {
                  const current = activeProfileId === item.id
                  return (
                    <button
                      type="button"
                      key={item.id}
                      class={`picker-row${current ? ' active' : ''}`}
                      aria-pressed={current}
                      onClick={() => {
                        void selectActiveConnection(item.id)
                        close(true)
                      }}
                    >
                      <span class="picker-row-main">
                        <span class="picker-row-name">{item.name}</span>
                        <span class="picker-row-sub">
                          {[item.provider, item.model].filter(Boolean).join(' / ')}
                        </span>
                      </span>
                      {current && <span class="picker-check" aria-hidden="true">✓</span>}
                    </button>
                  )
                })}
                {filteredConnections.length === 0 && <div class="picker-empty">No connections match.</div>}
              </>
            )}
            {open === 'preset' && (
              <>
                {filteredPresets.map((item) => {
                  const current = activeLoomPresetId === item.id
                  return (
                    <button
                      type="button"
                      key={item.id}
                      class={`picker-row${current ? ' active' : ''}`}
                      aria-pressed={current}
                      onClick={() => {
                        void selectActivePreset(item.id)
                        close(true)
                      }}
                    >
                      <span class="picker-row-main">
                        <span class="picker-row-name">{item.name}</span>
                        {item.provider && <span class="picker-row-sub">{item.provider}</span>}
                      </span>
                      {current && <span class="picker-check" aria-hidden="true">✓</span>}
                    </button>
                  )
                })}
                {filteredPresets.length === 0 && <div class="picker-empty">No presets match.</div>}
                <div class="picker-footer">
                  <button
                    type="button"
                    class="btn small"
                    disabled={!activeLoomPresetId}
                    onClick={() => {
                      if (!activeLoomPresetId) return
                      setEditorPresetId(activeLoomPresetId)
                      close(false)
                    }}
                  >
                    Prompt behavior…
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {editorPresetId && (
        <PromptBehaviorModal presetId={editorPresetId} onClose={() => setEditorPresetId(null)} />
      )}
    </div>
  )
}
