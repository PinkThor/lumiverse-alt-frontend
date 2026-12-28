/**
 * Bootstraps native Prism mode.
 *
 * Called once from the shell. It reads the flag, and when the flag is on it
 * loads the chat's Prism config, the operator preferences, and compiles the
 * registry. It also watches the active chat so switching chats reloads the
 * context instead of leaving the previous chat's colors on the new bubbles.
 *
 * Reads only. This module never writes Prism storage and never calls a model;
 * everything it needs was already written by the installed extension.
 */

import { appStore } from '../state/app'
import { reconcileSpindleHost } from '../spindle/runtime'
import {
  clearPrismContext,
  loadNativeFlag,
  loadPrismContext,
  prismNativeStore,
  publishContext,
  setNativeFlag,
} from './native'

/** Scene character names for the active chat, in roster order. */
function sceneNamesFromState(): string[] {
  const state = appStore.get()
  const chat = state.activeChat
  const names: string[] = []
  if (chat?.character_id) {
    const primary = state.activeCharacters.find((character) => character.id === chat.character_id)
    if (primary?.name) names.push(primary.name)
  }
  for (const character of state.activeCharacters) {
    if (character.name && !names.includes(character.name)) names.push(character.name)
  }
  return names
}

/** The active persona, as the renderer needs it for candidate resolution. */
function personaFromState(): { id?: string; name?: string } | null {
  const state = appStore.get()
  const id = state.activePersonaId
  if (!id) return null
  const persona = state.personas.find((entry) => entry.id === id)
  return persona ? { id: persona.id, name: persona.name } : { id }
}

/**
 * Reloads the render context for the current chat.
 *
 * A no-op when the flag is off, so nothing about the non-native path changes.
 */
export async function refreshPrismContext(): Promise<void> {
  const state = prismNativeStore.get()
  if (!state.enabled) return
  const chat = appStore.get().activeChat
  if (!chat) {
    clearPrismContext()
    return
  }
  prismNativeStore.set({ loading: true, chatId: chat.id, error: null })
  try {
    const context = await loadPrismContext({
      chatId: chat.id,
      chatMetadata: chat.metadata,
      sceneNames: sceneNamesFromState(),
      persona: personaFromState(),
    })
    // The active chat (or the flag) may have changed while the context was
    // loading. Never publish a stale chat's colors onto the new chat.
    if (!prismNativeStore.get().enabled) return
    if (appStore.get().activeChat?.id !== chat.id) return
    publishContext(context)
  } catch (err) {
    if (!prismNativeStore.get().enabled) return
    if (appStore.get().activeChat?.id !== chat.id) return
    prismNativeStore.set({
      loading: false,
      error: err instanceof Error ? err.message : 'Prism context could not be loaded',
    })
  }
}

/**
 * Turns native mode on or off and reconciles what is mounted.
 *
 * Enabling suppresses the Prism extension frontend and reloads the context.
 * Disabling does the reverse: the extension frontend returns, and since it
 * repaints from the same storage the user's colors come back unchanged.
 */
export async function toggleNativePrism(enabled: boolean): Promise<void> {
  prismNativeStore.set({ enabled })
  await setNativeFlag(enabled)
  if (enabled) {
    // Suppress and tear down the Spindle Prism extension *before* publishing
    // the native context. Publishing first would leave a window in which both
    // painters own the same bubble.
    await reconcileSpindleHost()
    await refreshPrismContext()
  } else {
    // Stop native painting before the extension frontend mounts again.
    clearPrismContext()
    await reconcileSpindleHost()
  }
}

// Last chat whose context was loaded, so a chat switch and an unrelated store
// update are told apart.
let lastChatId: string | null = null
let unsubscribe: (() => void) | null = null

/**
 * Reads the flag and loads the context. Must complete before the Spindle host
 * reconciles, otherwise the Prism extension can mount for one turn and paint a
 * bubble that the native renderer is about to own.
 */
export async function bootNativePrism(): Promise<void> {
  const enabled = await loadNativeFlag()
  prismNativeStore.set({ enabled })
  if (!enabled) return
  const chat = appStore.get().activeChat
  if (chat) {
    lastChatId = chat.id
    await refreshPrismContext()
  }
}

/** Subscribes to chat changes. Call once, after {@link bootNativePrism}. */
export function startNativePrism(): () => void {
  if (unsubscribe) return unsubscribe
  unsubscribe = appStore.subscribe(() => {
    const state = prismNativeStore.get()
    if (!state.enabled) return
    const chat = appStore.get().activeChat
    const chatId = chat?.id ?? null
    if (chatId === lastChatId) return
    lastChatId = chatId
    void refreshPrismContext()
  })
  // The active chat may have changed while bootNativePrism was awaiting its
  // first context. Catch that up now that the subscription is live.
  const chat = appStore.get().activeChat
  const chatId = chat?.id ?? null
  if (chatId !== lastChatId) {
    lastChatId = chatId
    void refreshPrismContext()
  }
  return unsubscribe
}

/** Test hook: drop the subscription and reset the store. */
export function stopNativePrism(): void {
  unsubscribe?.()
  unsubscribe = null
  lastChatId = null
  prismNativeStore.set({ enabled: false })
  clearPrismContext()
}
