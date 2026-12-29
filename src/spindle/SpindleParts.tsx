import { useEffect, useRef, useState } from 'preact/hooks'
import { useStore } from '../lib/store'
import { IconMore } from '../components/Icons'
import { spindleUi } from './state'

/** Input-bar action buttons registered by extensions via ctx.ui.registerInputBarAction. */
export function SpindleInputActions() {
  const actions = useStore(spindleUi, (s) => s.inputActions)
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!(event.target as Element | null)?.closest('.sp-input-tools')) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        requestAnimationFrame(() => triggerRef.current?.focus())
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus()
    })
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => {
    if (actions.length === 0) setOpen(false)
  }, [actions.length])

  if (actions.length === 0) return null

  function closeAndRestore() {
    setOpen(false)
    requestAnimationFrame(() => triggerRef.current?.focus())
  }

  function onMenuKeyDown(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
      return
    }
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
    )
    if (items.length === 0) return
    event.preventDefault()
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    let next = 0
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
    else if (event.key === 'ArrowUp') next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
    else if (event.key === 'End') next = items.length - 1
    items[next]?.focus()
  }

  return (
    <div class="sp-input-tools">
      <button
        ref={triggerRef}
        type="button"
        class="composer-action sp-input-more"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More input tools"
        title="More input tools"
        onClick={() => setOpen((previous) => !previous)}
      >
        <IconMore size={16} />
      </button>
      {open && (
        <div
          ref={menuRef}
          class="sp-input-menu"
          role="menu"
          aria-label="Input tools"
          onKeyDown={onMenuKeyDown}
        >
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              role="menuitem"
              class="sp-input-action"
              title={action.subtitle || action.label}
              disabled={!action.enabled || !action.handler}
              onClick={() => {
                action.handler?.()
                closeAndRestore()
              }}
            >
              <span class="sp-input-action-icon" aria-hidden="true">
                {action.iconSvg ? (
                  <span dangerouslySetInnerHTML={{ __html: action.iconSvg }} />
                ) : action.iconUrl ? (
                  <img src={action.iconUrl} alt="" />
                ) : null}
              </span>
              <span class="sp-input-action-text">
                <span class="sp-input-action-label">{action.label}</span>
                {action.subtitle && <span class="sp-input-action-sub">{action.subtitle}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
