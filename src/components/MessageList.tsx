import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useStore } from '../lib/store'
import { appStore } from '../state/app'
import { api_, messageText } from '../api/app'
import { selectDisplayScripts } from '../lib/displayRegex'
import { MessageRow } from './MessageRow'
import { GroupMemberBar } from './GroupMemberBar'
import { StreamingRow } from './StreamingRow'
import { replayMessageInjections } from '../spindle/dom'
import { replayWidgets } from '../spindle/messages'
import { replayDecorators } from '../spindle/decorators'

/** Distance from the tail that still counts as "reading the bottom". */
const STICK_THRESHOLD = 96
const BOTTOM_EPSILON = 12

function ArrowDownIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M12 5v14" />
      <path d="m19 12-7 7-7-7" />
    </svg>
  )
}

export function MessageList() {
  const chatId = useStore(appStore, (s) => s.activeChatId)
  const messages = useStore(appStore, (s) => s.messages)
  const characters = useStore(appStore, (s) => s.activeCharacters)
  const activeChat = useStore(appStore, (s) => s.activeChat)
  const loading = useStore(appStore, (s) => s.messagesLoading)
  const streaming = useStore(appStore, (s) => s.streaming)
  const regexScripts = useStore(appStore, (s) => s.regexScripts)
  const activeLoomPresetId = useStore(appStore, (s) => s.activeLoomPresetId)
  const streamingTarget = streaming?.targetMessageId ?? null
  const streamingActive = !!streaming
  const streamingLen = (streaming?.content.length ?? 0) + (streaming?.reasoning.length ?? 0)

  const scrollerRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const lastChatRef = useRef<string | null>(null)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [earlierError, setEarlierError] = useState<string | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const rafRef = useRef(0)

  const isGroup = activeChat?.metadata?.group === true
  const characterById = new Map(characters.map((item) => [item.id, item]))
  const displayCharacterId = activeChat?.character_id ?? characters[0]?.id ?? null
  const displayScripts = useMemo(
    () =>
      selectDisplayScripts(regexScripts, {
        chatId,
        characterId: displayCharacterId,
        presetId: activeLoomPresetId,
      }),
    [regexScripts, chatId, displayCharacterId, activeLoomPresetId],
  )
  const targetInList = !!streamingTarget && messages.some((m) => m.id === streamingTarget)
  const visibleKey = messages.map((m) => m.id).join('|')

  const scrollToBottom = () => {
    const el = scrollerRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }

  const scheduleScrollToBottom = () => {
    cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(scrollToBottom)
  }

  // Pin to the tail when a chat opens or content grows, unless the reader
  // deliberately scrolled up. Runs after layout so freshly rendered history is
  // measured at its real height instead of landing mid-conversation.
  useLayoutEffect(() => {
    if (lastChatRef.current !== chatId) {
      lastChatRef.current = chatId
      stickRef.current = true
      setAtBottom(true)
      setEarlierError(null)
      scheduleScrollToBottom()
      return
    }
    if (!stickRef.current) return
    // Scroll before paint; a deferred requestFrame leaves one painted frame at
    // the old offset, which reads as the transcript leaping after every chunk.
    scrollToBottom()
  }, [chatId, messages, streamingLen])

  // Late layout growth (fonts, avatars, injected HTML, a long message realizing
  // its height) must not leave the reader stranded above the newest message.
  useEffect(() => {
    const el = scrollerRef.current
    const inner = el?.firstElementChild
    if (!el || !inner || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (stickRef.current) scrollToBottom()
    })
    observer.observe(inner)
    return () => observer.disconnect()
  }, [chatId])

  // Re-attach extension injections/widgets after message DOM is replaced.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      replayMessageInjections()
      replayWidgets()
      replayDecorators()
    })
    return () => cancelAnimationFrame(raf)
  }, [chatId, visibleKey])

  useEffect(() => {
    const onForce = (event: Event) => {
      const force = (event as CustomEvent<{ force?: boolean }>).detail?.force !== false
      if (force) stickRef.current = true
      if (!stickRef.current) return
      setAtBottom(true)
      scrollToBottom()
    }
    window.addEventListener('lv:scroll-bottom', onForce)
    return () => {
      window.removeEventListener('lv:scroll-bottom', onForce)
      cancelAnimationFrame(rafRef.current)
    }
  }, [])

  function onScroll(e: Event) {
    const el = e.currentTarget as HTMLDivElement
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    stickRef.current = distance < STICK_THRESHOLD
    const bottom = distance <= BOTTOM_EPSILON
    setAtBottom((prev) => (prev === bottom ? prev : bottom))
  }

  function jumpToBottom() {
    stickRef.current = true
    setAtBottom(true)
    scrollToBottom()
    // One more pass catches content that sized after the first paint.
    requestAnimationFrame(scrollToBottom)
  }

  const first = messages[0]
  const canLoadEarlier = !!first && first.index_in_chat > 0

  async function loadEarlier() {
    if (!chatId || !first || loadingEarlier) return
    setLoadingEarlier(true)
    setEarlierError(null)
    const el = scrollerRef.current
    const prevHeight = el?.scrollHeight ?? 0
    try {
      const page = await api_.messagesBefore(chatId, { index: first.index_in_chat, id: first.id }, 40)
      if (appStore.get().activeChatId !== chatId) return
      appStore.set((s) => {
        const seen = new Set(s.messages.map((m) => m.id))
        const prepend = page.data.filter((m) => !seen.has(m.id))
        return { messages: [...prepend, ...s.messages] }
      })
      requestAnimationFrame(() => {
        const node = scrollerRef.current
        if (node) node.scrollTop += node.scrollHeight - prevHeight
      })
    } catch (err) {
      setEarlierError(err instanceof Error ? err.message : 'Could not load earlier messages')
    } finally {
      setLoadingEarlier(false)
    }
  }

  return (
    <>
      <div
        class="messages"
        id="message-scroller"
        ref={scrollerRef}
        onScroll={onScroll}
        data-component="MessageList"
        {...(isGroup ? { 'data-group-chat': 'true' } : {})}
        data-lumiverse-surface="chat-body"
      >
        <div class="messages-inner chatColumnInner">
          <span data-spindle-mount="chat_stream_before" data-spindle-scope="chat" style="display:contents" />
          <GroupMemberBar />
          {canLoadEarlier && (
            <div class="load-earlier-row">
              <button class="btn small" onClick={() => void loadEarlier()} disabled={loadingEarlier}>
                {loadingEarlier ? 'Loading…' : 'Load earlier messages'}
              </button>
              {earlierError && <span class="muted-note">{earlierError}</span>}
            </div>
          )}
          {loading && messages.length === 0 && <div class="messages-loading">Loading messages…</div>}
          {!loading && messages.length === 0 && !streamingActive && (
            <div class="messages-empty">No messages in this chat yet. Say something below.</div>
          )}
          {messages.map((message, index) => {
            const live =
              streaming &&
              streaming.chatId === chatId &&
              message.id === streamingTarget &&
              !streaming.background &&
              (streaming.targetSwipeId == null || message.swipe_id === streaming.targetSwipeId)
            return (
              <MessageRow
                key={message.id}
                message={message}
                character={
                  message.is_user
                    ? undefined
                    : characterById.get(
                        (message.extra?.character_id as string | undefined) ??
                          (message.extra?.greeting_character_id as string | undefined) ??
                          '',
                      ) ?? characters[0]
                }
                liveContent={
                  live
                    ? `${streaming!.prefix ?? ''}${streaming!.content || messageText(message)}`
                    : undefined
                }
                liveReasoning={live ? streaming!.reasoning : undefined}
                liveReasoningStartedAt={
                  live ? streaming!.reasoningStartedAt ?? streaming!.startedAt : undefined
                }
                liveReasoningDuration={live ? streaming!.reasoningDuration : undefined}
                livePending={live ? !!streaming!.pending : undefined}
                isLast={message.id === messages[messages.length - 1]?.id}
                displayScripts={displayScripts}
                displayDepth={messages.length - 1 - index}
              />
            )
          })}
          {streamingActive && !targetInList && <StreamingRow displayScripts={displayScripts} />}
          <span data-spindle-mount="chat_stream_after" data-spindle-scope="chat" style="display:contents" />
        </div>
      </div>
      {!atBottom && (
        <button
          type="button"
          class="scrollBottom btn"
          data-component="ScrollToBottom"
          aria-label="Scroll to bottom"
          title="Scroll to bottom"
          onClick={jumpToBottom}
        >
          <ArrowDownIcon />
        </button>
      )}
    </>
  )
}
