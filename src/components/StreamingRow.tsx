import { useEffect, useMemo } from 'preact/hooks'
import { useStore } from '../lib/store'
import { appStore } from '../state/app'
import { Avatar } from './Avatar'
import { dispatchInterceptMatches, stripMessageTags } from '../spindle/messages'
import { useElapsedMs, useLiveMarkdown } from '../lib/liveView'
import { useNativePrismActive } from '../prism/useNativePrism'
import { formatDuration } from '../lib/format'
import { useScribeProgress } from '../lib/scribeProgress'
import { applyDisplayScripts } from '../lib/displayRegex'
import type { RegexScript } from '../lib/types'

/** Live generation bubble. Renders stripped text while streaming (no markdown churn per token). */
export function StreamingRow({ displayScripts }: { displayScripts?: RegexScript[] }) {
  const streaming = useStore(appStore, (s) => s.streaming)
  const scribeProgress = useScribeProgress()
  const characters = useStore(appStore, (s) => s.activeCharacters)
  const activeChat = useStore(appStore, (s) => s.activeChat)
  const content = streaming?.content ?? ''
  const reasoning = streaming?.reasoning ?? ''
  const reasoningStartedAt = streaming?.reasoningStartedAt
  const reasoningDuration = streaming?.reasoningDuration
  const messageId = streaming?.targetMessageId ?? undefined
  const displayed = useMemo(
    () => applyDisplayScripts(content, displayScripts, { isUser: false, depth: 0 }),
    [content, displayScripts],
  )
  const stripped = useMemo(
    () =>
      stripMessageTags(displayed, {
        messageId,
        chatId: streaming?.chatId,
        isUser: false,
        isStreaming: true,
      }),
    [displayed, messageId, streaming?.chatId],
  )
  const nativePaint = useNativePrismActive()
  const liveElapsedMs = useElapsedMs(
    reasoningStartedAt,
    !!streaming && !!reasoning && reasoningDuration == null,
  )
  useEffect(() => {
    dispatchInterceptMatches(stripped.matches)
  }, [stripped])
  if (!streaming) return null
  const isGroup = activeChat?.metadata?.group === true
  const character =
    (streaming.characterId && characters.find((item) => item.id === streaming.characterId)) ||
    (isGroup ? undefined : characters[0])
  const name = character?.name || (isGroup ? 'Character' : 'Character')
  const reasoningLabel =
    reasoningDuration != null
      ? `Thought for ${formatDuration(reasoningDuration)}`
      : reasoningStartedAt
        ? `Thinking for ${formatDuration(liveElapsedMs)}`
        : 'Reasoning'
  const liveHtml = useLiveMarkdown(stripped.content, !!streaming, {
    messageId: messageId ?? '',
    swipeId: streaming?.targetSwipeId ?? 0,
    isUser: false,
    authorName: name,
  })
  const avatarSrc = character
    ? character.image_id
      ? `/api/v1/images/${encodeURIComponent(character.image_id)}?size=sm`
      : character.avatar_path
        ? `/api/v1/characters/${encodeURIComponent(character.id)}/avatar`
        : null
    : null
  return (
    <article
      class="msg assistant streaming"
      data-component="BubbleMessage"
      data-part="streaming"
      data-message-id={messageId}
    >
      <div class="msg-head">
        <Avatar src={avatarSrc} name={name} size={26} />
        <span class="msg-name _name_">{name}</span>
        <span class="msg-time">
          {stripped.content
            ? 'writing…'
            : reasoning
              ? 'thinking…'
              : scribeProgress.active && scribeProgress.label
                ? `${scribeProgress.label}…`
                : 'starting…'}
        </span>
      </div>
      {reasoning && (
        <details class="reasoning">
          <summary>{reasoningLabel}</summary>
          <pre>{reasoning}</pre>
        </details>
      )}
      {liveHtml ? (
        <div
          class="msg-bubble"
          data-component="MessageContent"
          data-prism-native={nativePaint ? 'true' : undefined}
          data-prism-streaming="true"
          dangerouslySetInnerHTML={{ __html: liveHtml }}
        />
      ) : (
        <div class="msg-bubble" data-component="MessageContent">
          <span class="thinking-placeholder">
            {scribeProgress.active && scribeProgress.label ? `${scribeProgress.label}…` : '…'}
          </span>
        </div>
      )}
    </article>
  )
}
