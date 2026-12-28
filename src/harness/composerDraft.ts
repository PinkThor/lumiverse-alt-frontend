/**
 * Composer draft reconciliation.
 *
 * The composer keeps a local editor value for responsiveness while the harness
 * store keeps the durable draft. MainView keeps ChatView (and therefore the
 * composer) mounted across chat switches, so the local value must be
 * reconciled whenever the active chat or the store draft changes. This module
 * is the pure decision behind that reconciliation so the rules can be tested
 * without a DOM.
 */

export interface ComposerDraftSnapshot {
  /** The chat the composer is currently showing. */
  activeChatId: string | null
  /** Whether the harness feature is enabled; the store draft is only live then. */
  harnessEnabled: boolean
  /** The durable draft text in the harness store. */
  storeDraft: string
  /** The chat the durable draft belongs to, or null when it was cleared. */
  storeDraftChatId: string | null
  /** The chat the durable draft belonged to before this change. */
  previousStoreDraftChatId: string | null
  /** The local editor value before reconciliation. */
  localText: string
  /** The chat the local editor value was showing before this change. */
  localChatId: string | null
}

/**
 * Decide the local editor value for the active chat.
 *
 * Returns `null` when the local value should be left alone. The store is the
 * durable copy, so it wins whenever it holds a draft for the active chat. A
 * chat switch always drops the previous chat's local text, and a store draft
 * that was cleared for the active chat (for example by a late reply) clears
 * the local text too.
 */
export function reconcileComposerDraft(snapshot: ComposerDraftSnapshot): string | null {
  const {
    activeChatId,
    harnessEnabled,
    storeDraft,
    storeDraftChatId,
    previousStoreDraftChatId,
    localText,
    localChatId,
  } = snapshot
  const chatChanged = localChatId !== activeChatId

  if (chatChanged) {
    // Never carry the previous chat's text into the new chat. Restore the new
    // chat's durable draft when the store has one.
    if (harnessEnabled && storeDraftChatId === activeChatId) {
      return storeDraft === localText ? null : storeDraft
    }
    return localText === '' ? null : ''
  }

  if (!harnessEnabled) return null

  if (storeDraftChatId === activeChatId) {
    // The store holds the draft for this chat: it is the source of truth.
    return storeDraft === localText ? null : storeDraft
  }

  if (storeDraftChatId === null && previousStoreDraftChatId === activeChatId) {
    // The store draft for this chat was cleared (a late reply accepted the
    // submitted text). The local editor must not keep the stale text.
    return localText === '' ? null : ''
  }

  return null
}
