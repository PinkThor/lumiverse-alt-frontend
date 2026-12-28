import { useState } from 'preact/hooks'
import { appStore, generateAsCharacter, removeGroupMember, toggleGroupMute } from '../state/app'
import { useStore } from '../lib/store'
import { harnessStore } from '../harness/store'
import { Avatar } from './Avatar'
import { GroupAddMemberModal } from './GroupModals'
import { IconPlus, IconVolume, IconVolumeX, IconX } from './Icons'

export function GroupMemberBar() {
  const chat = useStore(appStore, (s) => s.activeChat)
  const characters = useStore(appStore, (s) => s.activeCharacters)
  const streaming = useStore(appStore, (s) => s.streaming)
  const harnessActive = useStore(harnessStore, (s) => s.enabled && s.mode === 'harness')
  const [addOpen, setAddOpen] = useState(false)

  if (!chat || chat.metadata?.group !== true) return null
  const ids: string[] = Array.isArray(chat.metadata.character_ids)
    ? chat.metadata.character_ids.filter((id: unknown): id is string => typeof id === 'string')
    : []
  if (ids.length === 0) return null
  const muted = new Set<string>(
    Array.isArray(chat.metadata.muted_character_ids)
      ? chat.metadata.muted_character_ids.filter((id: unknown): id is string => typeof id === 'string')
      : [],
  )
  const byId = new Map(characters.map((character) => [character.id, character]))
  const busy = !!streaming

  return (
    <div class="group-member-bar" data-component="GroupMemberBar" aria-label="Group members">
      {ids.map((id) => {
        const character = byId.get(id)
        const name = character?.name || 'Character'
        const isMuted = muted.has(id)
        const active = streaming?.characterId === id
        const avatar = character
          ? character.image_id
            ? `/api/v1/images/${encodeURIComponent(character.image_id)}?size=sm`
            : character.avatar_path
              ? `/api/v1/characters/${encodeURIComponent(character.id)}/avatar`
              : null
          : null
        return (
          <span
            key={id}
            class={`group-member${active ? ' active' : ''}${isMuted ? ' muted' : ''}`}
          >
            <button
              type="button"
              class="group-member-main"
              disabled={busy || isMuted || harnessActive}
              onClick={() => void generateAsCharacter(id)}
              title={
                isMuted
                  ? `${name} is muted`
                  : harnessActive
                    ? 'Generating a reply is disabled in Harness mode. Switch to Normal mode to use normal generation.'
                    : busy
                      ? 'Wait for the current reply to finish'
                      : `Generate a reply as ${name}`
              }
              aria-label={`Generate a reply as ${name}`}
            >
              <Avatar src={avatar} name={name} size={26} />
              <span class="group-member-name">{name}</span>
            </button>
            <button
              type="button"
              class="group-member-action"
              onClick={() => void toggleGroupMute(chat.id, id, isMuted)}
              title={isMuted ? `Unmute ${name}` : `Mute ${name}`}
              aria-label={isMuted ? `Unmute ${name}` : `Mute ${name}`}
              aria-pressed={isMuted}
            >
              {isMuted ? <IconVolumeX size={13} /> : <IconVolume size={13} />}
            </button>
            {ids.length > 2 && (
              <button
                type="button"
                class="group-member-action group-member-remove"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`Remove ${name} from this group?`)) {
                    void removeGroupMember(chat.id, id)
                  }
                }}
                title={`Remove ${name}`}
                aria-label={`Remove ${name}`}
              >
                <IconX size={12} />
              </button>
            )}
          </span>
        )
      })}
      <button
        type="button"
        class="group-member-add"
        disabled={busy}
        onClick={() => setAddOpen(true)}
        title="Add group member"
        aria-label="Add group member"
      >
        <IconPlus size={14} />
      </button>
      {addOpen && (
        <GroupAddMemberModal chatId={chat.id} existingIds={ids} onClose={() => setAddOpen(false)} />
      )}
    </div>
  )
}
