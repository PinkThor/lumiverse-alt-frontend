import { useEffect, useRef, useState } from 'preact/hooks'
import { createPortal } from 'preact/compat'
import { appStore, addGroupMembers, createGroupChat } from '../state/app'
import { useStore } from '../lib/store'
import type { CharacterSummary } from '../state/app'
import { Avatar } from './Avatar'
import { IconX } from './Icons'

function useDialogFocus(onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const dialog = dialogRef.current
    const returnFocus = document.activeElement as HTMLElement | null
    const inertTargets = ['.main', '.sidebar', '.spindle-rail', '.spindle-drawer']
      .map((selector) => document.querySelector<HTMLElement>(selector))
      .filter((el): el is HTMLElement => !!el)
    for (const el of inertTargets) el.setAttribute('inert', '')
    const focusables = () => {
      if (!dialog) return [] as HTMLElement[]
      return Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null)
    }
    requestAnimationFrame(() => {
      const first = focusables()[0]
      ;(first ?? dialog)?.focus()
    })
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      for (const el of inertTargets) el.removeAttribute('inert')
      returnFocus?.focus?.()
    }
  }, [])
  return dialogRef
}

function CharacterPicker({
  characters,
  selected,
  onToggle,
}: {
  characters: CharacterSummary[]
  selected: string[]
  onToggle: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const normalized = query.trim().toLowerCase()
  const filtered = normalized
    ? characters.filter((character) =>
        [character.name, character.preview_description, ...(character.tags ?? [])].some((value) =>
          (value || '').toLowerCase().includes(normalized),
        ),
      )
    : characters
  return (
    <>
      <input
        class="group-pick-search"
        type="search"
        placeholder="Search characters…"
        aria-label="Search characters"
        value={query}
        onInput={(event) => setQuery((event.target as HTMLInputElement).value)}
        autoFocus
      />
      <div class="group-pick-list">
        {filtered.map((character) => {
          const checked = selected.includes(character.id)
          const order = checked ? selected.indexOf(character.id) + 1 : 0
          return (
            <label class={`group-pick-row${checked ? ' checked' : ''}`} key={character.id}>
              <input
                type="checkbox"
                checked={checked}
                onChange={() => onToggle(character.id)}
              />
              <Avatar
                src={
                  character.image_id
                    ? `/api/v1/images/${encodeURIComponent(character.image_id)}?size=sm`
                    : null
                }
                name={character.name}
                size={30}
              />
              <span class="group-pick-main">
                <span class="group-pick-name">{character.name}</span>
                <span class="group-pick-desc">
                  {(character.tags ?? []).slice(0, 3).join(' · ') ||
                    character.preview_description?.slice(0, 70) ||
                    ''}
                </span>
              </span>
              {checked && <span class="group-pick-order">{order}</span>}
            </label>
          )
        })}
        {filtered.length === 0 && <div class="picker-empty">No characters match.</div>}
      </div>
    </>
  )
}

function toggleId(previous: string[], id: string): string[] {
  return previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]
}

export function GroupCreateModal({ onClose }: { onClose: () => void }) {
  const characters = useStore(appStore, (s) => s.characters)
  const [selected, setSelected] = useState<string[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const dialogRef = useDialogFocus(onClose)

  async function create() {
    if (selected.length < 2 || busy) return
    setBusy(true)
    try {
      await createGroupChat(selected, name)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div
      class="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        class="modal-card group-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="group-create-title"
        ref={dialogRef}
        tabIndex={-1}
      >
        <header class="modal-head">
          <h2 id="group-create-title">New group chat</h2>
          <button class="icon-btn" onClick={onClose} aria-label="Close new group dialog">
            <IconX size={18} />
          </button>
        </header>
        <div class="modal-body group-modal-body">
          <p class="settings-hint">
            Pick at least two characters. The first one you select opens the scene with their greeting.
          </p>
          <label class="group-name-field">
            <span>Group name (optional)</span>
            <input
              type="text"
              value={name}
              placeholder="Group name"
              onInput={(event) => setName((event.target as HTMLInputElement).value)}
            />
          </label>
          <CharacterPicker
            characters={characters}
            selected={selected}
            onToggle={(id) => setSelected((previous) => toggleId(previous, id))}
          />
          <div class="modal-actions">
            <button type="button" class="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              class="btn primary"
              disabled={selected.length < 2 || busy}
              onClick={() => void create()}
            >
              {busy ? 'Creating…' : `Create group${selected.length ? ` (${selected.length})` : ''}`}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function GroupAddMemberModal({
  chatId,
  existingIds,
  onClose,
}: {
  chatId: string
  existingIds: string[]
  onClose: () => void
}) {
  const characters = useStore(appStore, (s) => s.characters)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const dialogRef = useDialogFocus(onClose)
  const candidates = characters.filter((character) => !existingIds.includes(character.id))

  async function add() {
    if (selected.length === 0 || busy) return
    setBusy(true)
    try {
      await addGroupMembers(chatId, selected)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div
      class="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        class="modal-card group-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="group-add-title"
        ref={dialogRef}
        tabIndex={-1}
      >
        <header class="modal-head">
          <h2 id="group-add-title">Add group members</h2>
          <button class="icon-btn" onClick={onClose} aria-label="Close add member dialog">
            <IconX size={18} />
          </button>
        </header>
        <div class="modal-body group-modal-body">
          {candidates.length === 0 ? (
            <div class="muted-note">Every character is already in this group.</div>
          ) : (
            <CharacterPicker
              characters={candidates}
              selected={selected}
              onToggle={(id) => setSelected((previous) => toggleId(previous, id))}
            />
          )}
          <div class="modal-actions">
            <button type="button" class="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              class="btn primary"
              disabled={selected.length === 0 || busy}
              onClick={() => void add()}
            >
              {busy ? 'Adding…' : `Add selected${selected.length ? ` (${selected.length})` : ''}`}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
