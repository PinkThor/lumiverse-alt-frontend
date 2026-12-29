import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { memo } from 'preact/compat'
import { messageText } from '../api/app'
import { renderMarkdown } from '../lib/markdown'
import { useNativePrismActive, useNativePrismHtml } from '../prism/useNativePrism'
import { useElapsedMs, useLiveMarkdown } from '../lib/liveView'
import { formatDuration } from '../lib/format'
import { applyDisplayScripts } from '../lib/displayRegex'
import type { Character, Message, RegexScript } from '../lib/types'
import { useStore } from '../lib/store'
import { Avatar } from './Avatar'
import { MessageAttachments } from './MessageAttachments'
import { PromptBreakdownModal } from './PromptBreakdownModal'
import {
  appStore,
  deleteMessage,
  deleteSwipe,
  editAndSend,
  editMessageContent,
  forkFromMessage,
  regenerateMessage,
  setContextAnchor,
  setMessageHidden,
  swipeMessage,
  toast,
} from '../state/app'
import { harnessStore } from '../harness/store'
import { useScribeProgress } from '../lib/scribeProgress'

interface Props {
  message: Message
  character?: Character
  liveContent?: string
  liveReasoning?: string
  liveReasoningStartedAt?: number
  liveReasoningDuration?: number
  livePending?: boolean
  isLast?: boolean
  displayScripts?: RegexScript[]
  displayDepth?: number
}

interface GenerationMetrics {
  durationMs?: number
  wasStreaming?: boolean
  ttft?: number
  tps?: number
  model?: string
  provider?: string
  presetId?: string
  presetName?: string
}

/** Per-swipe metadata lives in arrays keyed by the active swipe index. */
function bySwipe<T>(extra: Record<string, any>, key: string, index: number, fallback: T): T {
  const list = extra?.[key]
  if (!Array.isArray(list)) return fallback
  const value = list[index]
  return (value === undefined || value === null ? fallback : value) as T
}

function stamp(epochSeconds: number): string {
  if (!epochSeconds) return ''
  const d = new Date(epochSeconds * 1000)
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString(
    undefined,
    { hour: '2-digit', minute: '2-digit' },
  )}`
}

function Icon({ children }: { children: any }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

function MessageRowImpl({
  message,
  character,
  liveContent,
  liveReasoning,
  liveReasoningStartedAt,
  liveReasoningDuration,
  livePending,
  isLast,
  displayScripts,
  displayDepth,
}: Props) {
  const text = messageText(message)
  const isUser = message.is_user
  const isLive = liveContent !== undefined
  const scribeProgress = useScribeProgress()
  const hidden = !!(message.extra as any)?.hidden
  const anchorId = useStore(appStore, (s) => s.activeChat?.metadata?.context_history_anchor_message_id ?? null)
  const harnessActive = useStore(harnessStore, (s) => s.enabled && s.mode === 'harness')
  const isAnchor = anchorId === message.id
  const displayText = useMemo(
    () => applyDisplayScripts(text, displayScripts, { isUser, depth: displayDepth }),
    [text, displayScripts, isUser, displayDepth],
  )
  const displayedLive = useMemo(
    () => applyDisplayScripts(liveContent ?? '', displayScripts, { isUser, depth: 0 }),
    [liveContent, displayScripts, isUser],
  )
  const stripped = useMemo(
    () => stripMessageTagsCached(displayText, message, false),
    [displayText, message.id, message.chat_id, message.is_user],
  )
  const liveStripped = useMemo(
    () => (isLive ? stripMessageTagsCached(displayedLive, message, true) : null),
    [isLive, displayedLive, message.id, message.chat_id, message.is_user],
  )
  const html = useMemo(
    () => (isLive ? '' : renderMarkdown(stripped.content)),
    [isLive, stripped.content],
  )
  // Native Prism paint. These hooks read the flag from the Prism store; when it
  // is off they return the empty/plain result and the committed path keeps the
  // pre-rendered `html` above, byte-identical to before this feature.
  const nativePaint = useNativePrismActive()
  useEffect(() => {
    if (!isLive) dispatchInterceptMatches(stripped.matches)
  }, [stripped, isLive])
  useEffect(() => {
    if (liveStripped) dispatchInterceptMatches(liveStripped.matches)
  }, [liveStripped])

  const [copied, setCopied] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(text)
  const [saving, setSaving] = useState(false)
  // In-place editing is the default; branching is an explicit opt-in.
  const [branchEditSend, setBranchEditSend] = useState(false)
  const [breakdownOpen, setBreakdownOpen] = useState(false)
  const unseenSwipe = useStore(appStore, (s) => s.unseenSwipes[message.id] ?? null)
  const backgroundStreaming = useStore(
    appStore,
    (s) => !!s.streaming?.background && s.streaming.targetMessageId === message.id,
  )
  const foregroundStreaming = useStore(appStore, (s) => !!s.streaming && !s.streaming.background)
  const editRef = useRef<HTMLTextAreaElement>(null)
  const name = isUser
    ? message.name || 'User'
    : message.name && message.name !== 'Assistant'
      ? message.name
      : character?.name || message.name || 'Character'
  const avatarSrc =
    !isUser && character
      ? character.image_id
        ? `/api/v1/images/${encodeURIComponent(character.image_id)}?size=sm`
        : character.avatar_path
          ? `/api/v1/characters/${encodeURIComponent(character.id)}/avatar`
          : null
      : null

  const swipeCount = Math.max(message.swipes?.length ?? 0, 1)
  const swipeIndex = Math.min(Math.max(message.swipe_id ?? 0, 0), swipeCount - 1)
  const atLastSwipe = swipeIndex >= swipeCount - 1
  const canSpawnSwipe = !!isLast && atLastSwipe && !foregroundStreaming && !backgroundStreaming
  // The original uses a separate greeting nav for index 0; until that exists,
  // the regular pager keeps alternate greetings reachable.
  const showSwipes = !isUser
  const extra = (message.extra ?? {}) as Record<string, any>
  // Light message projections expose the active swipe as singular fields
  // (reasoning, tokenCount, generationMetrics); full message fetches expose
  // arrays keyed by swipe index. Accept both.
  const activeField = <T,>(singular: string, plural: string, fallback: T): T => {
    const direct = extra[singular]
    return (direct === undefined || direct === null ? bySwipe<T>(extra, plural, swipeIndex, fallback) : direct) as T
  }
  const storedReasoning = activeField<string>('reasoning', 'reasoningBySwipe', '')
  const storedReasoningMs = activeField<number>('reasoningDuration', 'reasoningDurationBySwipe', 0)
  const tokenCount = activeField<number>('tokenCount', 'tokenCountBySwipe', 0)
  const metrics = activeField<GenerationMetrics | null>('generationMetrics', 'generationMetricsBySwipe', null)
  const reasoningText = isLive ? liveReasoning || storedReasoning : storedReasoning
  const [metaOpen, setMetaOpen] = useState(false)
  const showReasoning = !!reasoningText
  const liveElapsedMs = useElapsedMs(
    isLive ? liveReasoningStartedAt : undefined,
    isLive && showReasoning && liveReasoningDuration == null,
  )
  const liveHtml = useLiveMarkdown(liveStripped?.content ?? '', isLive, {
    messageId: message.id,
    swipeId: Math.max(0, message.swipe_id ?? 0),
    isUser,
    authorName: name,
  })
  const nativeCommitted = useNativePrismHtml({
    messageId: message.id,
    swipeId: swipeIndex,
    revision: message.revision ?? 0,
    content: stripped.content,
    isUser,
    messageAuthorName: name,
    streaming: false,
  })
  const liveReasoningLabel =
    liveReasoningDuration != null
      ? `Thought for ${formatDuration(liveReasoningDuration)}`
      : liveReasoningStartedAt
        ? `Thinking for ${formatDuration(liveElapsedMs)}`
        : 'Thinking'
  const stampText = stamp(message.created_at || message.send_date)
  const pillText = `#${message.index_in_chat} · ${stampText}${tokenCount ? ` · ${tokenCount}t` : ''}${hidden ? ' · hidden' : ''}${isAnchor ? ' · context anchor' : ''}`
  const metaRows: Array<[string, string]> = metrics
    ? (
        [
          ['Model', metrics.model || ''],
          ['Provider', metrics.provider || ''],
          ['Preset', metrics.presetName || metrics.presetId || ''],
          ['First token', metrics.ttft != null ? `${(metrics.ttft / 1000).toFixed(2)}s` : ''],
          ['Speed', metrics.tps != null ? `${metrics.tps.toFixed(1)} tok/s` : ''],
        ] as Array<[string, string]>
      ).filter(([, value]) => value.length > 0)
    : []
  const hasMetrics = metaRows.length > 0

  async function copy() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        ta.remove()
      }
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    } catch {
      /* ignore */
    }
  }

  function remove() {
    if (window.confirm('Delete this message?')) void deleteMessage(message.id)
  }

  function startEdit() {
    setDraft(text)
    setEditing(true)
    requestAnimationFrame(() => {
      const el = editRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }
    })
  }

  async function saveEdit() {
    const next = draft.trim()
    if (!next || next === text || saving) {
      setEditing(false)
      return
    }
    setSaving(true)
    try {
      await editMessageContent(message.id, next)
      setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  async function sendEdit() {
    if (!isUser || saving) return
    if (harnessActive) {
      toast('info', 'Edit and Send is disabled in Harness mode. Switch to Normal mode to use normal generation.')
      return
    }
    setSaving(true)
    try {
      const ok = await editAndSend(message, draft, { branch: branchEditSend })
      if (ok) setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  function step(direction: 'left' | 'right', event?: MouseEvent) {
    if (direction === 'left') {
      if (swipeIndex > 0) void swipeMessage(message.id, 'left')
      return
    }
    if (swipeIndex < swipeCount - 1) {
      void swipeMessage(message.id, 'right')
      return
    }
    if (!canSpawnSwipe) return
    if (harnessActive) {
      toast('info', 'Generating a new swipe is disabled in Harness mode. Switch to Normal mode to use normal generation.')
      return
    }
    if (event && (event.ctrlKey || event.metaKey)) {
      void regenerateMessage(message.id, { background: true })
      return
    }
    void regenerateMessage(message.id)
  }

  function removeSwipe() {
    if (swipeCount <= 1) return
    if (window.confirm('Delete this swipe? The other swipes stay.')) {
      void deleteSwipe(message.id, swipeIndex)
    }
  }

  return (
    <article
      class={`msg ${isUser ? 'user' : 'assistant'}${isLive ? ' streaming' : ''}${hidden ? ' is-hidden' : ''}${metaOpen && hasMetrics ? ' has-meta-open' : ''}`}
      data-message-id={message.id}
      data-message-index={message.index_in_chat}
      data-part={isLive ? 'streaming' : isUser ? 'user' : 'assistant'}
      data-component="BubbleMessage"
    >
      {!isUser && avatarSrc && (
        <div class="msg-bg" aria-hidden="true">
          <span class="msg-bg-img" style={{ backgroundImage: `url("${avatarSrc}")` }} />
        </div>
      )}
      <div class="msg-head">
        <Avatar src={avatarSrc} name={name} size={44} />
        <div class="msg-id">
          <span class="msg-name _name_" title={name}>{name}</span>
          <div class="meta-wrap">
            {hasMetrics ? (
              <button
                type="button"
                class="msg-time meta-btn"
                aria-label={`${pillText}. Show generation details`}
                aria-expanded={metaOpen}
                aria-describedby={`meta-tip-${message.id}`}
                onMouseEnter={() => setMetaOpen(true)}
                onMouseLeave={() => setMetaOpen(false)}
                onFocus={() => setMetaOpen(true)}
                onBlur={() => setMetaOpen(false)}
                onClick={() => setMetaOpen((open) => !open)}
              >
                {pillText}
              </button>
            ) : (
              <span class="msg-time">{pillText}</span>
            )}
            {hasMetrics && (
              <div
                id={`meta-tip-${message.id}`}
                class={`meta-tip${metaOpen ? ' open' : ''}`}
                role="tooltip"
              >
                {metaRows.map(([label, value]) => (
                  <div class="meta-row" key={label}>
                    <span class="meta-label">{label}</span>
                    <span class="meta-value">{value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <span class="msg-actions" data-component="BubbleActions">
          <button
            type="button"
            class="msg-action icon-btn small"
            onClick={() => void copy()}
            title={copied ? 'Copied' : 'Copy message'}
            aria-label={copied ? 'Copied' : 'Copy message'}
          >
            {copied ? (
              <Icon>
                <path d="M20 6 9 17l-5-5" />
              </Icon>
            ) : (
              <Icon>
                <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
              </Icon>
            )}
          </button>
          <button
            type="button"
            class="msg-action icon-btn small"
            onClick={startEdit}
            title="Edit message"
            aria-label="Edit message"
          >
            <Icon>
              <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
            </Icon>
          </button>
          <button
            type="button"
            class={`msg-action icon-btn small${hidden ? ' is-active' : ''}`}
            onClick={() => void setMessageHidden(message, !hidden)}
            title={hidden ? 'Unhide from AI context' : 'Hide from AI context'}
            aria-label={hidden ? 'Unhide from AI context' : 'Hide from AI context'}
            aria-pressed={hidden}
          >
            {hidden ? (
              <Icon>
                <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
                <circle cx="12" cy="12" r="3" />
              </Icon>
            ) : (
              <Icon>
                <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
                <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
                <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
                <path d="m2 2 20 20" />
              </Icon>
            )}
          </button>
          <button
            type="button"
            class={`msg-action icon-btn small${isAnchor ? ' is-active' : ''}`}
            onClick={() => {
              if (!hidden) void setContextAnchor(isAnchor ? null : message.id)
            }}
            title={
              hidden
                ? 'Unhide the message before protecting context'
                : isAnchor
                  ? 'Clear protected context anchor'
                  : 'Protect context from this message'
            }
            aria-label={
              hidden
                ? 'Unhide the message before protecting context'
                : isAnchor
                  ? 'Clear protected context anchor'
                  : 'Protect context from this message'
            }
            aria-pressed={isAnchor}
            aria-disabled={hidden || undefined}
          >
            <Icon>
              <path d="M12 22V8" />
              <path d="M5 12H2a10 10 0 0 0 20 0h-3" />
              <circle cx="12" cy="5" r="3" />
            </Icon>
          </button>
          <button
            type="button"
            class="msg-action icon-btn small"
            onClick={() => void forkFromMessage(message)}
            title="Fork chat from here"
            aria-label="Fork chat from here"
          >
            <Icon>
              <circle cx="12" cy="18" r="3" />
              <circle cx="6" cy="6" r="3" />
              <circle cx="18" cy="6" r="3" />
              <path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" />
              <path d="M12 12v3" />
            </Icon>
          </button>
          {!isUser && !message.id.startsWith('__local_') && (
            <button
              type="button"
              class="msg-action icon-btn small"
              onClick={() => setBreakdownOpen(true)}
              title="Prompt breakdown"
              aria-label="Prompt breakdown"
            >
              <Icon>
                <path d="M3 3v18h18" />
                <path d="M18 17V9" />
                <path d="M13 17V5" />
                <path d="M8 17v-3" />
              </Icon>
            </button>
          )}
          {!message.id.startsWith('__local_') && (
            <button
              type="button"
              class="msg-action icon-btn small danger"
              onClick={remove}
              title="Delete message"
              aria-label="Delete message"
            >
              <Icon>
                <path d="M3 6h18" />
                <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
              </Icon>
            </button>
          )}
          <span
            data-spindle-mount="message_actions"
            data-spindle-scope={`message:${message.id}:actions`}
            style="display:contents"
          />
        </span>
      </div>
      <span data-spindle-mount="message_header" data-spindle-scope={`message:${message.id}`} style="display:contents" />
      <span
        data-spindle-mount="message_body_before"
        data-spindle-scope={`message:${message.id}`}
        style="display:contents"
      />
      {showReasoning ? (
        <details class="reasoning" open={isLive || undefined}>
          <summary>
            {isLive
              ? liveReasoningLabel
              : storedReasoningMs > 0
                ? `Thought for ${formatDuration(storedReasoningMs)}`
                : 'Reasoning'}
          </summary>
          <pre>{reasoningText}</pre>
        </details>
      ) : null}
      {!isUser && <MessageAttachments message={message} />}
      {editing ? (
        <div class="msg-edit">
          <textarea
            ref={editRef}
            class="msg-edit-input"
            value={draft}
            onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                setEditing(false)
              } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void saveEdit()
              }
            }}
            aria-label="Edit message text"
            rows={Math.min(14, Math.max(3, draft.split('\n').length + 1))}
          />
          <div class="msg-edit-actions">
            <button type="button" class="btn small" onClick={() => setEditing(false)}>
              Cancel
            </button>
            {isUser && (
              <label class="edit-branch">
                <input
                  type="checkbox"
                  checked={branchEditSend}
                  onChange={(e) => setBranchEditSend((e.target as HTMLInputElement).checked)}
                />
                Branch into a new chat
              </label>
            )}
            {isUser && (
              <button
                type="button"
                class="btn small"
                onClick={() => void sendEdit()}
                disabled={saving || !draft.trim() || harnessActive}
                title={
                  harnessActive
                    ? 'Edit and Send is disabled in Harness mode. Switch to Normal mode to use normal generation.'
                    : branchEditSend
                      ? 'Save this edit and generate a fresh reply in a new branch'
                      : 'Save this edit and generate a fresh reply in this chat'
                }
              >
                {saving ? 'Sending…' : 'Edit and Send'}
              </button>
            )}
            <button
              type="button"
              class="btn primary small"
              onClick={() => void saveEdit()}
              disabled={saving || !draft.trim()}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      ) : isLive ? (
        liveHtml ? (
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
              {liveReasoning
                ? '…'
                : livePending
                  ? 'Starting…'
                  : scribeProgress.active && scribeProgress.label
                    ? `${scribeProgress.label}…`
                    : '…'}
            </span>
          </div>
        )
      ) : (
        <div
          class="msg-bubble"
          data-component="MessageContent"
          data-prism-native={nativePaint ? 'true' : undefined}
          data-prism-streaming="false"
          dangerouslySetInnerHTML={{
            __html: (nativeCommitted.native ? nativeCommitted.html : html) || '<p class="msg-empty">(empty)</p>',
          }}
        />
      )}
      <span
        data-spindle-mount="message_body_after"
        data-spindle-scope={`message:${message.id}`}
        style="display:contents"
      />
      {isUser && <MessageAttachments message={message} />}
      <div class="msg-widget-slot" data-spindle-widget-slot={message.id} />
      {showSwipes && !editing && (
        <div class="msg-swipe" data-component="SwipeControls">
          <button
            type="button"
            class="swipe-btn"
            onClick={() => step('left')}
            disabled={isLive || swipeIndex <= 0}
            aria-label="Previous swipe"
            title="Previous swipe"
          >
            ‹
          </button>
          <span class="swipe-count" aria-label={`Swipe ${swipeIndex + 1} of ${swipeCount}`}>
            {swipeIndex + 1} / {swipeCount}
          </span>
          <button
            type="button"
            class={`swipe-btn${unseenSwipe != null && unseenSwipe !== swipeIndex ? ' has-dot' : ''}`}
            onClick={(e) => step('right', e)}
            disabled={isLive || (atLastSwipe && (!canSpawnSwipe || harnessActive))}
            aria-label={
              atLastSwipe
                ? harnessActive
                  ? 'Generating a new swipe is disabled in Harness mode'
                  : canSpawnSwipe
                    ? 'Generate a new swipe. Hold Control or Command to generate in the background'
                    : 'Generating a new swipe'
                : unseenSwipe != null && unseenSwipe !== swipeIndex
                  ? 'Next swipe. A new swipe is ready'
                  : 'Next swipe'
            }
            title={
              atLastSwipe
                ? harnessActive
                  ? 'Generating a new swipe is disabled in Harness mode. Switch to Normal mode to use normal generation.'
                  : canSpawnSwipe
                    ? 'New swipe (Ctrl/Cmd+click to generate in the background)'
                    : 'Generating a new swipe…'
                : 'Next swipe'
            }
          >
            ›
          </button>
          {backgroundStreaming && (
            <span class="swipe-busy" role="status">
              Generating…
            </span>
          )}
          {!isLive && swipeCount > 1 && (
            <button
              type="button"
              class="swipe-btn swipe-del"
              onClick={removeSwipe}
              title="Delete this swipe"
              aria-label="Delete this swipe"
            >
              <Icon>
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </Icon>
            </button>
          )}
        </div>
      )}
      <span data-spindle-mount="message_footer" data-spindle-scope={`message:${message.id}`} style="display:contents" />
      <span data-spindle-mount="message_edit_actions" data-spindle-scope={`message:${message.id}`} style="display:contents" />
      <span
        data-spindle-mount="message_swipe_indicators"
        data-spindle-scope={`message:${message.id}`}
        style="display:contents"
      />
      {breakdownOpen && (
        <PromptBreakdownModal
          messageId={message.id}
          messageIndex={message.index_in_chat}
          onClose={() => setBreakdownOpen(false)}
        />
      )}
    </article>
  )
}

// Kept in one place so the tag pipeline runs once per render and the Markdown
// pass sees the stripped content.
import { dispatchInterceptMatches, stripMessageTags } from '../spindle/messages'
function stripMessageTagsCached(text: string, message: Message, isStreaming: boolean) {
  return stripMessageTags(text, {
    messageId: message.id,
    chatId: message.chat_id,
    isUser: message.is_user,
    isStreaming,
  })
}

const MessageRow = memo(MessageRowImpl, (a, b) => {
  return (
    a.message === b.message &&
    a.character === b.character &&
    a.liveContent === b.liveContent &&
    a.liveReasoning === b.liveReasoning &&
    a.liveReasoningStartedAt === b.liveReasoningStartedAt &&
    a.liveReasoningDuration === b.liveReasoningDuration &&
    a.livePending === b.livePending &&
    a.isLast === b.isLast &&
    a.displayScripts === b.displayScripts &&
    a.displayDepth === b.displayDepth
  )
})

export { MessageRow }
