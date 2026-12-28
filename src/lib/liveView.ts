import { useEffect, useState } from 'preact/hooks'
import { renderMarkdown } from './markdown'
import { renderBubble } from '../prism/renderBubble'
import { prismNativeStore } from '../prism/native'

/**
 * Render Markdown for the live reply, at most once per animation frame.
 * Rendering the same HTML while streaming that the persisted message will
 * show keeps the final hand-off from reflowing the whole bubble.
 *
 * When native Prism mode is on, the paint is produced for the same frame's
 * text. This is one message being planned, not the transcript being rescanned:
 * the plan is keyed on that message's own content, and streaming plans are
 * never cached, so history is not touched at all while tokens arrive.
 */
export function useLiveMarkdown(
  text: string,
  active: boolean,
  native?: { messageId: string; swipeId: number; isUser: boolean; authorName?: string | null },
): string {
  const [html, setHtml] = useState('')
  useEffect(() => {
    if (!active || !text) {
      setHtml('')
      return
    }
    let frame = 0
    frame = requestAnimationFrame(() => {
      const state = prismNativeStore.get()
      if (native && state.enabled && state.ready) {
        const result = renderBubble({
          messageId: native.messageId,
          swipeId: native.swipeId,
          revision: 0,
          content: text,
          isUser: native.isUser,
          messageAuthorName: native.authorName ?? null,
          streaming: true,
        })
        if (result.native) {
          setHtml(result.html)
          return
        }
      }
      setHtml(renderMarkdown(text))
    })
    return () => cancelAnimationFrame(frame)
  }, [text, active, native?.messageId, native?.swipeId, native?.isUser, native?.authorName])
  return html
}

/** Epoch-millisecond timer, ticking once a second only while active. */
export function useElapsedMs(startedAt: number | undefined, active: boolean): number {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!active || !startedAt) {
      setElapsed(0)
      return
    }
    const tick = () => setElapsed(Math.max(0, Date.now() - startedAt))
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [active, startedAt])
  return elapsed
}
