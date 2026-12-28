import { api, apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../lib/http'
import type {
  BootstrapResponse,
  Character,
  Chat,
  ConnectionProfile,
  GenerationBreakdown,
  GroupedRecentChat,
  ImageAsset,
  Message,
  MessageAttachment,
  OpenChatResponse,
  Paginated,
  Persona,
  Preset,
  PresetRegistryRow,
  RecentChat,
  User,
} from '../lib/types'

export interface SendMessageInput {
  is_user: boolean
  name: string
  content: string
  extra?: Record<string, unknown>
}

export interface GenerateInput {
  chat_id: string
  connection_id?: string
  persona_id?: string
  preset_id?: string
  generation_type?: string
  message_id?: string
  [key: string]: unknown
}

export const api_ = {
  me: () => apiGet<User>('/users/me'),

  bootstrap: () => apiGet<BootstrapResponse>('/bootstrap'),

  listCharacters: (params: { limit?: number; offset?: number; search?: string; sort?: string } = {}) => {
    const q = new URLSearchParams()
    if (params.limit != null) q.set('limit', String(params.limit))
    if (params.offset != null) q.set('offset', String(params.offset))
    if (params.search) q.set('search', params.search)
    if (params.sort) q.set('sort', params.sort)
    const qs = q.toString()
    return apiGet<Paginated<Character>>(`/characters${qs ? `?${qs}` : ''}`)
  },

  getCharacter: (id: string) => apiGet<Character>(`/characters/${encodeURIComponent(id)}`),

  listPersonas: (limit = 200) => apiGet<Paginated<Persona>>(`/personas?limit=${limit}`),

  listConnections: (limit = 200) => apiGet<Paginated<ConnectionProfile>>(`/connections?limit=${limit}`),

  characterPreview: (id: string) => apiGet<any>(`/characters/${encodeURIComponent(id)}/homepage-preview`),

  recentChats: (limit = 60) => apiGet<Paginated<RecentChat>>(`/chats/recent?limit=${limit}`),

  recentGrouped: (limit = 18) =>
    apiGet<Paginated<GroupedRecentChat>>(`/chats/recent-grouped?limit=${limit}`),

  characterChats: (characterId: string) =>
    apiGet<any[]>(`/chats/character-chats/${encodeURIComponent(characterId)}`),

  openChat: (chatId: string, limit = 60) =>
    apiGet<OpenChatResponse>(`/chats/${encodeURIComponent(chatId)}/open?limit=${limit}`),

  messages: (chatId: string, params: { limit?: number; offset?: number; tail?: boolean } = {}) => {
    const q = new URLSearchParams()
    if (params.limit != null) q.set('limit', String(params.limit))
    if (params.offset != null) q.set('offset', String(params.offset))
    if (params.tail) q.set('tail', 'true')
    const qs = q.toString()
    return apiGet<Paginated<Message>>(`/chats/${encodeURIComponent(chatId)}/messages${qs ? `?${qs}` : ''}`)
  },

  messagesBefore: (
    chatId: string,
    boundary: { index: number; id: string },
    limit = 40,
  ) =>
    apiGet<{ data: Message[]; has_more: boolean; limit: number }>(
      `/chats/${encodeURIComponent(chatId)}/messages?beforeIndex=${boundary.index}&beforeId=${encodeURIComponent(boundary.id)}&limit=${limit}`,
    ),

  createChat: (characterId: string, name?: string, greetingIndex?: number) =>
    apiPost<Chat>('/chats', {
      character_id: characterId,
      ...(name ? { name } : {}),
      ...(greetingIndex != null ? { greeting_index: greetingIndex } : {}),
    }),

  createTemporaryChat: (noPreset?: boolean) =>
    apiPost<Chat>('/chats/temporary', noPreset ? { no_preset: true } : {}),

  deleteTemporaryChats: () =>
    apiDelete<{ success: boolean; deleted: number }>('/chats/temporary'),

  createGroupChat: (input: {
    character_ids: string[]
    name?: string
    greeting_character_id?: string
    greeting_index?: number
  }) => apiPost<Chat>('/chats/group', input),

  addGroupMember: (chatId: string, characterId: string, options: { skip_greeting?: boolean } = {}) =>
    apiPost<Chat>(
      `/chats/${encodeURIComponent(chatId)}/members/${encodeURIComponent(characterId)}`,
      options,
    ),

  removeGroupMember: (chatId: string, characterId: string) =>
    apiDelete<Chat>(`/chats/${encodeURIComponent(chatId)}/members/${encodeURIComponent(characterId)}`),

  muteGroupMember: (chatId: string, characterId: string) =>
    apiPost<Chat>(`/chats/${encodeURIComponent(chatId)}/mute/${encodeURIComponent(characterId)}`, {}),

  unmuteGroupMember: (chatId: string, characterId: string) =>
    apiPost<Chat>(`/chats/${encodeURIComponent(chatId)}/unmute/${encodeURIComponent(characterId)}`, {}),

  renameChat: (chatId: string, name: string) => apiPut<Chat>(`/chats/${encodeURIComponent(chatId)}`, { name }),

  deleteChat: (chatId: string) => apiDelete<{ success: boolean }>(`/chats/${encodeURIComponent(chatId)}`),

  createMessage: (chatId: string, input: SendMessageInput) =>
    apiPost<Message>(`/chats/${encodeURIComponent(chatId)}/messages`, input),

  updateMessage: (chatId: string, messageId: string, input: Record<string, unknown>) =>
    apiPut<Message>(`/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`, input),

  deleteMessage: (chatId: string, messageId: string) =>
    apiDelete<void>(`/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`),

  deleteSwipe: (chatId: string, messageId: string, swipeIndex: number) =>
    apiDelete<Message>(
      `/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/swipe/${swipeIndex}`,
    ),

  uploadImage: (file: File, signal?: AbortSignal) => {
    const form = new FormData()
    form.append('image', file)
    return api<ImageAsset>('/images', { method: 'POST', body: form, signal })
  },

  removeAttachment: (chatId: string, messageId: string, imageId: string) =>
    apiDelete<Message>(
      `/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(imageId)}`,
    ),

  deleteImageIfUnused: (imageId: string) =>
    apiDelete<{ success: boolean; deleted: boolean; id: string }>(
      `/images/${encodeURIComponent(imageId)}?unused=true`,
    ),

  editAndSend: (
    chatId: string,
    input: {
      messageId: string
      content: string
      expectedVersion: number
      requestId: string
      branchChatOnEditAndSend?: boolean
    },
  ) => apiPost<{ branchChatId?: string | null }>(`/chats/${encodeURIComponent(chatId)}/edit-and-send`, input),

  branchChat: (chatId: string, messageId: string, name?: string) =>
    apiPost<Chat>(`/chats/${encodeURIComponent(chatId)}/branch`, { message_id: messageId, name }),

  patchMetadata: (chatId: string, patch: Record<string, unknown>) =>
    apiPatch<Chat>(`/chats/${encodeURIComponent(chatId)}/metadata`, patch),

  generate: (input: GenerateInput) => apiPost<{ generationId: string }>('/generate', input),

  regenerate: (input: GenerateInput) => apiPost<{ generationId: string }>('/generate/regenerate', input),

  continueGeneration: (input: GenerateInput) =>
    apiPost<{ generationId: string }>('/generate/continue', input),

  swipe: (chatId: string, messageId: string, direction: 'left' | 'right') =>
    apiPost<Message>(
      `/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/swipe`,
      { direction },
    ),

  stopGeneration: (chatId: string, generationId?: string) =>
    apiPost<void>('/generate/stop', {
      chat_id: chatId,
      ...(generationId ? { generation_id: generationId } : {}),
    }),

  generateStatus: (chatId: string) =>
    apiGet<{
      active: boolean
      generationId?: string
      status?: string
      content?: string
      reasoning?: string
      contentOffset?: number
      reasoningOffset?: number
      tokenSeq?: number
      error?: string
      completedMessageId?: string
      targetMessageId?: string
      targetSwipeId?: number | null
      backgroundSwipe?: boolean
      startedAt?: number
      reasoningStartedAt?: number
      reasoningDurationMs?: number
    }>(`/generate/status/${encodeURIComponent(chatId)}`),

  /** Clear terminal pool entries so other devices/tabs stop showing stale badges. */
  acknowledgeGeneration: (chatId: string) =>
    apiPost<{ acknowledged: boolean; removed: number; generationIds: string[] }>(
      '/generate/acknowledge',
      { chatId },
    ),

  getSettings: () => apiGet<Array<{ key: string; value: unknown; updated_at: number }>>('/settings'),

  listPresetRegistry: () => apiGet<Paginated<PresetRegistryRow>>('/presets/registry?provider=loom&limit=200'),

  getPreset: (id: string) => apiGet<Preset>(`/presets/${encodeURIComponent(id)}`),

  getBreakdown: (messageId: string) =>
    apiGet<GenerationBreakdown>(`/generate/breakdown/${encodeURIComponent(messageId)}`),

  updatePreset: (id: string, body: Record<string, unknown>) =>
    apiPut<Preset>(`/presets/${encodeURIComponent(id)}`, body),

  getSetting: (key: string) =>
    apiGet<{ key: string; value: unknown; updated_at: number }>(`/settings/${encodeURIComponent(key)}`),

  /** Update a user setting (theme etc.). */
  setSetting: (key: string, value: unknown) =>
    apiPut<unknown>(`/settings/${encodeURIComponent(key)}`, { value }),
}

export function characterAvatarUrl(
  c:
    | (Pick<RecentChat, 'character_id' | 'character_image_id' | 'character_avatar_path'>)
    | (Pick<Character, 'id' | 'image_id' | 'avatar_path'>),
): string | null {
  if ('character_id' in c) {
    if (c.character_image_id) return `/api/v1/images/${encodeURIComponent(c.character_image_id)}?size=sm`
    if (c.character_avatar_path) return `/api/v1/characters/${encodeURIComponent(c.character_id)}/avatar`
    return null
  }
  if (c.image_id) return `/api/v1/images/${encodeURIComponent(c.image_id)}?size=sm`
  if (c.avatar_path) return `/api/v1/characters/${encodeURIComponent(c.id)}/avatar`
  return null
}

export function imageUrl(id: string, size?: 'sm' | 'lg'): string {
  const base = `/api/v1/images/${encodeURIComponent(id)}`
  return size ? `${base}?size=${size}` : base
}

export function messageAttachments(m: Message): MessageAttachment[] {
  const list = (m.extra as any)?.attachments
  return Array.isArray(list) ? (list as MessageAttachment[]) : []
}

/** Best current text for a message: content or the active swipe. */
export function messageText(m: Message): string {
  const swipe = m.swipes?.[m.swipe_id]
  if (typeof swipe === 'string' && swipe.length > 0) return swipe
  return m.content ?? ''
}
