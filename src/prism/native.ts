/**
 * Native Prism mode: the feature flag, the data it needs, and the cache.
 *
 * Scope, stated plainly: this module never generates text, never calls a model,
 * and never writes Prism storage. It reads the config the installed Prism
 * extension already wrote — `lumi_dialogue_colors_v1` on the chat and
 * `prism_preferences_v1` in the operator's global variables — normalizes it
 * with the vendored core, and compiles the registry the renderer paints from.
 *
 * The flag is a host setting (`prismNativeRender`), off by default. When it is
 * off, nothing here runs and the Spindle Prism extension keeps owning the
 * message body exactly as before. When it is on, the extension frontend is
 * excluded from loading (see `suppressedExtensionIdentifiers`), because two
 * painters on one bubble is the failure mode this flag exists to prevent.
 */

import { api_ } from '../api/app'
import { createStore } from '../lib/store'
import {
  CONFIG_VAR,
  GLOBAL_PREFS_VAR,
  compileRegistry,
  safeConfig,
  safeGlobalState,
  type CompiledRegistry,
  type PrismConfig,
  type PrismGlobalState,
} from './core/index'
import { buildModel, type PrismPlanInput } from './plan'
import type { DialogueRenderModel } from './adapter'

/** Settings key holding the flag. Deliberately host-owned, not Prism's. */
export const NATIVE_FLAG_KEY = 'prismNativeRender'

/** Identifier of the installed extension this mode replaces. */
export const EXTENSION_IDENTIFIER = 'prism'

export interface PrismNativeState {
  /** The flag, as last read from or written to the host. */
  enabled: boolean
  /** True once config, preferences and registry have loaded at least once. */
  ready: boolean
  /** True while the initial read is in flight. */
  loading: boolean
  chatId: string | null
  config: PrismConfig | null
  global: PrismGlobalState | null
  registry: CompiledRegistry | null
  sceneNames: string[]
  personaId: string | null
  personaName: string | null
  /** Bumped whenever relevant config changes, so plans recompute. */
  revision: number
  error: string | null
}

export const prismNativeStore = createStore<PrismNativeState>({
  enabled: false,
  ready: false,
  loading: false,
  chatId: null,
  config: null,
  global: null,
  registry: null,
  sceneNames: [],
  personaId: null,
  personaName: null,
  revision: 0,
  error: null,
})

/**
 * Extensions the spindle host must not load while native mode owns the bubble.
 *
 * The host reads this when it reconciles the extension list, so turning the flag
 * on stops the extension frontend from mounting — there is no window in which
 * both painters are active on the same message.
 */
export function suppressedExtensionIdentifiers(): string[] {
  return prismNativeStore.get().enabled ? [EXTENSION_IDENTIFIER] : []
}

/** Parses a stored JSON string variable, tolerating anything. */
function parseVariable(value: unknown): unknown {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

/** Reads the chat-scoped Prism config out of the chat's own metadata. */
export function configFromChatMetadata(metadata: Record<string, unknown> | null | undefined): unknown {
  const variables = metadata?.chat_variables
  if (!variables || typeof variables !== 'object') return null
  return parseVariable((variables as Record<string, unknown>)[CONFIG_VAR])
}

/**
 * Reads the operator-scoped preferences.
 *
 * Prism's global variables live in the host setting `macro_variables_global`, so
 * this is a settings read, not an extension callback. A missing or malformed
 * value normalizes to defaults, which is what the extension would do too.
 */
export async function loadGlobalPreferences(): Promise<PrismGlobalState> {
  try {
    const row = await api_.getSetting('macro_variables_global')
    const value = row?.value
    if (value && typeof value === 'object') {
      return safeGlobalState(parseVariable((value as Record<string, unknown>)[GLOBAL_PREFS_VAR]))
    }
  } catch {
    /* preferences are optional: defaults paint nothing */
  }
  return safeGlobalState(null)
}

/** Everything the renderer needs for one chat, or nulls while disabled. */
export interface PrismChatContext {
  chatId: string
  config: PrismConfig
  global: PrismGlobalState
  registry: CompiledRegistry
  sceneNames: string[]
  personaId: string | null
  personaName: string | null
  revision: number
}

/**
 * Loads the render context for a chat.
 *
 * Called on chat open and whenever the flag or preferences change. Everything is
 * resolved here so rendering stays a pure function of the store.
 */
export async function loadPrismContext(input: {
  chatId: string
  chatMetadata: Record<string, unknown> | null | undefined
  sceneNames: readonly string[]
  persona: { id?: string; name?: string } | null
}): Promise<PrismChatContext> {
  const global = await loadGlobalPreferences()
  const config = safeConfig(configFromChatMetadata(input.chatMetadata), {
    preferredEngine: global.preferences.preferredEngine,
  })
  const registry = compileRegistry(config, input.persona ?? null)
  return {
    chatId: input.chatId,
    config,
    global,
    registry,
    sceneNames: [...input.sceneNames],
    personaId: input.persona?.id ?? null,
    personaName: input.persona?.name ?? null,
    revision: 1,
  }
}

/** Publishes a loaded context into the store. */
export function publishContext(context: PrismChatContext, options: { enabled?: boolean } = {}): void {
  const current = prismNativeStore.get()
  const sameChat = current.chatId === context.chatId
  const configChanged = JSON.stringify(current.config) !== JSON.stringify(context.config)
  const prefsChanged = JSON.stringify(current.global?.preferences) !== JSON.stringify(context.global.preferences)
  prismNativeStore.set({
    enabled: options.enabled ?? current.enabled,
    ready: true,
    loading: false,
    chatId: context.chatId,
    config: context.config,
    global: context.global,
    registry: context.registry,
    sceneNames: context.sceneNames,
    personaId: context.personaId,
    personaName: context.personaName,
    revision: sameChat && !configChanged && !prefsChanged ? current.revision : current.revision + 1,
    error: null,
  })
}

/** Clears the context when a chat closes or the flag turns off. */
export function clearPrismContext(): void {
  prismNativeStore.set({
    ready: false,
    loading: false,
    chatId: null,
    config: null,
    global: null,
    registry: null,
    sceneNames: [],
    personaId: null,
    personaName: null,
    error: null,
  })
  planCache.clear()
}

/** Reads the flag; a missing setting means "off", never "on". */
export async function loadNativeFlag(): Promise<boolean> {
  try {
    const row = await api_.getSetting(NATIVE_FLAG_KEY)
    return row?.value === true
  } catch {
    return false
  }
}

/** Persists the flag and mirrors it into the store. */
export async function setNativeFlag(enabled: boolean): Promise<void> {
  prismNativeStore.set({ enabled, revision: prismNativeStore.get().revision + 1 })
  if (!enabled) clearPrismContext()
  try {
    await api_.setSetting(NATIVE_FLAG_KEY, enabled)
  } catch {
    /* the store already reflects the intent; the host setting is best effort */
  }
}

// ─── Plan cache ───────────────────────────────────────────────────────────

/**
 * Key parts that make a plan stale.
 *
 * Content, swipe and revision come from the message. Config and preference
 * changes bump `configKey`. Streaming is included because the streaming solid
 * fallback changes the paint, and because a streaming plan is never cached.
 */
export interface PlanKeyInput {
  chatId: string
  messageId: string
  swipeId: number
  revision: number
  content: string
  configKey: string
  streaming: boolean
}

const PLAN_CACHE_LIMIT = 400
const planCache = new Map<string, DialogueRenderModel>()

/** Content is hashed with the same FNV-1a the core uses, so keys stay short. */
function hashKey(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

export function planKey(input: PlanKeyInput): string {
  return [
    input.chatId,
    input.messageId,
    input.swipeId,
    input.revision,
    hashKey(input.content),
    input.configKey,
    input.streaming ? 's' : 'f',
  ].join('|')
}

/**
 * Config revision string.
 *
 * Only the fields that can change paint are included: the engine, the attribution
 * mode, the thought mode, the existing-style policy, and the bindings. A modal
 * preference or a modal size cannot change a plan, so it must not invalidate one.
 */
export function configKeyFor(state: PrismNativeState): string {
  if (!state.config || !state.global) return 'none'
  const prefs = state.global.preferences
  return JSON.stringify({
    engine: state.config.engine,
    autoUserMode: state.config.autoUserMode,
    personaInCast: state.config.personaInCast,
    bindings: state.config.bindings,
    mode: prefs.domAttributionMode,
    thoughts: prefs.thoughtDetection,
    existing: prefs.existingStylePolicy,
    evidence: prefs.useExistingAsEvidence,
    uncertain: prefs.markUncertain,
    enabled: prefs.prismEnabled,
    scene: state.sceneNames,
    persona: state.personaId,
  })
}

/**
 * Returns a cached model or computes one.
 *
 * Streaming messages bypass the cache entirely: their content changes on every
 * token, so a cache entry would be garbage by the next frame. Committed messages
 * are cached, which is what keeps a scroll through history from re-planning
 * every bubble.
 */
export function planForMessage(input: {
  fingerprint: string
  streaming: boolean
  build: () => DialogueRenderModel
}): DialogueRenderModel {
  if (input.streaming) return input.build()
  const cached = planCache.get(input.fingerprint)
  if (cached) return cached
  const model = input.build()
  if (planCache.size >= PLAN_CACHE_LIMIT) {
    const oldest = planCache.keys().next().value
    if (oldest) planCache.delete(oldest)
  }
  planCache.set(input.fingerprint, model)
  return model
}

/** Test hook: drop cached plans. */
export function resetPlanCache(): void {
  planCache.clear()
}

/** Current cache size, for tests that assert caching behaviour. */
export function planCacheSize(): number {
  return planCache.size
}

/**
 * Builds the model for one message from the published context.
 *
 * Returns null when native mode is off or the context is not ready, which is the
 * signal for the caller to fall back to the plain path.
 */
export function modelForMessage(input: {
  messageId: string
  swipeId: number
  revision: number
  content: string
  isUser: boolean
  messageAuthorName?: string | null
  streaming: boolean
}): DialogueRenderModel | null {
  const state = prismNativeStore.get()
  if (!state.enabled || !state.ready || !state.config || !state.global || !state.registry) return null
  if (state.global.preferences.prismEnabled === false) return null
  const planInput: PrismPlanInput = {
    messageId: input.messageId,
    swipeId: input.swipeId,
    isUser: input.isUser,
    content: input.content,
    config: state.config,
    registry: state.registry,
    preferences: state.global.preferences,
    sceneNames: state.sceneNames,
    persona: state.personaId ? { id: state.personaId, name: state.personaName ?? undefined } : null,
    messageAuthorName: input.messageAuthorName ?? null,
  }
  const fingerprint = planKey({
    chatId: state.chatId ?? '',
    messageId: input.messageId,
    swipeId: input.swipeId,
    revision: input.revision,
    content: input.content,
    configKey: configKeyFor(state),
    streaming: input.streaming,
  })
  return planForMessage({
    fingerprint,
    streaming: input.streaming,
    build: () => buildModel({ ...planInput, streaming: input.streaming }),
  })
}
