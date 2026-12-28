import { useStore } from '../lib/store'
import { spindleUi } from './state'

/** Input-bar action buttons registered by extensions via ctx.ui.registerInputBarAction. */
export function SpindleInputActions() {
  const actions = useStore(spindleUi, (s) => s.inputActions)
  if (actions.length === 0) return null
  return (
    <>
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          class="sp-input-action"
          title={action.subtitle || action.label}
          disabled={!action.enabled || !action.handler}
          onClick={() => action.handler?.()}
        >
          {action.iconSvg ? (
            <span class="sp-input-action-icon" dangerouslySetInnerHTML={{ __html: action.iconSvg }} />
          ) : action.iconUrl ? (
            <img src={action.iconUrl} alt="" class="sp-input-action-icon" />
          ) : null}
          <span class="sp-input-action-label">{action.label}</span>
        </button>
      ))}
    </>
  )
}
