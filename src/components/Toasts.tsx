import { appStore, dismissToast } from '../state/app'
import { useStore } from '../lib/store'
import { IconX } from './Icons'

export function Toasts() {
  const toasts = useStore(appStore, (s) => s.toasts)
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} class={`toast toast-${t.kind}`}>
          <span class="toast-text">{t.text}</span>
          <button class="toast-close" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <IconX size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
