/**
 * Native Prism rendering for one bubble.
 *
 * Extracted from the hook so the whole decision is testable without Preact:
 * given a message, the store's context, and whether it is streaming, this
 * returns the HTML the bubble should display.
 *
 * Fallback is explicit at every step. Native mode off, no context, Prism itself
 * disabled in its own preferences, or a plan with nothing to paint all return
 * plain `renderMarkdown` output — the same string the app produced before this
 * feature existed.
 */

import { healBrokenTagBreaks, renderMarkdown, sanitizeBodyHtml } from '../lib/markdown'
import { configKeyFor, modelForMessage, planForMessage, prismNativeStore } from './native'
import { renderNative, type NativeRenderResult } from './html'
import type { DialogueRenderModel } from './adapter'

export interface BubbleRenderInput {
  messageId: string
  swipeId: number
  /** Message revision; part of the invalidation key. */
  revision: number
  /** Stored content for the active swipe, after display scripts. */
  content: string
  isUser: boolean
  messageAuthorName?: string | null
  streaming: boolean
}

export interface BubbleRenderOutput {
  html: string
  /** True when native mode produced the HTML. */
  native: boolean
  /** True when at least one span was painted. */
  painted: boolean
}

/**
 * Renders a bubble. Deterministic and side-effect free apart from the plan
 * cache, which is keyed on the inputs that can change a plan.
 */
export function renderBubble(input: BubbleRenderInput): BubbleRenderOutput {
  const state = prismNativeStore.get()
  if (!state.enabled || !state.ready) {
    return { html: renderMarkdown(input.content), native: false, painted: false }
  }
  const model = modelForMessage({
    messageId: input.messageId,
    swipeId: input.swipeId,
    revision: input.revision,
    content: input.content,
    isUser: input.isUser,
    messageAuthorName: input.messageAuthorName,
    streaming: input.streaming,
  })
  if (!model || model.segments.length === 0) {
    return { html: renderMarkdown(input.content), native: false, painted: false }
  }
  const result: NativeRenderResult = renderNative(input.content, model, healBrokenTagBreaks)
  if (!result.painted) return { html: sanitizeBodyHtml(result.html), native: false, painted: false }
  // One sanitize pass over the finished string. The allowlist keeps the
  // `data-prism-*` contract, and the shared hook strips every style attribute
  // back to validated paint.
  return { html: sanitizeBodyHtml(result.html, { prism: true }), native: true, painted: true }
}

/**
 * Builds (or reuses) the plan for a message without rendering it.
 *
 * Exposed so tests and the cache-invalidation assertions can observe that a
 * committed message is planned once, while a streaming one is never cached.
 */
export function planForBubble(
  input: Omit<BubbleRenderInput, 'streaming'> & { streaming?: boolean },
): DialogueRenderModel | null {
  const state = prismNativeStore.get()
  if (!state.enabled || !state.ready) return null
  const streaming = input.streaming === true
  return planForMessage({
    fingerprint: [
      state.chatId ?? '',
      input.messageId,
      input.swipeId,
      input.revision,
      input.content,
      configKeyFor(state),
      streaming ? 's' : 'f',
    ].join('|'),
    streaming,
    build: () => {
      const model = modelForMessage({
        messageId: input.messageId,
        swipeId: input.swipeId,
        revision: input.revision,
        content: input.content,
        isUser: input.isUser,
        messageAuthorName: input.messageAuthorName,
        streaming,
      })
      if (!model) throw new Error('no prism model')
      return model
    },
  })
}
