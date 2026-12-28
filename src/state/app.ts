import { api_, characterAvatarUrl, messageText } from '../api/app'
import { getSession, signIn, signOut, type SessionInfo } from '../api/auth'
import { errText } from '../lib/http'
import { createStore } from '../lib/store'
import type {
  Character,
  Chat,
  ConnectionProfile,
  ExtensionInfo,
  GroupedRecentChat,
  Message,
  MessageAttachment,
  Persona,
  PresetRegistryRow,
  RecentChat,
  RegexScript,
  StartupSettings,
  ThemeSettings,
  User,
} from '../lib/types'
import { ws, type WsStatus } from '../ws/client'

export interface CharacterSummary {
  id: string
  name: string
  description?: string
  preview_description?: string
  image_id: string | null
  tags?: string[]
  [key: string]: unknown
}

export interface StreamingState {
  chatId: string
  generationId: string | null
  content: string
  reasoning: string
  targetMessageId?: string | null
  targetSwipeId?: number | null
  /** True for background swipes: stream into a new swipe without switching to it. */
  background?: boolean
  /** Group chats: which member is generating the current reply. */
  characterId?: string | null
  /** Existing text shown before live tokens, e.g. when continuing a reply. */
  prefix?: string
  /** Server or local epoch ms when reasoning began (live elapsed counter). */
  reasoningStartedAt?: number
  /** Frozen reasoning duration once content begins, in ms. */
  reasoningDuration?: number
  startedAt: number
  error?: string | null
  pending?: boolean
}

export interface Toast {
  id: number
  kind: 'info' | 'error' | 'ok'
  text: string
}

export type Phase = 'booting' | 'login' | 'ready'

export interface AppState {
  phase: Phase
  bootError: string | null
  user: User | null
  startup: StartupSettings
  connections: ConnectionProfile[]
  personas: Persona[]
  activePersonaId: string | null
  /** Host settings used to resolve a chat's persona (see resolvePersonaForChat). */
  characterPersonaBindings: Record<string, any>
  personaTagBindings: Record<string, any>
  activeProfileId: string | null
  activeLoomPresetId: string | null
  presetRegistry: PresetRegistryRow[]
  presetsLoaded: boolean
  regexScripts: RegexScript[]
  extensions: ExtensionInfo[]
  isPrivileged: boolean
  recentChats: RecentChat[]
  recentGrouped: GroupedRecentChat[]
  sidebarTab: 'chats' | 'characters'
  characters: CharacterSummary[]
  charactersLoading: boolean
  selectedCharacterId: string | null
  characterChats: Array<{ id: string; name: string; updated_at?: number; message_count?: number }>
  characterChatsLoading: boolean
  activeChatId: string | null
  activeChat: Chat | null
  activeCharacters: Character[]
  messages: Message[]
  messagesLoading: boolean
  streaming: StreamingState | null
  /** messageId → swipe index of a finished background swipe the reader has not seen. */
  unseenSwipes: Record<string, number>
  wsStatus: WsStatus
  toasts: Toast[]
  drawerTabId: string | null
  settingsOpen: boolean
  drawerOpen: boolean
  /** Native workspace pane for the integrated Spatial Map. */
  mapOpen: boolean
  mobileSidebarOpen: boolean
  sidebarCollapsed: boolean
}

const SIDEBAR_COLLAPSED_KEY = 'lv.sidebarCollapsed'

/** Default to the compact rail so the transcript gets the width. */
function storedSidebarCollapsed(): boolean {
  try {
    const value = localStorage.getItem(SIDEBAR_COLLAPSED_KEY)
    return value === null ? true : value !== '0'
  } catch {
    return true
  }
}

const initialState: AppState = {
  phase: 'booting',
  bootError: null,
  user: null,
  startup: {},
  connections: [],
  personas: [],
  activePersonaId: null,
  characterPersonaBindings: {},
  personaTagBindings: {},
  activeProfileId: null,
  activeLoomPresetId: null,
  presetRegistry: [],
  presetsLoaded: false,
  regexScripts: [],
  extensions: [],
  isPrivileged: false,
  recentChats: [],
  recentGrouped: [],
  sidebarTab: 'chats',
  characters: [],
  charactersLoading: false,
  selectedCharacterId: null,
  characterChats: [],
  characterChatsLoading: false,
  activeChatId: null,
  activeChat: null,
  activeCharacters: [],
  messages: [],
  messagesLoading: false,
  streaming: null,
  unseenSwipes: {},
  wsStatus: 'disconnected',
  toasts: [],
  drawerTabId: null,
  settingsOpen: false,
  drawerOpen: false,
  mapOpen: false,
  mobileSidebarOpen: false,
  sidebarCollapsed: storedSidebarCollapsed(),
}

export const appStore = createStore<AppState>(initialState)

let toastSeq = 0

export function toast(kind: Toast['kind'], text: string) {
  // Repeated identical errors (for example an extension retrying a failing
  // backend call) should not bury the conversation under a stack of cards.
  if (appStore.get().toasts.some((item) => item.kind === kind && item.text === text)) return
  const item: Toast = { id: ++toastSeq, kind, text }
  appStore.set((s) => ({ toasts: [...s.toasts.slice(-4), item] }))
  // Errors stay until the reader dismisses them; transient info can expire.
  if (kind !== 'error') {
    setTimeout(() => {
      appStore.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== item.id) }))
    }, 3500)
  }
}

export function dismissToast(id: number) {
  appStore.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
}

// ─── Theme ────────────────────────────────────────────────────────────────

const THEME_MODE_KEY = 'lv.themeMode'

function storedThemeMode(): 'dark' | 'light' | null {
  const value = localStorage.getItem(THEME_MODE_KEY)
  return value === 'light' || value === 'dark' ? value : null
}

interface ExtensionThemeOverride {
  paletteAccent?: { h: number; s: number; l: number }
  variables?: Record<string, string>
  variablesByMode?: { dark?: Record<string, string>; light?: Record<string, string> }
}

// Extensions (notably Lumi Flair) publish theme overrides over the WebSocket.
// The original applies them through its theme engine; here they map onto the
// alt's own token names so the character palette reaches every surface.
const extensionThemeOverrides = new Map<string, ExtensionThemeOverride>()
let overrideStyleEl: HTMLStyleElement | null = null

/** Forget an unloaded extension's palette so its tint does not outlive it. */
export function clearExtensionThemeOverride(extensionId: string) {
  if (!extensionThemeOverrides.delete(extensionId)) return
  applyExtensionThemeOverrides()
}

const OVERRIDE_TOKEN_MAP: Array<[string, string]> = [
  ['--lumiverse-bg', '--bg'],
  ['--lumiverse-bg-deep', '--bg-deep'],
  ['--lumiverse-bg-elevated', '--panel'],
  ['--lumiverse-bg-elevated', '--surface'],
  ['--lumiverse-bg-hover', '--surface-2'],
  ['--lumiverse-bg-hover', '--surface-3'],
  ['--lumiverse-primary', '--accent'],
  ['--lumiverse-primary-hover', '--accent-hover'],
  ['--lumiverse-primary-015', '--accent-soft'],
  ['--lumiverse-primary-contrast', '--accent-ink'],
  ['--lumiverse-text', '--text'],
  ['--lumiverse-text-muted', '--text-muted'],
  ['--lumiverse-border', '--border'],
  ['--lumiverse-border-hover', '--border-strong'],
  ['--lumiverse-card-bg', '--card-bg'],
]

const EXTENSION_THEME_KEY = 'lv.extensionTheme'

export function isExtensionThemeEnabled(): boolean {
  try {
    return localStorage.getItem(EXTENSION_THEME_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setExtensionThemeEnabled(enabled: boolean) {
  try {
    localStorage.setItem(EXTENSION_THEME_KEY, enabled ? 'on' : 'off')
  } catch {
    /* ignore */
  }
  applyExtensionThemeOverrides()
}

function applyExtensionThemeOverrides() {
  if (!isExtensionThemeEnabled()) {
    if (overrideStyleEl) overrideStyleEl.textContent = ''
    return
  }
  if (!overrideStyleEl) {
    overrideStyleEl = document.createElement('style')
    overrideStyleEl.id = 'lv-extension-theme'
    document.head.appendChild(overrideStyleEl)
  }
  if (extensionThemeOverrides.size === 0) {
    overrideStyleEl.textContent = ''
    return
  }
  const mode = currentThemeMode()
  const vars: Record<string, string> = {}
  let palette: { h: number; s: number; l: number } | undefined
  for (const override of extensionThemeOverrides.values()) {
    Object.assign(vars, override.variables ?? {})
    Object.assign(vars, override.variablesByMode?.[mode] ?? {})
    if (override.paletteAccent) palette = override.paletteAccent
  }
  const entries: Array<[string, string]> = []
  const set = (key: string, value: string | undefined) => {
    if (value) entries.push([key, value])
  }
  for (const [source, target] of OVERRIDE_TOKEN_MAP) set(target, vars[source])
  // Extension code styles itself against the original host token names.
  // Publish the full override map under those names too, including tokens
  // the alt's own palette does not consume (secondary, fill, danger, ...).
  for (const [key, value] of Object.entries(vars)) {
    if ((key.startsWith('--lumiverse-') || key.startsWith('--app-')) && typeof value === 'string' && value) {
      set(key, value)
    }
  }
  // Flair's text-dim is 40% white, which lands at ~3.8:1 on its own dark
  // cards. Lift it while keeping the hue so 11px metadata stays readable.
  if (vars['--lumiverse-text-dim']) {
    // Lift dark-mode dim text toward white, and light-mode dim text toward
    // black, so 11px metadata clears 4.5:1 in both appearances.
    const poster = mode === 'light' ? 'black' : 'white'
    set('--text-dim', `color-mix(in srgb, ${vars['--lumiverse-text-dim']} 74%, ${poster} 26%)`)
  }
  // Message cards derive their fill from the overridden surfaces so the warm
  // character palette reaches bubbles that the raw --lumiverse-* names skip.
  if (vars['--lumiverse-bg-elevated']) set('--message-assistant', vars['--lumiverse-bg-elevated'])
  if (vars['--lumiverse-bg-hover']) {
    const base = vars['--lumiverse-bg-hover']
    const tint = vars['--lumiverse-primary']
    set(
      '--message-user',
      tint ? `color-mix(in srgb, ${base} 84%, ${tint} 16%)` : base,
    )
  }
  if (palette && !vars['--lumiverse-primary']) {
    set('--accent', `hsl(${palette.h} ${palette.s}% ${palette.l}%)`)
    set('--accent-hover', `hsl(${palette.h} ${palette.s}% ${Math.min(82, palette.l + 8)}%)`)
    set('--accent-soft', `hsl(${palette.h} ${palette.s}% ${palette.l}% / 0.16)`)
  }
  // A stylesheet with !important beats the base inline tokens set by
  // applyTheme(), and leaving it empty restores them without a page reload.
  overrideStyleEl.textContent = `:root {\n${entries
    .map(([key, value]) => `  ${key}: ${value} !important;`)
    .join('\n')}\n}`
}

function applyTheme(theme: ThemeSettings | undefined) {
  const root = document.documentElement
  const mode = storedThemeMode() ?? (theme?.mode === 'light' ? 'light' : 'dark')
  root.dataset.theme = mode
  if (theme?.accent) {
    const { h, s, l } = theme.accent
    root.style.setProperty('--accent', `hsl(${h} ${s}% ${l}%)`)
    root.style.setProperty('--accent-hover', `hsl(${h} ${s}% ${Math.min(82, l + 8)}%)`)
    root.style.setProperty('--accent-soft', `hsl(${h} ${s}% ${l}% / 0.16)`)
    // Derive the neutral ramp from the accent hue, as the original theme
    // engine does (bg saturation = accent saturation * 0.3).
    const sat = (s * 0.3).toFixed(1)
    if (mode === 'dark') {
      root.style.setProperty('--bg', `hsl(${h} ${sat}% 11%)`)
      root.style.setProperty('--bg-deep', `hsl(${h} ${sat}% 7%)`)
      root.style.setProperty('--panel', `hsl(${h} ${sat}% 13%)`)
      root.style.setProperty('--surface', `hsl(${h} ${sat}% 16%)`)
      root.style.setProperty('--surface-2', `hsl(${h} ${sat}% 19%)`)
      root.style.setProperty('--surface-3', `hsl(${h} ${sat}% 23%)`)
      root.style.setProperty('--border', `hsl(${h} ${sat}% 25%)`)
      root.style.setProperty('--border-strong', `hsl(${h} ${sat}% 34%)`)
      root.style.setProperty('--message-assistant', `hsl(${h} ${sat}% 14%)`)
      root.style.setProperty('--message-user', `hsl(${h} ${sat}% 18%)`)
    } else {
      const lsat = (s * 0.15).toFixed(1)
      root.style.setProperty('--bg', `hsl(${h} ${lsat}% 96%)`)
      root.style.setProperty('--bg-deep', `hsl(${h} ${lsat}% 91%)`)
      root.style.setProperty('--panel', 'hsl(0 0% 100%)')
      root.style.setProperty('--surface', 'hsl(0 0% 100%)')
      root.style.setProperty('--surface-2', `hsl(${h} ${lsat}% 94%)`)
      root.style.setProperty('--surface-3', `hsl(${h} ${lsat}% 91%)`)
      root.style.setProperty('--border', `hsl(${h} ${lsat}% 86%)`)
      root.style.setProperty('--border-strong', `hsl(${h} ${lsat}% 79%)`)
      root.style.setProperty('--message-assistant', 'hsl(0 0% 100%)')
      root.style.setProperty('--message-user', `hsl(${h} ${lsat}% 93%)`)
    }
  } else {
    root.style.removeProperty('--accent')
    root.style.removeProperty('--accent-hover')
      root.style.removeProperty('--accent-soft')
  }
  applyExtensionThemeOverrides()
}

export function setThemeMode(mode: 'dark' | 'light') {
  // Local to this frontend so it never changes the original UI's theme setting.
  localStorage.setItem(THEME_MODE_KEY, mode)
  const current = appStore.get().startup.theme ?? {}
  appStore.set((s) => ({ startup: { ...s.startup, theme: { ...current, mode } } }))
  applyTheme({ ...current, mode })
}

export function currentThemeMode(): 'dark' | 'light' {
  return storedThemeMode() ?? (appStore.get().startup.theme?.mode === 'light' ? 'light' : 'dark')
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function dedupeMessages(list: Message[]): Message[] {
  const seen = new Set<string>()
  const out: Message[] = []
  for (const message of list) {
    if (seen.has(message.id)) continue
    seen.add(message.id)
    out.push(message)
  }
  return out
}

export function errorMessage(err: unknown): string {
  const text = errText(err)
  if (text.length > 220) return `${text.slice(0, 217)}…`
  return text
}

export function refreshRecentChats() {
  const flat = api_
    .recentChats(60)
    .then((page) => appStore.set({ recentChats: page.data }))
    .catch(() => undefined)
  const grouped = api_
    .recentGrouped(18)
    .then((page) => appStore.set({ recentGrouped: page.data }))
    .catch(() => undefined)
  return Promise.all([flat, grouped])
}

export function loadCharacters(): Promise<void> {
  if (appStore.get().charactersLoading) return Promise.resolve()
  appStore.set({ charactersLoading: true })
  return api_
    .listCharacters({ limit: 200 })
    .then((page) => {
      appStore.set({
        characters: page.data.map((c) => ({
          id: c.id,
          name: c.name,
          preview_description: c.description?.slice(0, 200),
          image_id: c.image_id,
          tags: c.tags,
        })),
      })
    })
    .catch((err) => toast('error', errorMessage(err)))
    .finally(() => appStore.set({ charactersLoading: false }))
}

let knownHostActiveChatId: string | null | undefined

/** Loads the server-side active persona/connection/preset plus the preset registry. */
export async function loadWorkspaceSelections(): Promise<void> {
  const [rows, registry] = await Promise.all([
    api_.getSettings().catch(() => [] as Array<{ key: string; value: unknown; updated_at: number }>),
    api_
      .listPresetRegistry()
      .then((page) => page.data)
      .catch(() => [] as PresetRegistryRow[]),
  ])
  const value = (key: string) => rows.find((row) => row.key === key)?.value
  const stringValue = (key: string) => {
    const raw = value(key)
    return typeof raw === 'string' && raw ? raw : null
  }
  const s = appStore.get()
  const activeProfileId =
    stringValue('activeProfileId') ??
    (typeof s.startup.activeProfileId === 'string' ? s.startup.activeProfileId : null) ??
    s.connections.find((c) => c.is_default)?.id ??
    s.connections[0]?.id ??
    null
  const activePersonaId =
    stringValue('activePersonaId') ??
    s.personas.find((p) => (p as any).is_default)?.id ??
    s.personas[0]?.id ??
    null
  const objectSetting = (key: string) => {
    const raw = value(key)
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, any>) : {}
  }
  knownHostActiveChatId = stringValue('activeChatId')
  appStore.set({
    activePersonaId,
    characterPersonaBindings: objectSetting('characterPersonaBindings'),
    personaTagBindings: objectSetting('personaTagBindings'),
    activeProfileId,
    activeLoomPresetId: stringValue('activeLoomPresetId'),
    presetRegistry: registry,
    presetsLoaded: true,
  })
}

export async function selectActiveConnection(id: string) {
  const previous = appStore.get().activeProfileId
  appStore.set({ activeProfileId: id })
  try {
    await api_.setSetting('activeProfileId', id)
    await applyProfileBoundGenerationSettings(previous, id)
  } catch (err) {
    appStore.set({ activeProfileId: previous })
    toast('error', errorMessage(err))
  }
}

/**
 * The original applies a connection profile's reasoning binding and "Start
 * Reply With" text when switching connections. These live in server settings
 * (the prompt assembly reads them), so switching only `activeProfileId` in the
 * alt left the previous profile's reasoning parameters and prompt bias in
 * effect. Mirror the bound values (and restore the unbound reasoning settings
 * when moving to a profile without a binding).
 */
async function applyProfileBoundGenerationSettings(previousId: string | null, nextId: string) {
  const s = appStore.get()
  const profile = (profileId: string | null) =>
    profileId ? s.connections.find((item) => item.id === profileId) : undefined
  const previous = profile(previousId)
  const next = profile(nextId)
  const previousBinding = (previous?.metadata as any)?.reasoningBindings
  const nextBinding = (next?.metadata as any)?.reasoningBindings
  try {
    if (nextBinding && typeof nextBinding === 'object') {
      if (typeof nextBinding.promptBias === 'string') {
        await api_.setSetting('promptBias', nextBinding.promptBias)
      }
      if (nextBinding.settings && typeof nextBinding.settings === 'object') {
        await api_.setSetting('reasoningSettings', nextBinding.settings)
      } else if (previousBinding?.settings) {
        void restoreUnboundReasoningSettings()
      }
      return
    }
    if (previousBinding && typeof previousBinding === 'object') {
      if (typeof previousBinding.promptBias === 'string') await api_.setSetting('promptBias', '')
      if (previousBinding.settings) void restoreUnboundReasoningSettings()
    }
  } catch {
    /* a failed secondary setting must not undo the connection switch */
  }
}

async function restoreUnboundReasoningSettings() {
  try {
    const row = await api_.getSetting('unboundReasoningSettings')
    if (row?.value && typeof row.value === 'object') {
      await api_.setSetting('reasoningSettings', row.value)
    }
  } catch {
    /* leave the current reasoning settings in place */
  }
}

export async function selectActivePreset(id: string) {
  const previous = appStore.get().activeLoomPresetId
  appStore.set({ activeLoomPresetId: id })
  try {
    await api_.setSetting('activeLoomPresetId', id)
  } catch (err) {
    appStore.set({ activeLoomPresetId: previous })
    toast('error', errorMessage(err))
  }
}

function personaIdFromBinding(raw: unknown): string | null {
  if (typeof raw === 'string' && raw) return raw
  if (raw && typeof raw === 'object' && typeof (raw as any).personaId === 'string' && (raw as any).personaId) {
    return (raw as any).personaId
  }
  return null
}

function normalizeTag(tag: unknown): string {
  return String(tag ?? '').trim().toLowerCase()
}

function personaTagBinding(raw: unknown): { tags: string[]; mode: 'any' | 'all' } | null {
  if (!raw || typeof raw !== 'object') return null
  const tags = Array.isArray((raw as any).tags)
    ? (raw as any).tags.map((tag: unknown) => String(tag).trim()).filter(Boolean)
    : []
  if (tags.length === 0) return null
  return { tags, mode: (raw as any).mode === 'all' ? 'all' : 'any' }
}

function characterMatchesTagBinding(characterTags: string[], binding: { tags: string[]; mode: 'any' | 'all' }): boolean {
  const present = new Set(characterTags.map(normalizeTag).filter(Boolean))
  if (present.size === 0) return false
  const wanted = binding.tags.map(normalizeTag)
  return binding.mode === 'all' ? wanted.every((tag) => present.has(tag)) : wanted.some((tag) => present.has(tag))
}

/**
 * Mirrors the original chat-open persona resolution: explicit chat override,
 * then character binding, then tag binding (only when unambiguous), then the
 * default persona. Temporary chats are persona-less.
 */
export function resolvePersonaForChat(s = appStore.get()): {
  personaId: string | null
  source: 'chat' | 'character' | 'tag' | 'default' | 'none'
  staleOverride: boolean
} {
  if (s.activeChat?.metadata?.temporary === true) {
    return { personaId: null, source: 'none', staleOverride: false }
  }
  const metadata = s.activeChat?.metadata ?? {}
  const override = typeof metadata.active_persona_id === 'string' ? metadata.active_persona_id : null
  if (override && (s.personas.length === 0 || s.personas.some((p) => p.id === override))) {
    return { personaId: override, source: 'chat', staleOverride: false }
  }
  const chat = s.activeChat
  const characterId = typeof chat?.character_id === 'string' ? chat.character_id : null
  const character =
    (characterId
      ? s.activeCharacters.find((c) => c.id === characterId) ??
        s.characters.find((c) => c.id === characterId)
      : null) ?? null
  const characterTags = Array.isArray(character?.tags) ? character!.tags.map(String) : []

  const characterBound = characterId ? personaIdFromBinding(s.characterPersonaBindings[characterId]) : null
  if (characterBound && s.personas.some((p) => p.id === characterBound)) {
    return { personaId: characterBound, source: 'character', staleOverride: !!override }
  }

  const matchingTagPersonas = Object.entries(s.personaTagBindings)
    .filter(([personaId, raw]) => {
      if (!s.personas.some((p) => p.id === personaId)) return false
      const binding = personaTagBinding(raw)
      return !!binding && characterMatchesTagBinding(characterTags, binding)
    })
    .map(([personaId]) => personaId)
  if (matchingTagPersonas.length === 1) {
    return { personaId: matchingTagPersonas[0], source: 'tag', staleOverride: !!override }
  }

  const defaultPersona = s.personas.find((p) => (p as any).is_default)
  if (defaultPersona) {
    return { personaId: defaultPersona.id, source: 'default', staleOverride: !!override }
  }
  return { personaId: null, source: 'none', staleOverride: !!override }
}

/** Active persona for the open chat, resolved the same way the original does. */
export function effectivePersona(s = appStore.get()): Persona | null {
  const id = resolvePersonaForChat(s).personaId
  return id ? s.personas.find((p) => p.id === id) ?? null : null
}

export async function selectChatPersona(id: string | null) {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId) {
    if (!id) return
    appStore.set({ activePersonaId: id })
    try {
      await api_.setSetting('activePersonaId', id)
    } catch (err) {
      toast('error', errorMessage(err))
    }
    return
  }
  if (s.activeChat?.metadata?.temporary === true) {
    toast('info', 'Temporary chats do not use a persona.')
    return
  }
  try {
    const chat = await api_.patchMetadata(chatId, { active_persona_id: id })
    appStore.set({ activeChat: chat })
    // The original resolves the chat's persona immediately and writes it to
    // the host `activePersonaId` setting too, so extension backends and the
    // next generation agree even when the picker just cleared the override.
    await syncResolvedPersona(chatId)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

/** Group chats: first unmuted member in configured order. */
function defaultGroupTarget(s = appStore.get()): string | null {
  const chat = s.activeChat
  if (chat?.metadata?.group !== true) return null
  const ids: string[] = Array.isArray(chat.metadata.character_ids)
    ? chat.metadata.character_ids.filter((id: unknown): id is string => typeof id === 'string')
    : []
  const muted = new Set<string>(
    Array.isArray(chat.metadata.muted_character_ids)
      ? chat.metadata.muted_character_ids.filter((id: unknown): id is string => typeof id === 'string')
      : [],
  )
  return (
    ids.find((id) => !muted.has(id)) ??
    (typeof chat.character_id === 'string' ? chat.character_id : null) ??
    ids[0] ??
    null
  )
}

function mentionedTarget(text: string, s = appStore.get()): string | null {
  const chat = s.activeChat
  if (chat?.metadata?.group !== true || !text.includes('@')) return null
  const ids: string[] = Array.isArray(chat.metadata.character_ids)
    ? chat.metadata.character_ids.filter((id: unknown): id is string => typeof id === 'string')
    : []
  if (ids.length === 0) return null
  const pool = s.activeCharacters.length > 0 ? s.activeCharacters : s.characters
  const match = /(^|\s)@([a-z0-9][a-z0-9-]*)(?=\s|$|[.,!?;:])/i.exec(text)
  if (!match) return null
  const slug = match[2].toLowerCase()
  const slugify = (name: string) =>
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  return ids.find((id) => {
    const character = pool.find((item) => item.id === id)
    return character ? slugify(character.name) === slug : false
  }) ?? null
}

/** Ids every generation path sends; omitting them makes the server guess. */
function generationFields(targetCharacterId?: string | null): Record<string, unknown> {
  const s = appStore.get()
  // Keep extension backends aligned with this tab if the host's active chat
  // changed while this tab was in the background.
  void claimHostActiveChat()
  const chat = s.activeChat
  const temporary = chat?.metadata?.temporary === true
  const noPreset = temporary && chat?.metadata?.no_preset === true
  const persona = temporary ? null : effectivePersona(s)
  const pinned =
    typeof chat?.metadata?.connection_profile_id === 'string' && chat.metadata.connection_profile_id
      ? chat.metadata.connection_profile_id
      : null
  const fields: Record<string, unknown> = {}
  const connectionId = pinned ?? s.activeProfileId
  if (connectionId) fields.connection_id = connectionId
  if (persona?.id) fields.persona_id = persona.id
  if (!noPreset && s.activeLoomPresetId) fields.preset_id = s.activeLoomPresetId
  if (chat?.metadata?.group === true && targetCharacterId) {
    fields.target_character_id = targetCharacterId
  }
  return fields
}

// ─── Boot & auth ──────────────────────────────────────────────────────────

export async function boot() {
  appStore.set({ phase: 'booting', bootError: null })
  const session = await getSession()
  if (!session) {
    appStore.set({ phase: 'login', user: null })
    return
  }
  await startWithSession(session)
}

export async function login(identifier: string, password: string) {
  const session = await signIn(identifier, password)
  appStore.set({ phase: 'booting', bootError: null })
  await startWithSession(session)
}

async function startWithSession(session: SessionInfo) {
  appStore.set({ user: session.user, sidebarCollapsed: storedSidebarCollapsed() })
  try {
    const boot = await api_.bootstrap()
    const payload = boot.payload
    appStore.set({
      startup: payload.startupSettings ?? {},
      connections: payload.llm?.connections?.data ?? [],
      personas: payload.personas?.data ?? [],
      regexScripts: payload.regexScripts?.data ?? [],
      extensions: payload.spindle?.extensions ?? [],
      isPrivileged: !!payload.spindle?.isPrivileged,
    })
    applyTheme(payload.startupSettings?.theme)
    wireWs()
    ws.start()
    // Hold the boot screen until the landing/chat data is there. Showing the
    // shell first made cards, characters, the composer and the route pop in
    // one after another on every refresh.
    await Promise.all([refreshRecentChats(), loadCharacters(), loadWorkspaceSelections()])
    const hash = /^#\/chat\/(.+)$/.exec(window.location.hash)
    if (hash) {
      await openChat(decodeURIComponent(hash[1])).catch(() => undefined)
    }
    if (boot.errors && Object.keys(boot.errors).length > 0) {
      console.warn('[boot] partial errors', boot.errors)
    }
    appStore.set({ phase: 'ready' })
  } catch (err) {
    appStore.set({ phase: 'login', bootError: errorMessage(err) })
  }
}

export async function logout() {
  ws.stop()
  await signOut()
  appStore.replace({ ...initialState, phase: 'login' })
}

// ─── Chat ─────────────────────────────────────────────────────────────────

function setHash(chatId: string | null) {
  const target = chatId ? `#/chat/${encodeURIComponent(chatId)}` : '#/'
  if (window.location.hash !== target) {
    history.replaceState(null, '', target)
  }
}

/**
 * Mirror the original app's chat-store side effect: opening a chat persists
 * `activeChatId` as a setting. Extension backends (Prism, Lore, Echo, ...)
 * read that setting through `spindle.chats.getActive()` and key their state
 * to it. Without this the backend kept pointing at whichever chat the
 * original UI last opened, so Prism hydrated this chat's message id against
 * another chat's transcript and reported it as "not available for hydration".
 * Writes are serialised so a quick chat switch cannot land out of order.
 */
let hostSettingSync: Promise<unknown> = Promise.resolve()
function syncHostSetting(key: string, value: unknown) {
  hostSettingSync = hostSettingSync
    .catch(() => undefined)
    .then(() => api_.setSetting(key, value))
  return hostSettingSync.catch(() => undefined)
}
function syncActiveChat(chatId: string) {
  knownHostActiveChatId = chatId
  return syncHostSetting('activeChatId', chatId)
}

/**
 * Resolve the open chat's persona exactly like the original and publish it
 * to the host `activePersonaId` setting. Also clears a chat override that
 * points at a persona which no longer exists.
 */
async function syncResolvedPersona(chatId: string) {
  const chat = appStore.get().activeChat
  if (!chat || chat.id !== chatId || chat.metadata?.temporary === true) return
  let resolved = resolvePersonaForChat(appStore.get())
  if (resolved.staleOverride) {
    try {
      const patched = await api_.patchMetadata(chatId, { active_persona_id: null })
      if (appStore.get().activeChatId !== chatId) return
      appStore.set({ activeChat: patched })
      resolved = resolvePersonaForChat(appStore.get())
    } catch {
      /* the stale override is harmless for this session; try again next open */
    }
  }
  if (appStore.get().activeChatId !== chatId) return
  if (resolved.personaId === appStore.get().activePersonaId) return
  appStore.set({ activePersonaId: resolved.personaId })
  await syncHostSetting('activePersonaId', resolved.personaId)
}

/** Re-claim the host active chat when this tab is the one in use. */
async function claimHostActiveChat() {
  const id = appStore.get().activeChatId
  if (!id || knownHostActiveChatId === id) return
  if (knownHostActiveChatId === undefined) {
    try {
      const row = await api_.getSetting('activeChatId')
      knownHostActiveChatId = typeof row?.value === 'string' ? row.value : null
    } catch {
      /* unknown; try to claim after the next host event */
    }
    if (knownHostActiveChatId === id) return
  }
  await syncActiveChat(id)
}

const HOST_SETTING_RELOAD_KEYS = new Set([
  'activePersonaId',
  'activeProfileId',
  'activeLoomPresetId',
  'characterPersonaBindings',
  'personaTagBindings',
])

function hostSettingsUpdateKeys(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return []
  const event = payload as { key?: unknown; keys?: unknown }
  if (typeof event.key === 'string') return [event.key]
  return Array.isArray(event.keys) && event.keys.every((key): key is string => typeof key === 'string')
    ? [...event.keys]
    : []
}

let hostSettingsResyncTimer = 0
function scheduleHostSettingsResync() {
  clearTimeout(hostSettingsResyncTimer)
  hostSettingsResyncTimer = window.setTimeout(() => {
    hostSettingsResyncTimer = 0
    void resyncHostSettings()
  }, 140)
}

async function resyncHostSettings() {
  try {
    await loadWorkspaceSelections()
  } catch {
    /* keep current selections if the backend is unreachable */
  }
  const chatId = appStore.get().activeChatId
  if (chatId) await syncResolvedPersona(chatId)
}

let personaRefreshTimer = 0
function schedulePersonasRefresh() {
  clearTimeout(personaRefreshTimer)
  personaRefreshTimer = window.setTimeout(() => {
    personaRefreshTimer = 0
    void (async () => {
      try {
        const page = await api_.listPersonas()
        appStore.set({ personas: page.data ?? [] })
        const chatId = appStore.get().activeChatId
        if (chatId) await syncResolvedPersona(chatId)
      } catch {
        /* leave the current list in place */
      }
    })()
  }, 120)
}

let connectionsRefreshTimer = 0
function scheduleConnectionsRefresh() {
  clearTimeout(connectionsRefreshTimer)
  connectionsRefreshTimer = window.setTimeout(() => {
    connectionsRefreshTimer = 0
    void (async () => {
      try {
        const page = await api_.listConnections()
        appStore.set({ connections: page.data ?? [] })
      } catch {
        /* leave the current list in place */
      }
    })()
  }, 200)
}

let presetRefreshTimer = 0
function schedulePresetRegistryRefresh() {
  clearTimeout(presetRefreshTimer)
  presetRefreshTimer = window.setTimeout(() => {
    presetRefreshTimer = 0
    void (async () => {
      try {
        const page = await api_.listPresetRegistry()
        appStore.set({ presetRegistry: page.data ?? [], presetsLoaded: true })
      } catch {
        /* leave the current registry in place */
      }
    })()
  }, 140)
}

let characterRefreshTimer = 0
function scheduleCharactersRefresh() {
  clearTimeout(characterRefreshTimer)
  characterRefreshTimer = window.setTimeout(() => {
    characterRefreshTimer = 0
    void loadCharacters()
  }, 220)
}

let recentChatsRefreshTimer = 0
function scheduleRecentChatsRefresh() {
  clearTimeout(recentChatsRefreshTimer)
  recentChatsRefreshTimer = window.setTimeout(() => {
    recentChatsRefreshTimer = 0
    void refreshRecentChats()
  }, 220)
}

/** Re-open the current chat's character snapshot after membership changes. */
async function refreshActiveCharacters(chatId: string) {
  try {
    const res = await api_.openChat(chatId, 1)
    if (appStore.get().activeChatId !== chatId) return
    appStore.set({
      activeCharacters: res.characters ?? [],
      activeChat: res.chat ?? appStore.get().activeChat,
    })
  } catch {
    /* the previous roster stays usable */
  }
}

export async function openChat(chatId: string) {
  if (appStore.get().activeChatId === chatId) return
  ws.setFocusedChat(chatId)
  appStore.set({
    messagesLoading: true,
    activeChatId: chatId,
    streaming: null,
    drawerTabId: null,
    drawerOpen: false,
    unseenSwipes: {},
  })
  setHash(chatId)
  try {
    const res = await api_.openChat(chatId, 80)
    appStore.set({
      activeChat: res.chat,
      activeCharacters: res.characters ?? [],
      messages: dedupeMessages(res.messages?.data ?? []),
      activeChatId: res.chat.id,
      messagesLoading: false,
    })
    // Extension frontends watch the host's active-chat events. The original
    // host broadcasts this when a chat opens; Spatial Map uses it to reload its
    // state without losing its native workspace pane.
    window.dispatchEvent(
      new CustomEvent('spindle:CHAT_SWITCHED', {
        detail: {
          chatId: res.chat.id,
          characterId: res.chat.character_id ?? null,
        },
      }),
    )
    // Resolve the chat's persona before publishing the active chat, so
    // extension backends that reload on CHAT_SWITCHED see both values.
    await syncResolvedPersona(res.chat.id)
    // Let backend services know which chat extensions are looking at before
    // the first generation can finish and ask Prism to hydrate it.
    await syncActiveChat(res.chat.id)
    // Recover an in-flight generation for this chat (lost events, reconnects).
    api_
      .generateStatus(chatId)
      .then((status) => {
        if (!status?.active) return
        if (appStore.get().activeChatId !== chatId) return
        appStore.set({
          streaming: {
            chatId,
            generationId: status.generationId ?? null,
            content: status.content ?? '',
            reasoning: status.reasoning ?? '',
            startedAt: status.startedAt ?? Date.now(),
            targetMessageId: status.targetMessageId ?? null,
            pending: false,
          },
        })
      })
      .catch(() => undefined)
      .finally(() => {
        if (appStore.get().activeChatId === chatId) void api_.acknowledgeGeneration(chatId)
      })
  } catch (err) {
    appStore.set({ messagesLoading: false, activeChatId: null, activeChat: null, messages: [] })
    setHash(null)
    throw err
  }
}

export function closeChat() {
  ws.setFocusedChat(null)
  appStore.set({
    activeChatId: null,
    activeChat: null,
    activeCharacters: [],
    messages: [],
    streaming: null,
    drawerTabId: null,
    mapOpen: false,
  })
  setHash(null)
}

export async function newChat(characterId: string) {
  try {
    const chat = await api_.createChat(characterId)
    await openChat(chat.id)
    void refreshRecentChats()
  } catch (err) {
    toast('error', `Could not start chat: ${errorMessage(err)}`)
  }
}

export async function reloadActiveChat() {
  const chatId = appStore.get().activeChatId
  if (!chatId) return
  try {
    const res = await api_.openChat(chatId, 80)
    if (appStore.get().activeChatId !== chatId) return
    appStore.set({
      activeChat: res.chat,
      activeCharacters: res.characters ?? [],
      messages: dedupeMessages(res.messages?.data ?? []),
    })
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function createGroupChat(characterIds: string[], name?: string) {
  try {
    const chat = await api_.createGroupChat({
      character_ids: characterIds,
      ...(name?.trim() ? { name: name.trim() } : {}),
      greeting_character_id: characterIds[0],
      greeting_index: 0,
    })
    await openChat(chat.id)
    void refreshRecentChats()
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function addGroupMembers(chatId: string, characterIds: string[]) {
  try {
    for (const characterId of characterIds) {
      await api_.addGroupMember(chatId, characterId, { skip_greeting: true })
    }
    if (appStore.get().activeChatId === chatId) await reloadActiveChat()
    void refreshRecentChats()
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function removeGroupMember(chatId: string, characterId: string) {
  try {
    await api_.removeGroupMember(chatId, characterId)
    if (appStore.get().activeChatId === chatId) await reloadActiveChat()
    void refreshRecentChats()
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function toggleGroupMute(chatId: string, characterId: string, muted: boolean) {
  try {
    const chat = muted
      ? await api_.unmuteGroupMember(chatId, characterId)
      : await api_.muteGroupMember(chatId, characterId)
    if (appStore.get().activeChatId === chatId) appStore.set({ activeChat: chat })
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function newTemporaryChat(noPreset = false) {
  try {
    const chat = await api_.createTemporaryChat(noPreset)
    await openChat(chat.id)
  } catch (err) {
    toast('error', `Could not start temporary chat: ${errorMessage(err)}`)
  }
}

export async function deleteActiveChat() {
  const chatId = appStore.get().activeChatId
  if (!chatId) return
  try {
    await api_.deleteChat(chatId)
    closeChat()
    void refreshRecentChats()
    toast('ok', 'Chat deleted')
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

function nextLocalId() {
  return `__local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
}

export async function sendMessage(text: string, attachments?: MessageAttachment[]) {
  const chatId = appStore.get().activeChatId
  if (!chatId) return
  const trimmed = text.trim()
  const attachmentList = attachments?.length ? attachments : undefined
  if (!trimmed && !attachmentList) return
  if (appStore.get().streaming) return
  const persona = effectivePersona()
  const groupTarget = mentionedTarget(trimmed) ?? defaultGroupTarget()
  const content = trimmed || '(attached)'
  const extra = {
    ...(persona?.id ? { persona_id: persona.id } : {}),
    ...(attachmentList ? { attachments: attachmentList } : {}),
  }
  const optimistic: Message = {
    id: nextLocalId(),
    chat_id: chatId,
    index_in_chat: (appStore.get().messages.at(-1)?.index_in_chat ?? -1) + 1,
    is_user: true,
    name: persona?.name || 'User',
    content,
    send_date: Math.floor(Date.now() / 1000),
    swipe_id: 0,
    swipes: [content],
    extra,
    parent_message_id: null,
    branch_id: null,
    created_at: Math.floor(Date.now() / 1000),
  }
  appStore.set((s) => ({ messages: [...s.messages, optimistic] }))
  try {
    const created = await api_.createMessage(chatId, {
      is_user: true,
      name: optimistic.name,
      content,
      ...(Object.keys(extra).length > 0 ? { extra } : {}),
    })
    appStore.set((s) => ({
      messages: dedupeMessages(s.messages.map((m) => (m.id === optimistic.id ? created : m))),
      streaming: {
        chatId,
        generationId: null,
        content: '',
        reasoning: '',
        characterId: groupTarget,
        startedAt: Date.now(),
        pending: true,
      },
    }))
    const res = await api_.generate({
      chat_id: chatId,
      generation_type: 'normal',
      user_input: trimmed || undefined,
      ...generationFields(groupTarget),
    })
    appStore.set((s) =>
      s.streaming && s.streaming.chatId === chatId
        ? { streaming: { ...s.streaming, generationId: res.generationId, pending: false } }
        : s,
    )
    void refreshRecentChats()
  } catch (err) {
    appStore.set((s) => ({
      streaming: s.streaming?.chatId === chatId ? null : s.streaming,
    }))
    // The user message may already be persisted; refresh to show truth.
    void refreshMessages(chatId)
    toast('error', errorMessage(err))
  }
}

export async function stopGeneration() {
  const s = appStore.get()
  if (!s.activeChatId) return
  try {
    await api_.stopGeneration(s.activeChatId, s.streaming?.generationId ?? undefined)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

function beginStreaming(
  chatId: string,
  targetMessageId: string | null = null,
  options: { background?: boolean; targetSwipeId?: number | null; characterId?: string | null } = {},
) {
  appStore.set({
    streaming: {
      chatId,
      generationId: null,
      content: '',
      reasoning: '',
      targetMessageId,
      targetSwipeId: options.targetSwipeId ?? null,
      background: !!options.background,
      characterId: options.characterId ?? null,
      startedAt: Date.now(),
      pending: true,
    },
  })
}

async function runGeneration(
  chatId: string,
  targetMessageId: string | null,
  call: () => Promise<{ generationId: string }>,
  options: { background?: boolean; targetSwipeId?: number | null; characterId?: string | null } = {},
) {
  beginStreaming(chatId, targetMessageId, options)
  try {
    const res = await call()
    if (appStore.get().activeChatId !== chatId) return
    appStore.set((s) =>
      s.streaming && s.streaming.chatId === chatId
        ? { streaming: { ...s.streaming, generationId: res.generationId, pending: false } }
        : s,
    )
  } catch (err) {
    appStore.set((s) => (s.streaming?.chatId === chatId ? { streaming: null } : s))
    toast('error', errorMessage(err))
    void refreshMessages(chatId)
  }
}

/**
 * The send button with an empty composer asks the model for a fresh reply
 * without adding a user message (the original UI calls this "Nudge for a fresh
 * reply"). It is a normal generation, not the explicit Continue action.
 */
export async function nudgeReply() {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId || s.streaming) return
  const target = defaultGroupTarget(s)
  await runGeneration(
    chatId,
    null,
    () => api_.generate({ chat_id: chatId, generation_type: 'normal', ...generationFields(target) }),
    { characterId: target },
  )
}

/** Force a reply as a specific group member. */
export async function generateAsCharacter(characterId: string) {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId || s.streaming || s.activeChat?.metadata?.group !== true) return
  await runGeneration(
    chatId,
    null,
    () =>
      api_.generate({ chat_id: chatId, generation_type: 'normal', ...generationFields(characterId) }),
    { characterId },
  )
}

/** Generate a new swipe for an assistant message (defaults to the last one). */
export async function regenerateMessage(
  messageId?: string,
  options: { background?: boolean } = {},
) {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId || s.streaming) return
  const targetId = messageId ?? [...s.messages].reverse().find((m) => !m.is_user)?.id
  if (!targetId) {
    toast('info', 'There is no reply to regenerate yet.')
    return
  }
  const target = s.messages.find((m) => m.id === targetId)
  const background = !!options.background
  const newSwipeIndex = target ? (target.swipes?.length ?? target.content ? target.swipes?.length ?? 1 : 1) : null
  const targetCharacter =
    (target?.extra?.character_id as string | undefined) ?? defaultGroupTarget(s)
  await runGeneration(
    chatId,
    targetId,
    () =>
      api_.generate({
        chat_id: chatId,
        generation_type: 'swipe',
        message_id: targetId,
        ...(background ? { background_swipe: true } : {}),
        ...generationFields(targetCharacter),
      }),
    { background, targetSwipeId: background ? newSwipeIndex : null, characterId: targetCharacter },
  )
}

export async function swipeMessage(messageId: string, direction: 'left' | 'right') {
  const state = appStore.get()
  const chatId = state.activeChatId
  // Saved swipes stay navigable while a generation runs; the renderer gates
  // live tokens to the exact swipe being generated.
  if (!chatId) return
  try {
    const updated = await api_.swipe(chatId, messageId, direction)
    appStore.set((s) => {
      const unseenSwipes = { ...s.unseenSwipes }
      delete unseenSwipes[messageId]
      return {
        messages: dedupeMessages(s.messages.map((m) => (m.id === messageId ? updated : m))),
        unseenSwipes,
      }
    })
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function editMessageContent(messageId: string, content: string) {
  const chatId = appStore.get().activeChatId
  if (!chatId) return
  try {
    const updated = await api_.updateMessage(chatId, messageId, { content })
    appStore.set((s) => ({
      messages: dedupeMessages(s.messages.map((m) => (m.id === messageId ? updated : m))),
    }))
    toast('ok', 'Message updated')
  } catch (err) {
    toast('error', errorMessage(err))
    void refreshMessages(chatId)
  }
}

function requestId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `lv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  }
}

/** Edit a user message and generate a fresh reply from it. */
export async function editAndSend(
  message: Message,
  content: string,
  options: { branch?: boolean } = {},
) {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId) return false
  const trimmed = content.trim()
  if (!trimmed) {
    toast('error', 'Message cannot be empty')
    return false
  }
  if (s.streaming) {
    toast('info', 'Wait for the current generation to finish.')
    return false
  }
  const branch = options.branch === true
  try {
    const result = await api_.editAndSend(chatId, {
      messageId: message.id,
      content: trimmed,
      expectedVersion: message.revision ?? 1,
      requestId: requestId(),
      branchChatOnEditAndSend: branch,
    })
    const branchId = result?.branchChatId
    // In in-place mode the server returns the current chat as branchChatId.
    const branched = branch && !!branchId && branchId !== chatId
    if (branched) {
      await openChat(branchId)
      void refreshRecentChats()
      toast('ok', 'Edited and sent in a new branch')
    } else {
      void refreshMessages(chatId)
      void refreshRecentChats()
      if (!branch) toast('ok', 'Edited and sent')
    }
    return true
  } catch (err) {
    toast('error', errorMessage(err))
    return false
  }
}

/** Continue the last assistant reply, appending to its current swipe. */
export async function continueGeneration() {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId || s.streaming) return
  const last = s.messages.at(-1)
  const target = last && !last.is_user ? last : null
  const targetCharacter =
    (target?.extra?.character_id as string | undefined) ?? defaultGroupTarget(s)
  appStore.set({
    streaming: {
      chatId,
      generationId: null,
      content: '',
      reasoning: '',
      targetMessageId: target?.id ?? null,
      characterId: targetCharacter,
      prefix: target ? messageText(target) : '',
      startedAt: Date.now(),
      pending: true,
    },
  })
  try {
    const res = await api_.continueGeneration({
      chat_id: chatId,
      ...(target ? { message_id: target.id } : {}),
      ...generationFields(targetCharacter),
    })
    if (appStore.get().activeChatId !== chatId) return
    appStore.set((st) =>
      st.streaming && st.streaming.chatId === chatId
        ? { streaming: { ...st.streaming, generationId: res.generationId, pending: false } }
        : st,
    )
  } catch (err) {
    appStore.set((st) => (st.streaming?.chatId === chatId ? { streaming: null } : st))
    toast('error', errorMessage(err))
    void refreshMessages(chatId)
  }
}

export async function setMessageHidden(message: Message, hidden: boolean) {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId) return
  const extra = { ...(message.extra ?? {}) }
  if (hidden) extra.hidden = true
  else delete extra.hidden
  try {
    const updated = await api_.updateMessage(chatId, message.id, { extra })
    appStore.set((st) => ({
      messages: dedupeMessages(st.messages.map((m) => (m.id === message.id ? updated : m))),
    }))
    if (hidden && s.activeChat?.metadata?.context_history_anchor_message_id === message.id) {
      const chat = await api_.patchMetadata(chatId, { context_history_anchor_message_id: null })
      appStore.set({ activeChat: chat })
    }
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function setContextAnchor(messageId: string | null) {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId) return
  try {
    const chat = await api_.patchMetadata(chatId, {
      context_history_anchor_message_id: messageId,
    })
    appStore.set({ activeChat: chat })
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function forkFromMessage(message: Message) {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId) return
  try {
    const branch = await api_.branchChat(chatId, message.id)
    await openChat(branch.id)
    void refreshRecentChats()
    toast('ok', `Forked at message #${message.index_in_chat}`)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function deleteSwipe(messageId: string, swipeIndex: number) {
  const s = appStore.get()
  const chatId = s.activeChatId
  if (!chatId) return
  try {
    const updated = await api_.deleteSwipe(chatId, messageId, swipeIndex)
    appStore.set((st) => ({
      messages: dedupeMessages(st.messages.map((m) => (m.id === messageId ? updated : m))),
    }))
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function refreshMessages(chatId = appStore.get().activeChatId) {
  if (!chatId) return
  try {
    const page = await api_.messages(chatId, { limit: 80, tail: true })
    if (appStore.get().activeChatId !== chatId) return
    appStore.set({ messages: dedupeMessages(page.data) })
    flushPendingMetrics()
  } catch {
    /* ignore */
  }
}

// GENERATION_METRICS_READY can arrive before the refresh that adds the new
// message, so remember the last few payloads and apply them when it lands.
const pendingMetricsByMessage = new Map<string, any>()

function patchMessageWithMetrics(message: Message, payload: any): Message {
  const extra = { ...(message.extra ?? {}) } as Record<string, any>
  const activeSwipe = typeof message.swipe_id === 'number' ? message.swipe_id : 0
  const swipeId = payload.swipeId ?? activeSwipe
  if (payload.generationMetrics) {
    const bySwipe = Array.isArray(extra.generationMetricsBySwipe) ? [...extra.generationMetricsBySwipe] : []
    bySwipe[swipeId] = payload.generationMetrics
    extra.generationMetricsBySwipe = bySwipe
    if (swipeId === activeSwipe) extra.generationMetrics = payload.generationMetrics
  }
  if (payload.tokenCount != null) {
    const bySwipe = Array.isArray(extra.tokenCountBySwipe) ? [...extra.tokenCountBySwipe] : []
    bySwipe[swipeId] = payload.tokenCount
    extra.tokenCountBySwipe = bySwipe
    if (swipeId === activeSwipe) extra.tokenCount = payload.tokenCount
  }
  return { ...message, extra }
}

function bufferPendingMetrics(payload: any) {
  pendingMetricsByMessage.delete(payload.messageId)
  pendingMetricsByMessage.set(payload.messageId, payload)
  while (pendingMetricsByMessage.size > 20) {
    const oldest = pendingMetricsByMessage.keys().next().value
    if (oldest === undefined) break
    pendingMetricsByMessage.delete(oldest)
  }
}

function flushPendingMetrics() {
  if (pendingMetricsByMessage.size === 0) return
  const s = appStore.get()
  if (s.messages.length === 0) return
  let changed = false
  const messages = s.messages.map((message) => {
    const payload = pendingMetricsByMessage.get(message.id)
    if (!payload) return message
    pendingMetricsByMessage.delete(message.id)
    changed = true
    return patchMessageWithMetrics(message, payload)
  })
  if (changed) appStore.set({ messages })
}

export async function deleteMessage(messageId: string) {
  const chatId = appStore.get().activeChatId
  if (!chatId) return
  try {
    await api_.deleteMessage(chatId, messageId)
    appStore.set((s) => ({ messages: s.messages.filter((m) => m.id !== messageId) }))
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function removeMessageAttachment(messageId: string, imageId: string) {
  const chatId = appStore.get().activeChatId
  if (!chatId) return
  try {
    const updated = await api_.removeAttachment(chatId, messageId, imageId)
    appStore.set((s) => ({
      messages: dedupeMessages(s.messages.map((m) => (m.id === messageId ? updated : m))),
    }))
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function renameActiveChat(name: string) {
  const chatId = appStore.get().activeChatId
  if (!chatId) return
  try {
    const chat = await api_.renameChat(chatId, name)
    appStore.set({ activeChat: chat })
    void refreshRecentChats()
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export function toggleMobileSidebar(open?: boolean) {
  const next = open ?? !appStore.get().mobileSidebarOpen
  appStore.set({ mobileSidebarOpen: next })
}

export function toggleSidebarCollapsed(next?: boolean) {
  const collapsed = next ?? !appStore.get().sidebarCollapsed
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch {
    /* storage may be unavailable; keep the toggle for this tab */
  }
  appStore.set({ sidebarCollapsed: collapsed })
}

export function setSidebarTab(tab: 'chats' | 'characters') {
  appStore.set({ sidebarTab: tab })
  if (tab === 'characters') loadCharacters()
}

export function selectCharacter(characterId: string | null) {
  appStore.set({ selectedCharacterId: characterId, characterChats: [], characterChatsLoading: !!characterId })
  if (characterId) {
    api_
      .characterChats(characterId)
      .then((chats) => {
        if (appStore.get().selectedCharacterId !== characterId) return
        appStore.set({
          characterChats: Array.isArray(chats) ? chats : [],
          characterChatsLoading: false,
        })
      })
      .catch(() => {
        if (appStore.get().selectedCharacterId === characterId) {
          appStore.set({ characterChats: [], characterChatsLoading: false })
        }
      })
  }
}

export function setDrawerTab(id: string | null) {
  appStore.set((s) => ({ drawerTabId: s.drawerTabId === id ? null : id, drawerOpen: s.drawerTabId === id ? false : true }))
}

export function closeDrawer() {
  appStore.set({ drawerTabId: null, drawerOpen: false })
}

/** Open/close the native Spatial Map pane, which is exclusive with the drawer. */
export function setSpatialMapOpen(open: boolean) {
  if (open) {
    appStore.set({
      mapOpen: true,
      drawerOpen: false,
      drawerTabId: null,
      mobileSidebarOpen: false,
    })
  } else {
    appStore.set({ mapOpen: false })
  }
}

export function scrollToBottom(force = true) {
  window.dispatchEvent(new CustomEvent('lv:scroll-bottom', { detail: { force } }))
}

// ─── WebSocket wiring ─────────────────────────────────────────────────────

let wsWired = false

function appendAt(base: string, token: string, offset?: number): { text: string; gap: boolean } {
  if (offset == null || offset <= base.length) {
    const start = offset == null ? 0 : Math.max(0, base.length - offset)
    return { text: base + token.slice(start), gap: false }
  }
  return { text: base + token, gap: true }
}

/** Move the live reply text onto the persisted message before the stream clears. */
function applyFinishedStream(
  message: Message,
  content: string,
  reasoning: string,
  reasoningDuration?: number,
): Message {
  const extra = { ...(message.extra ?? {}) } as Record<string, any>
  const active = typeof message.swipe_id === 'number' ? message.swipe_id : 0
  let swipes = message.swipes
  if (Array.isArray(swipes)) {
    swipes = [...swipes]
    swipes[active] = content
  }
  if (reasoning) {
    extra.reasoning = reasoning
    if (reasoningDuration != null) extra.reasoningDuration = reasoningDuration
  }
  return {
    ...message,
    content,
    ...(Array.isArray(swipes) ? { swipes } : {}),
    extra,
  }
}

function wireWs() {
  if (wsWired) return
  wsWired = true
  ws.onStatus((status) => appStore.set({ wsStatus: status }))

  ws.on('STREAM_TOKEN_RECEIVED', (payload) => {
    const s = appStore.get()
    const stream = s.streaming
    if (!stream || s.activeChatId !== payload.chatId) return
    if (payload.generationId && stream.generationId && payload.generationId !== stream.generationId) return
    if (!stream.generationId && payload.generationId) {
      stream.generationId = payload.generationId
    }
    if (payload.type === 'reasoning') {
      const next = appendAt(stream.reasoning, payload.token ?? '', payload.offset)
      appStore.set({
        streaming: {
          ...stream,
          reasoning: next.text,
          reasoningStartedAt: stream.reasoningStartedAt ?? Date.now(),
          generationId: stream.generationId,
        },
      })
    } else {
      const next = appendAt(stream.content, payload.token ?? '', payload.offset)
      const reasoningDuration =
        stream.reasoningDuration ??
        (stream.reasoningStartedAt ? Date.now() - stream.reasoningStartedAt : undefined)
      appStore.set({
        streaming: {
          ...stream,
          content: next.text,
          reasoningDuration,
          generationId: stream.generationId,
        },
      })
    }
  })

  ws.on('GENERATION_STARTED', (payload) => {
    const s = appStore.get()
    if (payload.chatId !== s.activeChatId) return
    const current = s.streaming
    if (current && current.generationId && current.generationId !== payload.generationId) return
    appStore.set({
      streaming: current
        ? {
            ...current,
            generationId: payload.generationId,
            targetMessageId: payload.targetMessageId ?? current.targetMessageId,
            targetSwipeId: payload.targetSwipeId ?? current.targetSwipeId ?? null,
            background: !!current.background || !!payload.backgroundSwipe,
            characterId: payload.characterId ?? current.characterId ?? null,
          }
        : {
            chatId: payload.chatId,
            generationId: payload.generationId,
            content: '',
            reasoning: '',
            targetMessageId: payload.targetMessageId ?? null,
            targetSwipeId: payload.targetSwipeId ?? null,
            background: !!payload.backgroundSwipe,
            characterId: payload.characterId ?? null,
            startedAt: Date.now(),
          },
    })
  })

  ws.on('GENERATION_IN_PROGRESS', (payload) => {
    const s = appStore.get()
    if (payload?.chatId !== s.activeChatId) return
    const current = s.streaming
    if (current && current.generationId && payload.generationId && current.generationId !== payload.generationId) return
    if (current) {
      appStore.set({
        streaming: {
          ...current,
          generationId: payload.generationId ?? current.generationId,
          targetMessageId: payload.targetMessageId ?? current.targetMessageId,
          targetSwipeId: payload.targetSwipeId ?? current.targetSwipeId ?? null,
          background: !!current.background || payload.backgroundSwipe === true,
          characterId: payload.characterId ?? current.characterId ?? null,
          reasoningStartedAt:
            current.reasoningStartedAt ??
            (typeof payload.reasoningStartedAt === 'number' ? payload.reasoningStartedAt : undefined),
        },
      })
    } else {
      // The start event may have been missed (reconnect, tab resume). Take the
      // identity from this event and let the recovery poll pull the content.
      appStore.set({
        streaming: {
          chatId: payload.chatId,
          generationId: payload.generationId ?? null,
          content: '',
          reasoning: '',
          targetMessageId: payload.targetMessageId ?? null,
          targetSwipeId: payload.targetSwipeId ?? null,
          background: payload.backgroundSwipe === true,
          characterId: payload.characterId ?? null,
          reasoningStartedAt:
            typeof payload.reasoningStartedAt === 'number' ? payload.reasoningStartedAt : undefined,
          pending: false,
          startedAt: Date.now(),
        },
      })
    }
    const clip = payload.contextClipStats
    if (clip?.enabled && clip.budgetInvalid) {
      const max = typeof clip.maxContext === 'number' ? clip.maxContext.toLocaleString() : '?'
      toast(
        'error',
        `Context size (${max}) is smaller than reserved response tokens — no history can fit. Raise Context Size or lower Max Tokens.`,
      )
    }
  })

  ws.on('GENERATION_METRICS_READY', (payload) => {
    if (!payload?.messageId) return
    const s = appStore.get()
    if (payload.chatId !== s.activeChatId) return
    const message = s.messages.find((item) => item.id === payload.messageId)
    if (!message) {
      bufferPendingMetrics(payload)
      return
    }
    appStore.set({
      messages: s.messages.map((item) =>
        item.id === payload.messageId ? patchMessageWithMetrics(item, payload) : item,
      ),
    })
  })

  ws.on('MESSAGE_SENT', (payload) => {
    const s = appStore.get()
    const chatId = payload.chatId
    const message: Message | undefined = payload.message
    if (!message) return
    if (chatId !== s.activeChatId) {
      void refreshRecentChats()
      return
    }
    const exists = s.messages.some((m) => m.id === message.id)
    if (exists) {
      appStore.set({ messages: dedupeMessages(s.messages.map((m) => (m.id === message.id ? message : m))) })
    } else {
      appStore.set({ messages: dedupeMessages([...s.messages, message]) })
    }
  })

  ws.on('MESSAGE_DELETED', (payload) => {
    const s = appStore.get()
    if (payload.chatId !== s.activeChatId) return
    appStore.set({ messages: s.messages.filter((m) => m.id !== payload.messageId) })
  })

  ws.on('MESSAGE_EDITED', (payload) => {
    const s = appStore.get()
    const message: Message | undefined = payload.message
    if (!message || payload.chatId !== s.activeChatId) return
    appStore.set({ messages: dedupeMessages(s.messages.map((m) => (m.id === message.id ? message : m))) })
  })

  ws.on('MESSAGE_SWIPED', (payload) => {
    const s = appStore.get()
    const message: Message | undefined = payload.message
    if (!message || payload.chatId !== s.activeChatId) return
    const unseenSwipes = { ...s.unseenSwipes }
    const backgroundTarget =
      s.streaming?.background && s.streaming.targetMessageId === message.id
    if (backgroundTarget && (payload.action === 'added' || payload.action === 'updated')) {
      const index = typeof payload.swipeId === 'number' ? payload.swipeId : message.swipe_id
      if (typeof index === 'number') unseenSwipes[message.id] = index
    } else if (payload.action === 'navigated' || payload.action === 'deleted') {
      delete unseenSwipes[message.id]
    }
    appStore.set({
      messages: dedupeMessages(s.messages.map((m) => (m.id === message.id ? message : m))),
      unseenSwipes,
    })
  })

  const finishGeneration = (payload: any, failed = false) => {
    const s = appStore.get()
    if (payload.chatId !== s.activeChatId) return
    if (s.streaming?.generationId && payload.generationId && s.streaming.generationId !== payload.generationId) return
    const stream = s.streaming
    const errored = !!payload.error || failed
    if (errored) {
      const text = payload.error || payload.errorMessage || 'Generation failed'
      toast('error', typeof text === 'string' ? text : 'Generation failed')
    }
    let unseenSwipes = s.unseenSwipes
    if (!errored && stream?.background && stream.targetMessageId) {
      const message = s.messages.find((m) => m.id === stream.targetMessageId)
      const index =
        typeof stream.targetSwipeId === 'number'
          ? stream.targetSwipeId
          : message
            ? Math.max(0, (message.swipes?.length ?? 1) - 1)
            : null
      // If the reader already navigated to the new swipe, it is not unseen.
      if (index != null && message?.swipe_id !== index) {
        unseenSwipes = { ...unseenSwipes, [stream.targetMessageId]: index }
      }
    }
    const wasBackground = !!stream?.background
    let messages = s.messages
    const finalContent =
      typeof payload.content === 'string' && payload.content.length > 0
        ? payload.content
        : stream?.content ?? ''
    const finalId =
      typeof payload.messageId === 'string' && payload.messageId
        ? payload.messageId
        : stream?.targetMessageId ?? null
    const finalMessage = finalId ? s.messages.find((message) => message.id === finalId) : undefined
    // Only hand off onto the swipe the reader is actually looking at. A
    // background swipe or a hidden target still gets its canonical copy from
    // refreshMessages below.
    const showingTarget = !stream?.targetSwipeId || finalMessage?.swipe_id === stream.targetSwipeId
    if (!wasBackground && finalMessage && showingTarget && finalContent) {
      const finalReasoningDuration =
        stream?.reasoningDuration ??
        (stream?.reasoningStartedAt ? Date.now() - stream.reasoningStartedAt : undefined)
      messages = s.messages.map((message) =>
        message.id === finalId
          ? applyFinishedStream(
              message,
              finalContent,
              stream?.reasoning ?? '',
              finalReasoningDuration,
            )
          : message,
      )
    }
    appStore.set({
      streaming: null,
      unseenSwipes,
      ...(messages !== s.messages ? { messages: dedupeMessages(messages) } : {}),
    })
    void refreshMessages(payload.chatId).then(() => {
      // A background swipe should not yank the reader away from what they read.
      if (!wasBackground) requestAnimationFrame(() => scrollToBottom(false))
    })
    void refreshRecentChats()
    void api_.acknowledgeGeneration(payload.chatId)
  }

  ws.on('GENERATION_ENDED', (payload) => finishGeneration(payload, false))
  ws.on('GENERATION_STOPPED', (payload) => finishGeneration(payload, false))

  ws.on('CHAT_DELETED', (payload) => {
    const deletedId = payload?.id ?? payload?.chatId
    if (deletedId && deletedId === appStore.get().activeChatId) closeChat()
    void refreshRecentChats()
  })
  ws.on('CHAT_CREATED', () => void refreshRecentChats())

  ws.on('CHAT_CHANGED', (payload) => {
    const changedId = payload?.chat?.id ?? payload?.chatId
    if (!changedId) return
    scheduleRecentChatsRefresh()
    const s = appStore.get()
    if (changedId !== s.activeChatId) return
    if (payload.chat) {
      const previous = s.activeChat
      appStore.set({ activeChat: payload.chat })
      const previousIds = JSON.stringify(previous?.metadata?.character_ids ?? [])
      const nextIds = JSON.stringify(payload.chat.metadata?.character_ids ?? [])
      const membershipChanged =
        previousIds !== nextIds ||
        previous?.metadata?.group !== payload.chat.metadata?.group ||
        JSON.stringify(previous?.metadata?.muted_character_ids ?? []) !==
          JSON.stringify(payload.chat.metadata?.muted_character_ids ?? [])
      if (membershipChanged) void refreshActiveCharacters(changedId)
      void syncResolvedPersona(changedId)
    } else {
      // Some backend emitters omit the full chat; fetch the snapshot without
      // replacing the message page.
      void refreshActiveCharacters(changedId).then(() => syncResolvedPersona(changedId))
    }
  })

  ws.on('CHAT_FORKED', () => scheduleRecentChatsRefresh())

  ws.on('PERSONA_CHANGED', (payload) => {
    const personaId = typeof payload?.id === 'string' ? payload.id : ''
    const s = appStore.get()
    if (payload?.deleted && personaId) {
      const remaining = s.personas.filter((persona) => persona.id !== personaId)
      appStore.set({ personas: remaining })
      const chatId = s.activeChatId
      if (chatId) void syncResolvedPersona(chatId)
      else if (s.activePersonaId === personaId) {
        const fallback = remaining.find((persona) => (persona as any).is_default)?.id ?? null
        appStore.set({ activePersonaId: fallback })
        if (fallback !== s.activePersonaId) void syncHostSetting('activePersonaId', fallback)
      }
      return
    }
    if (payload?.persona && typeof payload.persona.id === 'string') {
      const persona = payload.persona as Persona
      const exists = s.personas.some((item) => item.id === persona.id)
      appStore.set({
        personas: exists
          ? s.personas.map((item) => (item.id === persona.id ? { ...item, ...persona } : item))
          : [...s.personas, persona],
      })
      const chatId = s.activeChatId
      if (chatId) void syncResolvedPersona(chatId)
      return
    }
    schedulePersonasRefresh()
  })

  ws.on('CHARACTER_EDITED', (payload) => {
    const character = payload?.character
    if (!character?.id) {
      scheduleCharactersRefresh()
      return
    }
    const s = appStore.get()
    appStore.set({
      characters: s.characters.map((item) =>
        item.id === character.id
          ? {
              ...item,
              ...character,
              preview_description: character.description?.slice(0, 200) ?? item.preview_description,
            }
          : item,
      ),
      activeCharacters: s.activeCharacters.map((item) =>
        item.id === character.id ? { ...item, ...character } : item,
      ),
    })
    scheduleRecentChatsRefresh()
  })

  ws.on('CHARACTER_CREATED', (payload) => {
    const character = payload?.character
    if (character?.id) {
      const s = appStore.get()
      if (!s.characters.some((item) => item.id === character.id)) {
        appStore.set({
          characters: [
            ...s.characters,
            {
              id: character.id,
              name: character.name,
              preview_description: character.description?.slice(0, 200),
              image_id: character.image_id,
              avatar_path: character.avatar_path,
              tags: character.tags,
            },
          ],
        })
      }
    } else {
      scheduleCharactersRefresh()
    }
  })

  ws.on('CHARACTER_DELETED', (payload) => {
    const id = payload?.id
    if (!id) return
    const s = appStore.get()
    appStore.set({
      characters: s.characters.filter((item) => item.id !== id),
      activeCharacters: s.activeCharacters.filter((item) => item.id !== id),
    })
    scheduleRecentChatsRefresh()
  })

  ws.on('CHARACTER_AVATAR_CHANGED', () => {
    scheduleCharactersRefresh()
    scheduleRecentChatsRefresh()
    const chatId = appStore.get().activeChatId
    if (chatId) void refreshActiveCharacters(chatId)
  })

  ws.on('CHARACTER_LIBRARY_CHANGED', () => {
    scheduleCharactersRefresh()
    scheduleRecentChatsRefresh()
  })

  ws.on('PRESET_CHANGED', () => schedulePresetRegistryRefresh())
  ws.on('PRESET_DELETED', () => schedulePresetRegistryRefresh())
  ws.on('REGEX_SCRIPT_CHANGED', (payload) => {
    const script = payload?.script as RegexScript | undefined
    const id = script?.id ?? payload?.id
    if (!id) return
    appStore.set((s) => ({
      regexScripts: script
        ? [...s.regexScripts.filter((item) => item.id !== id), script]
        : s.regexScripts,
    }))
  })
  ws.on('REGEX_SCRIPT_DELETED', (payload) => {
    const id = payload?.id
    if (typeof id !== 'string' || !id) return
    appStore.set((s) => ({
      regexScripts: s.regexScripts.filter((item) => item.id !== id),
    }))
  })
  ws.on('CONNECTION_PROFILE_LOADED', () => scheduleConnectionsRefresh())

  ws.on('SETTINGS_UPDATED', (payload) => {
    const keys = hostSettingsUpdateKeys(payload)
    if (keys.length === 0) return
    if (keys.includes('activeChatId')) {
      const event = payload as { key?: string; value?: unknown }
      if (event.key === 'activeChatId' && 'value' in event) {
        knownHostActiveChatId = typeof event.value === 'string' ? event.value : null
      } else {
        // Bulk updates only carry keys; re-read when the tab is next in use.
        knownHostActiveChatId = undefined
      }
    }
    if (keys.some((key) => HOST_SETTING_RELOAD_KEYS.has(key))) scheduleHostSettingsResync()
  })

  ws.on('CHAT_SWITCHED', (payload) => {
    knownHostActiveChatId = typeof payload?.chatId === 'string' ? payload.chatId : null
  })

  ws.on('SPINDLE_TOAST', (payload) => {
    const text = payload?.message || payload?.text
    if (typeof text === 'string' && text) toast(payload?.type === 'error' ? 'error' : 'info', text)
  })

  ws.on('SPINDLE_THEME_OVERRIDES', (payload) => {
    const id = typeof payload?.extensionId === 'string' ? payload.extensionId : 'extension'
    if (payload?.overrides) extensionThemeOverrides.set(id, payload.overrides)
    else extensionThemeOverrides.delete(id)
    applyExtensionThemeOverrides()
  })

  // ── Reconnect / resume recovery ──
  // A socket can drop, or the tab can be suspended, while a generation is
  // running. Reconcile against the server pool so the stop button and the
  // final message cannot get stuck waiting for events that were missed.
  let recoveryInFlight: Promise<void> | null = null
  const recoverActiveGeneration = (reason: 'connect' | 'resume' | 'poll') => {
    if (recoveryInFlight) return recoveryInFlight
    const chatId = appStore.get().activeChatId
    if (!chatId) return Promise.resolve()
    recoveryInFlight = (async () => {
      try {
        const status = await api_.generateStatus(chatId)
        if (appStore.get().activeChatId !== chatId) return
        const local = appStore.get().streaming
        if (status?.active) {
          if (!local || local.chatId !== chatId) {
            appStore.set({
              streaming: {
                chatId,
                generationId: status.generationId ?? null,
                content: status.content ?? '',
                reasoning: status.reasoning ?? '',
                targetMessageId: status.targetMessageId ?? null,
                startedAt: status.startedAt ?? Date.now(),
                reasoningStartedAt: status.reasoningStartedAt,
                reasoningDuration: status.reasoningDurationMs,
                pending: false,
              },
            })
          } else if (reason !== 'poll') {
            const content = status.content ?? ''
            const reasoning = status.reasoning ?? ''
            appStore.set({
              streaming: {
                ...local,
                generationId: status.generationId ?? local.generationId,
                targetMessageId: status.targetMessageId ?? local.targetMessageId ?? null,
                content: content.length >= local.content.length ? content : local.content,
                reasoning: reasoning.length >= local.reasoning.length ? reasoning : local.reasoning,
                reasoningStartedAt: local.reasoningStartedAt ?? status.reasoningStartedAt,
                reasoningDuration: local.reasoningDuration ?? status.reasoningDurationMs,
                pending: false,
              },
            })
          }
          return
        }
        if (!local || local.chatId !== chatId) return
        const age = Date.now() - local.startedAt
        // A POST that has not reached the pool yet must not look finished.
        if (local.pending && age < 4000) return
        if (!local.generationId && age < 4000) return
        if (reason === 'poll' && age < 5000) return
        finishGeneration({ chatId, error: status?.error }, !!status?.error)
      } catch {
        /* transient; the next socket event, focus or poll retries */
      } finally {
        recoveryInFlight = null
      }
    })()
    return recoveryInFlight
  }

  ws.on('CONNECTED', (payload) => {
    if (payload?.peer || payload?.notificationOnly) return
    scheduleHostSettingsResync()
    void claimHostActiveChat()
    const chatId = appStore.get().activeChatId
    if (chatId) void refreshMessages(chatId)
    void recoverActiveGeneration('connect')
  })

  const resumeSync = () => {
    if (document.visibilityState === 'hidden') return
    void claimHostActiveChat()
    void recoverActiveGeneration('resume')
  }
  document.addEventListener('visibilitychange', resumeSync)
  window.addEventListener('focus', resumeSync)
  window.setInterval(() => {
    const state = appStore.get()
    if (state.streaming && !state.streaming.pending && state.streaming.chatId === state.activeChatId) {
      void recoverActiveGeneration('poll')
    }
  }, 4000)
}

/** Emit a `CONNECTED` style hook for the Spindle host (called from ws). */
export function currentChatSnapshot() {
  const s = appStore.get()
  return {
    chatId: s.activeChatId,
    characterId: s.activeChat?.character_id ?? null,
    messages: s.messages,
    streaming: s.streaming,
  }
}

export { characterAvatarUrl, messageText }
