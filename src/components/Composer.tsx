import { useEffect, useRef, useState } from 'preact/hooks'
import { useStore } from '../lib/store'
import { api_, imageUrl } from '../api/app'
import type { MessageAttachment } from '../lib/types'
import { errText } from '../lib/http'
import {
  appStore,
  continueGeneration,
  nudgeReply,
  regenerateMessage,
  sendMessage,
  stopGeneration,
  toast,
} from '../state/app'
import { IconX } from './Icons'
import { notifyComposerChange } from '../spindle/runtime'
import { registerComposerBridge as setComposerBridge } from '../spindle/composer'
import { SpindleInputActions } from '../spindle/SpindleParts'
import { GenerationPickers } from './GenerationPickers'
import { harnessStore, setHarnessDraft, submitHarnessTurn } from '../harness/store'
import { setHarnessModePersisted } from '../harness/bootstrap'
import { isActiveState } from '../harness/protocol'
import { reconcileComposerDraft } from '../harness/composerDraft'
import { harnessRouteRejection } from '../harness/routePolicy'

function PaperclipIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
      <path d="m21.854 2.147-10.94 10.939" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="5" y="5" width="14" height="14" rx="2" />
    </svg>
  )
}

export function Composer() {
  const [text, setText] = useState('')
  const textRef = useRef('')
  const streaming = useStore(appStore, (s) => !!s.streaming)
  const activeChatId = useStore(appStore, (s) => s.activeChatId)
  const canContinue = useStore(appStore, (s) => {
    if (s.streaming) return false
    const last = s.messages[s.messages.length - 1]
    return !!last && !last.is_user && !last.id.startsWith('__local_')
  })
  const hasQueuedTail = useStore(appStore, (s) => {
    const last = s.messages[s.messages.length - 1]
    return !!last && last.is_user && !last.id.startsWith('__local_')
  })
  const harnessEnabled = useStore(harnessStore, (s) => s.enabled)
  const harnessMode = useStore(harnessStore, (s) => s.mode)
  const harnessAvailable = useStore(harnessStore, (s) => s.extensionAvailable)
  const harnessDraftStatus = useStore(harnessStore, (s) => s.draftStatus)
  const harnessDraft = useStore(harnessStore, (s) => s.draft)
  const harnessDraftChatId = useStore(harnessStore, (s) => s.draftChatId)
  // The chat the local editor value belongs to, and the chat the durable draft
  // belonged to before the latest store change. Both let the reconciliation
  // tell a chat switch apart from a late reply clearing the draft.
  const localChatIdRef = useRef<string | null>(activeChatId)
  const previousStoreDraftChatIdRef = useRef<string | null>(harnessDraftChatId)
  const harnessActiveTurnState = useStore(harnessStore, (s) => {
    const turn = s.activeTurnId ? s.turns[s.activeTurnId] : null
    return turn?.view?.state ?? null
  })
  const activeConnection = useStore(appStore, (s) => {
    return (
      s.connections.find((item) => item.id === s.activeProfileId) ??
      s.connections.find((item) => item.is_default) ??
      s.connections[0] ??
      null
    )
  })
  const harnessRouteError = activeConnection ? harnessRouteRejection(activeConnection) : null
  const harnessActive = harnessEnabled && harnessMode === 'harness'
  const harnessSubmitting =
    harnessDraftStatus === 'submitting' && harnessDraftChatId === activeChatId
  const harnessTurnRunning =
    harnessActive && harnessActiveTurnState !== null && isActiveState(harnessActiveTurnState)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  type PendingAttachment = MessageAttachment & { previewUrl?: string }
  const [pending, setPending] = useState<PendingAttachment[]>([])
  const [uploading, setUploading] = useState(false)

  // Pending uploads belong to the chat they were picked in.
  useEffect(() => {
    setPending([])
    setUploading(false)
  }, [activeChatId])

  async function attachFiles(files: FileList | File[] | null) {
    if (!files) return
    if (harnessActive) {
      toast('info', 'Attachments are not supported in Harness mode yet. Switch to Normal mode to attach images.')
      return
    }
    const list = Array.from(files)
    if (list.length === 0) return
    setUploading(true)
    const uploadChat = activeChatId
    try {
      for (const file of list) {
        if (!file.type.startsWith('image/')) {
          toast('error', `Unsupported file type: ${file.name}. Attach images here.`)
          continue
        }
        if (file.size > 50 * 1024 * 1024) {
          toast('error', `${file.name} is larger than 50 MB.`)
          continue
        }
        try {
          const image = await api_.uploadImage(file)
          if (appStore.get().activeChatId !== uploadChat) return
          setPending((prev) => [
            ...prev,
            {
              type: 'image',
              image_id: image.id,
              mime_type: image.mime_type,
              original_filename: file.name,
              width: image.width ?? undefined,
              height: image.height ?? undefined,
              previewUrl: imageUrl(image.id, 'sm'),
            },
          ])
        } catch (err) {
          toast('error', errText(err))
        }
      }
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  function removePending(imageId: string) {
    setPending((prev) => prev.filter((item) => item.image_id !== imageId))
  }

  function attachmentPayload(): MessageAttachment[] {
    return pending.map((item) => ({
      type: item.type,
      image_id: item.image_id,
      mime_type: item.mime_type,
      original_filename: item.original_filename,
      ...(item.width != null ? { width: item.width } : {}),
      ...(item.height != null ? { height: item.height } : {}),
    }))
  }

  function resize() {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(220, el.scrollHeight)}px`
  }

  function updateText(next: string) {
    textRef.current = next
    setText(next)
    requestAnimationFrame(resize)
    notifyComposerChange({ text: next, focused: document.activeElement === textareaRef.current })
    if (harnessEnabled) setHarnessDraft(next, activeChatId)
  }

  function clearAndFocus() {
    updateText('')
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el) {
        el.style.height = 'auto'
        el.focus()
      }
    })
  }

  function submit() {
    const value = textRef.current
    if (!activeChatId) return
    const attachments = attachmentPayload()
    if (!value.trim() && attachments.length === 0) return
    if (harnessActive) {
      void submitHarness(value, attachments)
      return
    }
    clearAndFocus()
    setPending([])
    void sendMessage(value, attachments)
  }

  /**
   * Harness submission. The composer text is cleared only after the backend
   * durably accepts the turn; a failure or a blocked turn keeps the draft.
   */
  async function submitHarness(value: string, attachments: MessageAttachment[]) {
    if (!activeChatId) return
    if (attachments.length > 0) {
      toast('error', 'Harness mode does not support attachments yet. Remove them or switch to Normal mode.')
      return
    }
    if (!value.trim()) {
      toast('info', 'Harness mode needs a request. Switch to Normal mode to nudge.')
      return
    }
    const state = appStore.get()
    const profile =
      state.connections.find((item) => item.id === state.activeProfileId) ??
      state.connections.find((item) => item.is_default) ??
      state.connections[0]
    if (!profile) {
      toast('error', 'No connection is selected for the harness turn.')
      return
    }
    const chatId = activeChatId
    const result = await submitHarnessTurn({
      request: value,
      chatId,
      connectionId: profile.id,
      modelAllowlist: profile.model ? [profile.model] : [],
      provider: profile.provider,
      apiUrl: typeof profile.api_url === 'string' ? profile.api_url : null,
    })
    if (appStore.get().activeChatId !== chatId) return
    if (result.accepted) {
      // A late accepted reply must not wipe a newer draft typed while the turn
      // was starting. Only clear the editor when it still holds the submitted
      // text for the same chat.
      if (textRef.current === value) clearAndFocus()
      setPending([])
    } else if (result.error) {
      toast('error', result.error)
    }
  }

  /** Empty send = ask for a fresh reply (the original "Nudge" action). */
  function nudge() {
    if (!activeChatId || streaming) return
    if (harnessActive) {
      toast('info', 'Harness mode needs a request. Switch to Normal mode to nudge.')
      return
    }
    void nudgeReply()
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function activateSend() {
    if (streaming || !activeChatId || harnessSubmitting) return
    if (harnessActive && harnessTurnRunning) {
      toast('info', 'A harness turn is already running in this chat. Stop it in the harness panel or wait for it to finish.')
      return
    }
    if (textRef.current.trim() || pending.length > 0) submit()
    else nudge()
  }

  // Reconcile the local editor with the durable harness draft. MainView keeps
  // ChatView mounted across chat switches, so the local text must be swapped
  // or cleared when the active chat changes, and it must follow a store draft
  // that a late reply clears. The store is the durable copy; the local text is
  // the live editor.
  useEffect(() => {
    const next = reconcileComposerDraft({
      activeChatId,
      harnessEnabled,
      storeDraft: harnessDraft,
      storeDraftChatId: harnessDraftChatId,
      previousStoreDraftChatId: previousStoreDraftChatIdRef.current,
      localText: textRef.current,
      localChatId: localChatIdRef.current,
    })
    localChatIdRef.current = activeChatId
    previousStoreDraftChatIdRef.current = harnessDraftChatId
    if (next === null) return
    textRef.current = next
    setText(next)
    requestAnimationFrame(resize)
  }, [activeChatId, harnessEnabled, harnessDraft, harnessDraftChatId])

  useEffect(() => {
    setComposerBridge({
      getText: () => textRef.current,
      setText: (value) => updateText(value),
      insertText: (value) => updateText(textRef.current + value),
      focus: () => textareaRef.current?.focus(),
      send: () => activateSend(),
    })
    return () => setComposerBridge(null)
  }, [streaming, activeChatId, pending, harnessActive, harnessSubmitting, harnessTurnRunning, harnessEnabled])

  const canNudge = !!activeChatId && !streaming && !harnessSubmitting && !(harnessActive && harnessTurnRunning)
  const hasDraft = !!text.trim() || pending.length > 0
  const canSend = canNudge && (!harnessActive || hasDraft)
  const sendTitle = streaming
    ? 'Stop generation'
    : harnessSubmitting
      ? 'Starting harness turn…'
      : harnessActive && harnessTurnRunning
        ? 'A harness turn is running. Stop it in the harness panel.'
        : harnessActive && !hasDraft
          ? 'Harness mode needs a request. Switch to Normal mode to nudge.'
          : hasDraft
            ? 'Send message'
            : hasQueuedTail
              ? 'Send queued messages'
              : 'Nudge for a fresh reply'
  const sendAria = sendTitle

  return (
    <div class="composer-wrap">
      <span data-spindle-mount="chat_composer_above" data-spindle-scope="chat" style="display:contents" />
      {harnessActive && (!harnessAvailable || harnessRouteError !== null) && (
        <div class="harness-composer-note is-warn">
          {!harnessAvailable
            ? 'Harness extension unavailable. Your draft is preserved; switch to Normal mode to send.'
            : harnessRouteError}
        </div>
      )}
      <div class="composer _inputRow_" data-component="InputArea">
        <input
          ref={fileInputRef}
          type="file"
          name="chat-attachment"
          accept="image/*"
          multiple
          hidden
          aria-label="Attach images"
          onChange={(e) => void attachFiles((e.target as HTMLInputElement).files)}
        />
        {pending.length > 0 && (
          <div class="composer-attachments" aria-label="Pending attachments">
            {pending.map((item) => (
              <span class="composer-attachment" key={item.image_id}>
                <img
                  src={item.previewUrl ?? imageUrl(item.image_id, 'sm')}
                  alt={item.original_filename}
                  title={item.original_filename}
                />
                <button
                  type="button"
                  class="composer-attachment-remove"
                  onClick={() => removePending(item.image_id)}
                  aria-label={`Remove ${item.original_filename}`}
                  title="Remove attachment"
                >
                  <IconX size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div class="composer-tools chatToolbar">
          <span data-spindle-mount="chat_input_tools_left" data-spindle-scope="chat" style="display:contents" />
          {harnessEnabled && (
            <div class="segmented small harness-mode" role="group" aria-label="Submission mode">
              <button
                type="button"
                class={harnessMode === 'harness' ? 'active' : ''}
                aria-pressed={harnessMode === 'harness'}
                onClick={() => setHarnessModePersisted('harness')}
                title={
                  harnessAvailable
                    ? 'Send composer submissions as harness turns'
                    : 'Harness extension is unavailable; submissions will show an error and keep the draft'
                }
              >
                Harness
              </button>
              <button
                type="button"
                class={harnessMode === 'normal' ? 'active' : ''}
                aria-pressed={harnessMode === 'normal'}
                onClick={() => setHarnessModePersisted('normal')}
                title="Use the normal send path"
              >
                Normal
              </button>
            </div>
          )}
          <button
            type="button"
            class="composer-action"
            onClick={() => {
              if (harnessActive) {
                toast('info', 'Regenerate is disabled in Harness mode. Switch to Normal mode to use normal generation.')
                return
              }
              void regenerateMessage()
            }}
            disabled={!canContinue || harnessActive}
            title={
              harnessActive
                ? 'Regenerate is disabled in Harness mode. Switch to Normal mode to use normal generation.'
                : canContinue
                  ? 'Regenerate'
                  : 'Regenerate (wait for the current reply)'
            }
            aria-label="Regenerate"
          >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
                <path d="M21 3v5h-5" />
                <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
                <path d="M8 16H3v5" />
              </svg>
          </button>
          <button
            type="button"
            class="composer-action"
            onClick={() => {
              if (harnessActive) {
                toast('info', 'Continue is disabled in Harness mode. Switch to Normal mode to use normal generation.')
                return
              }
              void continueGeneration()
            }}
            disabled={!canContinue || harnessActive}
            title={
              harnessActive
                ? 'Continue is disabled in Harness mode. Switch to Normal mode to use normal generation.'
                : canContinue
                  ? 'Continue'
                  : 'Continue (wait for the current reply)'
            }
            aria-label="Continue"
          >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <polyline points="9 10 4 15 9 20" />
                <path d="M20 4v7a4 4 0 0 1-4 4H4" />
              </svg>
          </button>
          <GenerationPickers />
          <SpindleInputActions />
          <span data-spindle-mount="chat_actions" data-spindle-scope="chat" style="display:contents" />
          <span
            data-spindle-mount="chat_input_tools_right"
            data-spindle-scope="chat"
            style="display:contents"
          />
        </div>
        <div
          class="composer-extension-toolbar"
          data-spindle-mount="chat_toolbar"
          data-spindle-scope="chat"
        />
        <div class="composer-row">
          <button
            type="button"
            class="composer-action attach-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading || harnessActive}
            aria-busy={uploading || undefined}
            title={
              harnessActive
                ? 'Attachments are not supported in Harness mode yet. Switch to Normal mode to attach images.'
                : uploading
                  ? 'Uploading image…'
                  : 'Attach image'
            }
            aria-label={uploading ? 'Uploading image' : 'Attach image'}
          >
            <PaperclipIcon />
          </button>
          <textarea
            ref={textareaRef}
            class="composer-input"
            name="chat-message"
            rows={1}
            placeholder={harnessActive ? 'Describe the harness turn…' : 'Type a message…'}
            value={text}
            disabled={harnessSubmitting}
            aria-busy={harnessSubmitting || undefined}
            onInput={(e) => {
              updateText((e.target as HTMLTextAreaElement).value)
            }}
            onFocus={() => notifyComposerChange({ text: textRef.current, focused: true })}
            onBlur={() => notifyComposerChange({ text: textRef.current, focused: false })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault()
                if (!streaming) activateSend()
              }
            }}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData?.items ?? [])
                .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
                .map((item) => item.getAsFile())
                .filter((file): file is File => !!file)
              if (files.length > 0) {
                e.preventDefault()
                void attachFiles(files)
              }
            }}
            aria-label="Message"
          />
          <div class="sendBtnShell">
            {streaming ? (
              <button
                type="button"
                class="sendBtn sendBtnStop"
                onClick={() => void stopGeneration()}
                title="Stop generation"
                aria-label="Stop generation"
              >
                <span class="sendBtnIcon">
                  <StopIcon />
                </span>
              </button>
            ) : (
              <button
                type="button"
                class="sendBtn sendBtnAction"
                onClick={activateSend}
                disabled={!canSend}
                title={sendTitle}
                aria-label={sendAria}
                data-mode={hasDraft ? 'send' : 'nudge'}
              >
                <span class="sendBtnIcon">
                  <SendIcon />
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
      <span data-spindle-mount="chat_composer_below" data-spindle-scope="chat" style="display:contents" />
    </div>
  )
}
