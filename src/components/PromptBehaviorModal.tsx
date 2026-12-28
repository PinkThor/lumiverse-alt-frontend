import { useEffect, useRef, useState } from 'preact/hooks'
import { createPortal } from 'preact/compat'
import { api_ } from '../api/app'
import { HttpError, errText } from '../lib/http'
import {
  DEFAULT_PROMPT_BEHAVIOR,
  PROMPT_BEHAVIOR_FIELDS,
  SUGGESTED_PROMPT_BEHAVIOR,
} from '../lib/promptBehavior'
import type { Preset, PromptBehavior } from '../lib/types'
import { appStore, toast } from '../state/app'
import { IconX } from './Icons'

interface Props {
  presetId: string
  onClose: () => void
  /** Focus this field when opened from a specific guidance entry. */
  focusField?: keyof PromptBehavior | null
}

export function PromptBehaviorModal({ presetId, onClose, focusField }: Props) {
  const [preset, setPreset] = useState<Preset | null>(null)
  const [values, setValues] = useState<PromptBehavior>({ ...DEFAULT_PROMPT_BEHAVIOR })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    api_
      .getPreset(presetId)
      .then((loaded) => {
        if (cancelled) return
        setPreset(loaded)
        setValues({ ...DEFAULT_PROMPT_BEHAVIOR, ...(loaded.prompts?.promptBehavior ?? {}) })
      })
      .catch((err) => {
        if (!cancelled) setError(errText(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [presetId])

  useEffect(() => {
    returnFocusRef.current = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    const inertTargets = ['.main', '.sidebar', '.spindle-rail', '.spindle-drawer']
      .map((selector) => document.querySelector<HTMLElement>(selector))
      .filter((el): el is HTMLElement => !!el)
    for (const el of inertTargets) el.setAttribute('inert', '')
    const focusables = () => {
      if (!dialog) return [] as HTMLElement[]
      return Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null)
    }
    requestAnimationFrame(() => {
      const first = focusables()[0]
      ;(first ?? dialog)?.focus()
    })
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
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
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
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
      for (const el of inertTargets) el.removeAttribute('inert')
      returnFocusRef.current?.focus?.()
    }
  }, [])

  useEffect(() => {
    if (!preset || !focusField) return
    requestAnimationFrame(() => {
      const field = dialogRef.current?.querySelector<HTMLTextAreaElement>(
        `textarea[data-field="${focusField}"]`,
      )
      field?.focus()
      field?.scrollIntoView({ block: 'center' })
    })
  }, [preset, focusField])

  function close() {
    onClose()
  }

  function updateField(key: keyof PromptBehavior, value: string) {
    setValues((previous) => ({ ...previous, [key]: value }))
  }

  async function save() {
    if (!preset || saving) return
    setSaving(true)
    setError(null)
    const behavior = { ...(preset.prompts?.promptBehavior ?? {}), ...values }
    const prompts = { ...preset.prompts, promptBehavior: behavior }
    try {
      let result: Preset
      try {
        result = await api_.updatePreset(presetId, {
          prompts,
          expected_cache_revision: preset.cache_revision,
        })
      } catch (err) {
        // Another client may have saved the preset between our read and write.
        // Re-read, keep our edited keys, and retry once with the fresh revision.
        if (err instanceof HttpError && err.status === 409) {
          const latest = await api_.getPreset(presetId)
          result = await api_.updatePreset(presetId, {
            prompts: {
              ...latest.prompts,
              promptBehavior: { ...(latest.prompts?.promptBehavior ?? {}), ...values },
            },
            expected_cache_revision: latest.cache_revision,
          })
        } else {
          throw err
        }
      }
      setPreset(result)
      appStore.set((s) => ({
        presetRegistry: s.presetRegistry.map((row) =>
          row.id === presetId && result.cache_revision != null
            ? { ...row, cache_revision: result.cache_revision }
            : row,
        ),
      }))
      toast('ok', 'Prompt behavior saved')
      close()
    } catch (err) {
      setError(errText(err))
    } finally {
      setSaving(false)
    }
  }

  const modal = (
    <div
      class="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div
        class="modal-card prompt-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-behavior-title"
        ref={dialogRef}
        tabIndex={-1}
      >
        <header class="modal-head">
          <div>
            <h2 id="prompt-behavior-title">Prompt behavior</h2>
            {preset && <p class="prompt-preset-name">{preset.name}</p>}
          </div>
          <button class="icon-btn" onClick={close} aria-label="Close prompt behavior">
            <IconX size={18} />
          </button>
        </header>
        <div class="modal-body prompt-body">
          {loading ? (
            <div class="muted-note">Loading preset…</div>
          ) : !preset ? (
            <div class="prompt-error" role="alert">
              {error || 'This preset could not be loaded.'}
            </div>
          ) : (
            <>
              <p class="settings-hint">
                These strings are injected into the prompt by this preset. They are shared with the
                original app. Edit any field, or fill in richer wording and save.
              </p>
              {PROMPT_BEHAVIOR_FIELDS.map((field) => (
                <label class="prompt-field" key={field.key}>
                  <span class="prompt-field-label">{field.label}</span>
                  <span class="prompt-field-hint">{field.hint}</span>
                  <textarea
                    rows={3}
                    data-field={field.key}
                    value={values[field.key] ?? ''}
                    onInput={(event) => updateField(field.key, (event.target as HTMLTextAreaElement).value)}
                    spellcheck={false}
                  />
                </label>
              ))}
              {error && (
                <div class="prompt-error" role="alert">
                  {error}
                </div>
              )}
              <div class="prompt-actions">
                <button
                  type="button"
                  class="btn small"
                  onClick={() => setValues({ ...SUGGESTED_PROMPT_BEHAVIOR })}
                >
                  Use suggested wording
                </button>
                <button
                  type="button"
                  class="btn small"
                  onClick={() => setValues({ ...DEFAULT_PROMPT_BEHAVIOR })}
                >
                  Restore shipped defaults
                </button>
                <span class="prompt-actions-gap" />
                <button type="button" class="btn small" onClick={close}>
                  Cancel
                </button>
                <button
                  type="button"
                  class="btn primary small"
                  onClick={() => void save()}
                  disabled={saving}
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )

  return createPortal(modal, document.body)
}
