import { useEffect, useRef, useState } from 'preact/hooks'
import { createPortal } from 'preact/compat'
import { imageUrl, messageAttachments } from '../api/app'
import type { Message, MessageAttachment } from '../lib/types'
import { removeMessageAttachment } from '../state/app'
import { IconX } from './Icons'

interface Props {
  message: Message
}

function visualAttachments(message: Message): MessageAttachment[] {
  return messageAttachments(message).filter(
    (item) => item && (item.type === 'image' || item.type === 'video'),
  )
}

/** Image and video attachments, rendered outside MessageContent so Markdown cannot swallow them. */
export function MessageAttachments({ message }: Props) {
  const visual = visualAttachments(message)
  const [open, setOpen] = useState<MessageAttachment | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    returnFocusRef.current = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    const focusables = () =>
      dialog
        ? Array.from(
            dialog.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'),
          )
        : []
    requestAnimationFrame(() => closeRef.current?.focus())
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(null)
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      returnFocusRef.current?.focus?.()
    }
  }, [open])

  if (visual.length === 0) return null
  const isUser = message.is_user

  function remove(attachment: MessageAttachment) {
    if (!window.confirm(`Remove "${attachment.original_filename}" from this message?`)) return
    void removeMessageAttachment(message.id, attachment.image_id)
    if (open?.image_id === attachment.image_id) setOpen(null)
  }

  return (
    <>
      <div class={`msg-attachments${isUser ? ' user' : ''}`} data-component="MessageAttachments">
        {visual.map((attachment) =>
          attachment.type === 'video' ? (
            <video
              key={attachment.image_id}
              class="msg-attachment-video"
              controls
              preload="metadata"
              playsInline
              title={attachment.original_filename}
              src={imageUrl(attachment.image_id)}
            />
          ) : (
            <span class="msg-attachment-wrap" key={attachment.image_id}>
              <button
                type="button"
                class="msg-attachment"
                onClick={() => setOpen(attachment)}
                aria-label={`View image ${attachment.original_filename}`}
              >
                <img
                  src={imageUrl(attachment.image_id, 'lg')}
                  alt={attachment.original_filename}
                  loading="lazy"
                  decoding="async"
                />
              </button>
              <button
                type="button"
                class="msg-attachment-remove"
                onClick={() => remove(attachment)}
                aria-label={`Remove image ${attachment.original_filename}`}
                title="Remove image"
              >
                <IconX size={12} />
              </button>
            </span>
          ),
        )}
      </div>
      {open &&
        createPortal(
          <div
            class="image-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={`Image ${open.original_filename}`}
            onClick={(event) => {
              if (event.target === event.currentTarget) setOpen(null)
            }}
          >
            <div class="image-lightbox-panel" ref={dialogRef}>
              <img src={imageUrl(open.image_id)} alt={open.original_filename} />
              <div class="image-lightbox-actions">
                <button
                  type="button"
                  class="btn small"
                  onClick={() => remove(open)}
                >
                  Remove image
                </button>
                <button
                  type="button"
                  class="btn small"
                  ref={closeRef}
                  onClick={() => setOpen(null)}
                  aria-label="Close image"
                >
                  Close
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
