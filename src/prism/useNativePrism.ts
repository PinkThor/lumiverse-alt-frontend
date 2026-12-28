/**
 * The one hook the components use to reach native Prism rendering.
 *
 * It returns the HTML a bubble should show. When native mode is off — the
 * default — it returns the plain `renderMarkdown` output unchanged, so every
 * non-Prism path in the app behaves exactly as it did before this feature.
 *
 * The plan is recomputed only when an input that can change it changes:
 * message content, swipe, revision, the Prism config, or streaming state. A
 * committed message is planned once and cached; a streaming reply re-plans per
 * animation frame because its content genuinely changes that often, and is
 * never cached.
 */

import { useMemo } from 'preact/hooks'
import { useStore } from '../lib/store'
import { renderBubble } from './renderBubble'
import { prismNativeStore } from './native'

export interface NativeRenderInput {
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

export interface NativeRenderOutput {
  html: string
  /** True when native mode produced the HTML. */
  native: boolean
}

export function useNativePrismHtml(input: NativeRenderInput): NativeRenderOutput {
  const enabled = useStore(prismNativeStore, (state) => state.enabled)
  const ready = useStore(prismNativeStore, (state) => state.ready)
  const revision = useStore(prismNativeStore, (state) => state.revision)

  const native = useMemo(() => {
    if (!enabled || !ready) return null
    const result = renderBubble({
      messageId: input.messageId,
      swipeId: input.swipeId,
      revision: input.revision,
      content: input.content,
      isUser: input.isUser,
      messageAuthorName: input.messageAuthorName,
      streaming: input.streaming,
    })
    return result.native ? result.html : null
  }, [
    enabled,
    ready,
    revision,
    input.messageId,
    input.swipeId,
    input.revision,
    input.content,
    input.isUser,
    input.messageAuthorName,
    input.streaming,
  ])

  // Inactive mode does no work at all: the caller keeps its own plain HTML, so
  // the disabled path stays byte-identical to the pre-feature behaviour.
  return { html: native ?? '', native: native !== null }
}

/** True when native rendering currently owns the message body. */
export function useNativePrismActive(): boolean {
  const enabled = useStore(prismNativeStore, (state) => state.enabled)
  const ready = useStore(prismNativeStore, (state) => state.ready)
  return enabled && ready
}
