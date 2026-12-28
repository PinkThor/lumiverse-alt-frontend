export interface Paginated<T> {
  data: T[]
  total: number
  limit: number
  offset: number
}

export interface User {
  id: string
  name: string
  email: string
  username?: string | null
  role?: string | null
  image?: string | null
}

export interface ConnectionProfile {
  id: string
  name: string
  provider: string
  model: string
  preset_id?: string | null
  is_default?: boolean
  [key: string]: unknown
}

export interface ProviderInfo {
  id: string
  name?: string
  [key: string]: unknown
}

export interface Persona {
  id: string
  name: string
  title?: string
  description?: string
  image_id?: string | null
  avatar_path?: string | null
  is_default?: boolean
  [key: string]: unknown
}

export interface PromptBehavior {
  continueNudge: string
  emptySendNudge: string
  impersonationPrompt: string
  groupNudge: string
  newChatPrompt: string
  newGroupChatPrompt: string
  sendIfEmpty: string
}

export interface PresetRegistryRow {
  id: string
  name: string
  provider: string
  updated_at?: number
  block_count?: number
  cache_revision?: number
  cover_url?: string | null
}

export interface BreakdownEntry {
  name: string
  type: string
  tokens: number
  role?: string
  content?: string
  blockId?: string
  extensionId?: string
  extensionName?: string
  messageCount?: number
  firstMessageIndex?: number
  /** Optional placement metadata when the backend supplies it. */
  messageIndex?: number
  messageIndices?: number[]
  sendOrder?: number
  placement?: 'standalone' | 'prepended' | 'appended' | 'merged'
  sourceKey?: string
  guidanceKey?: string
}

export interface GenerationBreakdown {
  entries: BreakdownEntry[]
  chatHistoryTokens?: number
  messages?: Array<{ role: string; content: string }>
  totalTokens: number
  maxContext?: number
  model?: string
  provider?: string
  parameters?: Record<string, unknown>
  usage?: Record<string, number>
  presetName?: string
  presetId?: string
  tokenizer_name?: string
  historyMeta?: {
    totalMessagesInChat?: number
    includedCount?: number
    hiddenCount?: number
    truncatedCount?: number
    firstIncludedMsgIndex?: number
    perMessageTokens?: number[]
    messageFlags?: Record<string, string[]>
  }
}

export interface Preset {
  id: string
  name: string
  provider: string
  prompts: Record<string, any> & { promptBehavior?: Partial<PromptBehavior> }
  parameters?: Record<string, any>
  prompt_order?: unknown[]
  metadata?: Record<string, any>
  cache_revision?: number
  updated_at?: number
  created_at?: number
}

export interface ExtensionInfo {
  id: string
  identifier: string
  name: string
  version: string
  author?: string
  description?: string
  github?: string
  homepage?: string
  permissions?: string[]
  granted_permissions?: string[]
  enabled?: boolean
  has_frontend?: boolean
  has_backend?: boolean
  status?: string
  metadata?: Record<string, unknown>
  frontend_runtime_capabilities?: string[]
}

export interface ThemeSettings {
  id?: string
  name?: string
  mode?: 'dark' | 'light'
  accent?: { h: number; s: number; l: number }
  radiusScale?: number
  enableGlass?: boolean
  liquidGlass?: boolean
  renderingMode?: 'efficiency' | 'balanced'
  fontScale?: number
  [key: string]: unknown
}

export interface StartupSettings {
  theme?: ThemeSettings
  favorites?: string[]
  drawerSettings?: Record<string, unknown>
  spindleSettings?: Record<string, unknown>
  [key: string]: unknown
}

export interface RegexScript {
  id: string
  name: string
  find_regex: string
  replace_string: string
  flags: string
  placement: string[]
  scope: string
  scope_id: string | null
  target: string[]
  min_depth: number | null
  max_depth: number | null
  trim_strings: string[]
  run_on_edit: boolean
  substitute_macros: string
  disabled: boolean
  sort_order: number
  description: string
  metadata: Record<string, unknown>
  actions: unknown[]
  preset_id: string | null
  owner_extension_identifier: string | null
  created_at: number
  updated_at: number
  [key: string]: unknown
}

export interface BootstrapPayload {
  startupSettings: StartupSettings
  llm: { connections: Paginated<ConnectionProfile>; providers: ProviderInfo[] }
  decision?: { connections: Paginated<unknown>; providers: unknown[] }
  stt?: { connections: Paginated<unknown>; providers: unknown[] }
  tts?: { connections: Paginated<unknown>; providers: unknown[] }
  imageGen?: { connections: Paginated<unknown>; providers: unknown[] }
  packs?: Paginated<unknown>
  personas: Paginated<Persona>
  regexScripts?: Paginated<RegexScript>
  council?: { settings: Record<string, unknown>; tools: unknown[] }
  spindle: { extensions: ExtensionInfo[]; isPrivileged: boolean; tools: unknown[] }
  recentChats?: Paginated<unknown>
}

export interface BootstrapResponse {
  payload: BootstrapPayload
  errors: Record<string, string>
}

export interface Character {
  id: string
  name: string
  avatar_path: string | null
  image_id: string | null
  description: string
  personality?: string
  scenario?: string
  first_mes?: string
  tags: string[]
  created_at: number
  updated_at: number
  [key: string]: unknown
}

export interface Chat {
  id: string
  character_id: string | null
  name: string
  metadata: Record<string, any>
  created_at: number
  updated_at: number
}

export interface GroupedRecentChat {
  character_id: string
  character_name: string
  character_avatar_path: string | null
  character_image_id: string | null
  latest_chat_id: string
  latest_chat_name: string
  updated_at: number
  chat_count: number
  is_group: boolean
  group_name?: string
  group_character_ids?: string[]
  multiplayer?: boolean
}

export interface RecentChat {
  id: string
  character_id: string
  name: string
  metadata: Record<string, any>
  created_at: number
  updated_at: number
  character_name: string
  character_avatar_path: string | null
  character_image_id: string | null
  message_count: number
  last_message_preview?: string
}

export interface ImageAsset {
  id: string
  filename: string
  original_filename: string
  mime_type: string
  byte_size: number
  width: number | null
  height: number | null
  has_thumbnail: boolean
  created_at: number
}

export interface MessageAttachment {
  type: 'image' | 'audio' | 'video'
  image_id: string
  mime_type: string
  original_filename: string
  width?: number
  height?: number
  relay_preview_url?: string
  swipe_id?: number
}

export interface Message {
  id: string
  chat_id: string
  index_in_chat: number
  is_user: boolean
  name: string
  content: string
  send_date: number
  swipe_id: number
  swipes: (string | null)[]
  swipe_dates?: number[]
  extra: Record<string, any>
  parent_message_id: string | null
  branch_id: string | null
  created_at: number
  revision?: number
}

export interface OpenChatResponse {
  chat: Chat
  messages: Paginated<Message>
  characters: Character[]
}
