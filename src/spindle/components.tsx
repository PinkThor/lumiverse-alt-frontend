import { h, render, type VNode } from 'preact'

type AnyOptions = Record<string, any>

let componentSeq = 0

function resolveTarget(target: Element | string): HTMLElement {
  if (typeof target === 'string') {
    const found = document.querySelectorAll(target)
    if (found.length !== 1) {
      throw new Error(`ctx.components target selector must match exactly one element (matched ${found.length})`)
    }
    return found[0] as HTMLElement
  }
  if (!(target instanceof Element)) throw new Error('ctx.components target must be an Element or selector')
  return target as HTMLElement
}

/** Shared state for one mounted control. Re-renders the target tree on any change. */
export class ControlModel {
  options: AnyOptions
  value: any
  extra: Record<string, any> = {}
  private rerender: () => void = () => {}
  private listeners = new Set<() => void>()

  constructor(initial: AnyOptions) {
    this.options = { ...initial }
    this.value = 'checked' in initial ? initial.checked : initial.value
  }

  setRerender(fn: () => void) {
    this.rerender = fn
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  notify() {
    this.rerender()
    for (const listener of [...this.listeners]) listener()
  }

  setValue(value: any) {
    this.value = value
    this.options = { ...this.options, value, checked: value }
    this.notify()
  }

  /** Set the value and invoke the user callback (onChange / onCommit). */
  commit(value: any, key: 'onChange' | 'onCommit' = 'onChange') {
    this.value = value
    this.options = { ...this.options, value, checked: value }
    const cb = this.options[key]
    this.notify()
    if (typeof cb === 'function') {
      try {
        cb(value)
      } catch (err) {
        console.error('[spindle] control callback failed', err)
      }
    }
  }

  patch(patch: AnyOptions) {
    this.options = { ...this.options, ...patch }
    if ('value' in patch) this.value = patch.value
    if ('checked' in patch) this.value = patch.checked
    this.notify()
  }

  destroy() {
    this.listeners.clear()
  }
}

export interface MountedHandle {
  componentId: string
  element: HTMLElement
  update(patch: AnyOptions): void
  destroy(): void
  getValue(): any
  [key: string]: any
}

function mountControl(
  target: Element | string,
  initial: AnyOptions,
  Component: (props: { model: ControlModel }) => any,
  extras?: (model: ControlModel, element: HTMLElement) => Record<string, any>,
): MountedHandle {
  const element = resolveTarget(target)
  const model = new ControlModel(initial)
  const componentId = `spindle-comp-${++componentSeq}`
  let destroyed = false
  const draw = () => {
    if (destroyed) return
    render(h(Component, { model }), element)
  }
  model.setRerender(draw)
  draw()
  const handle: MountedHandle = {
    componentId,
    element,
    update(patch: AnyOptions) {
      if (destroyed) return
      model.patch(patch)
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      model.destroy()
      render(null, element)
    },
    getValue() {
      return model.value
    },
    ...(extras?.(model, element) ?? {}),
  }
  return handle
}

// ─── Controls ─────────────────────────────────────────────────────────────

function Switch({ model }: { model: ControlModel }) {
  const o = model.options
  const checked = !!o.checked
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={o.ariaLabel}
      disabled={o.disabled}
      class={`sp-switch ${o.size === 'sm' ? 'sm' : 'md'} ${checked ? 'on' : ''} ${o.className ?? ''}`}
      onClick={() => model.commit(!checked)}
    >
      <span class="sp-switch-thumb" />
    </button>
  )
}

function SelectControl({ model }: { model: ControlModel }) {
  const o = model.options
  const options: AnyOptions[] = Array.isArray(o.options) ? o.options : []
  return (
    <select
      class={`sp-select ${o.className ?? ''}`}
      value={o.value ?? ''}
      disabled={o.disabled}
      aria-label={o.ariaLabel ?? o.triggerLabel}
      onChange={(e) => model.commit((e.target as HTMLSelectElement).value)}
    >
      {!o.value && o.placeholder && <option value="">{o.placeholder}</option>}
      {options.map((opt) => (
        <option key={String(opt.value)} value={String(opt.value)} disabled={opt.disabled}>
          {String(opt.label ?? opt.value)}
        </option>
      ))}
    </select>
  )
}

function MultiSelectControl({ model }: { model: ControlModel }) {
  const o = model.options
  const options: AnyOptions[] = Array.isArray(o.options) ? o.options : []
  const current: string[] = Array.isArray(o.value) ? o.value : []
  return (
    <div class={`sp-multiselect ${o.className ?? ''}`} role="group" aria-label={o.ariaLabel}>
      {o.placeholder && <div class="sp-hint">{o.placeholder}</div>}
      {options.map((opt) => {
        const val = String(opt.value)
        const checked = current.includes(val)
        return (
          <label key={val} class="sp-check-row">
            <input
              type="checkbox"
              checked={checked}
              disabled={o.disabled || opt.disabled}
              onChange={() => {
                const next = checked ? current.filter((v) => v !== val) : [...current, val]
                model.commit(next)
              }}
            />
            <span>{String(opt.label ?? opt.value)}</span>
          </label>
        )
      })}
      {options.length === 0 && <div class="sp-hint">{o.emptyMessage || 'No options'}</div>}
    </div>
  )
}

function RangeSliderControl({ model }: { model: ControlModel }) {
  const o = model.options
  const value = typeof o.value === 'number' ? o.value : o.min ?? 0
  const step = o.step ?? 1
  return (
    <label class={`sp-slider ${o.disabled ? 'disabled' : ''} ${o.className ?? ''}`}>
      {(o.label || o.hint) && (
        <span class="sp-slider-head">
          {o.label && <span class="sp-label">{o.label}</span>}
          {o.hint && <span class="sp-hint">{o.hint}</span>}
        </span>
      )}
      <input
        type="range"
        min={o.min}
        max={o.max}
        step={step}
        value={value}
        disabled={o.disabled}
        aria-label={o.label}
        onInput={(e) => {
          let next = Number((e.target as HTMLInputElement).value)
          if (o.integer) next = Math.round(next)
          model.setValue(next)
          o.onDragValue?.(next)
        }}
        onChange={(e) => {
          let next = Number((e.target as HTMLInputElement).value)
          if (o.integer) next = Math.round(next)
          model.commit(next, 'onCommit')
        }}
      />
    </label>
  )
}

function DualRangeSliderControl({ model }: { model: ControlModel }) {
  const o = model.options
  const value: [number, number] = Array.isArray(o.value) ? (o.value as [number, number]) : [o.min ?? 0, o.max ?? 100]
  const update = (idx: 0 | 1, raw: number, commit: boolean) => {
    const next: [number, number] = [...value] as [number, number]
    next[idx] = raw
    if (next[0] > next[1]) {
      if (idx === 0) next[1] = next[0]
      else next[0] = next[1]
    }
    if (commit) model.commit(next, 'onCommit')
    else {
      model.setValue(next)
      o.onDragValue?.(next)
    }
  }
  return (
    <div class={`sp-slider ${o.disabled ? 'disabled' : ''} ${o.className ?? ''}`}>
      <span class="sp-slider-head">
        <span class="sp-label">{o.label ?? o.startLabel ?? 'Start'}</span>
        <span class="sp-label">{o.label ?? o.endLabel ?? 'End'}</span>
      </span>
      <input
        type="range"
        min={o.min}
        max={o.max}
        step={o.step ?? 1}
        value={value[0]}
        disabled={o.disabled}
        aria-label={`${o.label ?? 'Range'} start`}
        onInput={(e) => update(0, Number((e.target as HTMLInputElement).value), false)}
        onChange={(e) => update(0, Number((e.target as HTMLInputElement).value), true)}
      />
      <input
        type="range"
        min={o.min}
        max={o.max}
        step={o.step ?? 1}
        value={value[1]}
        disabled={o.disabled}
        aria-label={`${o.label ?? 'Range'} end`}
        onInput={(e) => update(1, Number((e.target as HTMLInputElement).value), false)}
        onChange={(e) => update(1, Number((e.target as HTMLInputElement).value), true)}
      />
    </div>
  )
}

function TextInputControl({ model }: { model: ControlModel }) {
  const o = model.options
  return (
    <input
      type="text"
      class={`sp-input ${o.className ?? ''}`}
      value={o.value ?? ''}
      placeholder={o.placeholder}
      disabled={o.disabled}
      aria-label={o.ariaLabel}
      autoFocus={o.autoFocus}
      onInput={(e) => {
        const v = (e.target as HTMLInputElement).value
        model.setValue(v)
        o.onChange?.(v)
      }}
    />
  )
}

function TextAreaControl({ model }: { model: ControlModel }) {
  const o = model.options
  return (
    <textarea
      class={`sp-textarea ${o.className ?? ''}`}
      rows={o.rows ?? 4}
      placeholder={o.placeholder}
      disabled={o.disabled}
      aria-label={o.ariaLabel}
      value={o.value ?? ''}
      onInput={(e) => {
        const v = (e.target as HTMLTextAreaElement).value
        model.setValue(v)
        o.onChange?.(v)
      }}
    />
  )
}

function NumericInputControl({ model }: { model: ControlModel }) {
  const o = model.options
  const parse = (raw: string): number | null => {
    if (raw.trim() === '') return o.allowEmpty ? null : null
    const n = Number(raw)
    if (!Number.isFinite(n)) return null
    return o.integer ? Math.round(n) : n
  }
  return (
    <input
      type="number"
      class={`sp-input ${o.className ?? ''}`}
      value={o.value ?? ''}
      min={o.min}
      max={o.max}
      step={o.step}
      placeholder={o.placeholder}
      disabled={o.disabled}
      aria-label={o.ariaLabel}
      onInput={(e) => {
        const v = parse((e.target as HTMLInputElement).value)
        model.setValue(v)
        o.onChange?.(v)
        if (v == null && o.allowEmpty) model.setValue(null)
      }}
    />
  )
}

function CheckboxControl({ model }: { model: ControlModel }) {
  const o = model.options
  const checked = !!o.checked
  return (
    <label class={`sp-check-row ${o.className ?? ''}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={o.disabled}
        aria-label={o.label}
        onChange={(e) => model.commit((e.target as HTMLInputElement).checked)}
      />
      {(o.label || o.hint) && (
        <span class="sp-check-text">
          {o.label && <span class="sp-label">{o.label}</span>}
          {o.hint && <span class="sp-hint">{o.hint}</span>}
        </span>
      )}
    </label>
  )
}

function BadgeControl({ model }: { model: ControlModel }) {
  const o = model.options
  return <span class={`sp-badge ${o.color ?? 'neutral'} ${o.size ?? 'md'} ${o.className ?? ''}`}>{o.text ?? ''}</span>
}

function SpinnerControl({ model }: { model: ControlModel }) {
  const o = model.options
  return <span class={`sp-spinner ${o.className ?? ''}`} role="status" aria-label="Loading">•</span>
}

function CloseButtonControl({ model }: { model: ControlModel }) {
  const o = model.options
  return (
    <button
      type="button"
      class={`sp-close-btn ${o.variant ?? 'subtle'} ${o.size ?? 'md'} ${o.className ?? ''}`}
      aria-label={o.ariaLabel ?? 'Close'}
      onClick={(e) => o.onClick?.(e)}
    >
      ×
    </button>
  )
}

function CollapsibleSectionControl({ model }: { model: ControlModel }) {
  const o = model.options
  const expanded = o.__expanded ?? true
  return (
    <div class={`sp-collapsible ${o.className ?? ''}`}>
      <button
        type="button"
        class="sp-collapsible-head"
        aria-expanded={expanded}
        onClick={() => {
          const model2 = model as any
          model2.extra.setExpanded?.(!expanded)
        }}
      >
        <span class="sp-collapsible-chevron">{expanded ? '▾' : '▸'}</span>
        <span class="sp-label">{o.title}</span>
        {o.badge != null && <span class="sp-badge neutral sm">{o.badge}</span>}
      </button>
      {expanded && <div class="sp-collapsible-body" ref={(node) => model.extra.attachBody?.(node)} />}
    </div>
  )
}

function PaginationControl({ model }: { model: ControlModel }) {
  const o = model.options
  const page = o.currentPage ?? 1
  const total = o.totalPages ?? 1
  return (
    <div class={`sp-pagination ${o.className ?? ''}`}>
      <button
        type="button"
        class="btn small"
        disabled={page <= 1}
        onClick={() => o.onPageChange?.(page - 1)}
      >
        Prev
      </button>
      <span class="sp-pagination-label">
        {page} / {total}
      </span>
      <button
        type="button"
        class="btn small"
        disabled={page >= total}
        onClick={() => o.onPageChange?.(page + 1)}
      >
        Next
      </button>
    </div>
  )
}

function FolderDropdownControl({ model }: { model: ControlModel }) {
  const o = model.options
  const folders: string[] = Array.isArray(o.folders) ? o.folders : []
  return (
    <select
      class={`sp-select ${o.className ?? ''}`}
      value={o.value ?? ''}
      disabled={o.disabled}
      aria-label={o.placeholder ?? 'Folder'}
      onChange={(e) => model.commit((e.target as HTMLSelectElement).value)}
    >
      <option value="">{o.placeholder ?? 'All folders'}</option>
      {folders.map((folder) => (
        <option key={folder} value={folder}>
          {folder}
        </option>
      ))}
    </select>
  )
}

function ModelComboboxControl({ model }: { model: ControlModel }) {
  const o = model.options
  return (
    <input
      type="text"
      list="sp-model-list"
      class={`sp-input ${o.className ?? ''}`}
      value={o.value ?? ''}
      placeholder={o.placeholder ?? 'Model'}
      disabled={o.disabled}
      onInput={(e) => {
        const v = (e.target as HTMLInputElement).value
        model.setValue(v)
        o.onChange?.(v)
      }}
    />
  )
}

function LoomBlockEditorFallback({ model }: { model: ControlModel }) {
  const o = model.options
  return (
    <div class="sp-loom-fallback">
      <div class="sp-hint">Rich block editor is not available in this frontend; showing raw JSON.</div>
      <textarea
        class="sp-textarea"
        rows={6}
        readOnly={o.readOnly}
        value={JSON.stringify(o.value ?? {}, null, 2)}
      />
    </div>
  )
}

export function createComponentsApi(ext: { id: string; identifier: string }) {
  let seqLocal = 0
  const registry = new Set<MountedHandle>()

  function base(
    target: Element | string,
    initial: AnyOptions,
    component: (props: { model: ControlModel }) => any,
    extras?: (model: ControlModel, element: HTMLElement) => Record<string, any>,
  ): MountedHandle {
    const handle = mountControl(target, initial, component, extras)
    registry.add(handle)
    const destroy = handle.destroy.bind(handle)
    handle.destroy = () => {
      registry.delete(handle)
      destroy()
    }
    return handle
  }

  const noop = () => undefined

  return {
    mountTextInput(target: Element | string, options: AnyOptions = {}) {
      return {
        ...base(target, options, TextInputControl),
        focus() {
          const el = document.querySelector(`[data-component-target]`)
          ;(el as HTMLElement | null)?.focus?.()
        },
        blur() {},
      }
    },
    mountTextArea(target: Element | string, options: AnyOptions = {}) {
      return { ...base(target, options, TextAreaControl), focus() {}, blur() {} }
    },
    mountNumericInput(target: Element | string, options: AnyOptions = {}) {
      return { ...base(target, options, NumericInputControl), focus() {}, blur() {} }
    },
    mountNumberStepper(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, NumericInputControl)
    },
    mountRangeSlider(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, RangeSliderControl)
    },
    mountDualRangeSlider(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, DualRangeSliderControl)
    },
    mountCheckbox(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, CheckboxControl)
    },
    mountSwitch(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, Switch)
    },
    mountSelect(target: Element | string, options: AnyOptions = {}) {
      return { ...base(target, options, SelectControl), open: noop, close: noop }
    },
    mountMultiSelect(target: Element | string, options: AnyOptions = {}) {
      return { ...base(target, options, MultiSelectControl), open: noop, close: noop }
    },
    mountModelCombobox(target: Element | string, options: AnyOptions = {}) {
      return {
        ...base(target, options, ModelComboboxControl),
        refresh() {
          return Promise.resolve(options?.onRefresh?.()).then(() => undefined)
        },
      }
    },
    mountFolderDropdown(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, FolderDropdownControl)
    },
    mountBadge(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, BadgeControl)
    },
    mountSpinner(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, SpinnerControl)
    },
    mountCollapsibleSection(target: Element | string, options: AnyOptions = {}) {
      let expanded = options.defaultExpanded !== false
      const body = document.createElement('div')
      body.className = 'sp-collapsible-body-inner'
      let bodyAnchor: HTMLElement | null = null
      const attach = (node: HTMLElement | null) => {
        bodyAnchor = node
        if (node && body.parentElement !== node) node.appendChild(body)
      }
      const handle = base(
        target,
        { ...options, __expanded: expanded },
        CollapsibleSectionControl,
        (model) => {
          model.extra.setExpanded = (next: boolean) => {
            expanded = next
            model.patch({ __expanded: next })
            try {
              options.onToggle?.(next)
            } catch (err) {
              console.error('[spindle] collapsible onToggle failed', err)
            }
          }
          model.extra.attachBody = attach
          return {}
        },
      )
      return {
        ...handle,
        body,
        isExpanded: () => expanded,
        expand() {
          expanded = true
          handle.update({ __expanded: true })
        },
        collapse() {
          expanded = false
          handle.update({ __expanded: false })
        },
        toggle() {
          if (expanded) {
            expanded = false
          } else {
            expanded = true
          }
          handle.update({ __expanded: expanded })
        },
      }
    },
    mountPagination(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, PaginationControl)
    },
    mountCloseButton(target: Element | string, options: AnyOptions = {}) {
      return base(target, options, CloseButtonControl)
    },
    mountLoomBlockEditor(target: Element | string, options: AnyOptions = {}) {
      const handle = base(target, options, LoomBlockEditorFallback)
      return {
        ...handle,
        getValue() {
          return handle.getValue() ?? options?.value ?? { blocks: [], promptVariableValues: {} }
        },
        refreshMacros() {
          return Promise.resolve()
        },
      }
    },
    mountHostSurface(target: Element | string, surfaceId: string, props: AnyOptions = {}) {
      const element = resolveTarget(target)
      const wrap = document.createElement('div')
      wrap.setAttribute('data-spindle-host-surface', surfaceId)
      wrap.className = 'sp-host-surface-unavailable'
      wrap.textContent = `Host surface "${surfaceId}" is not available in this frontend.`
      element.appendChild(wrap)
      const listeners = new Set<(payload: unknown) => void>()
      return {
        componentId: `spindle-surface-${++seqLocal}`,
        element: wrap,
        update(_next: AnyOptions) {},
        destroy() {
          listeners.clear()
          wrap.remove()
        },
        on(_event: string, handler: (payload: unknown) => void) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      }
    },
    mountKeybindingEditor(target: Element | string, _options: AnyOptions = {}) {
      return base(target, {}, () => h('div', { class: 'sp-hint' }, 'Keybinding editor is not available here.'))
    },
    listHostSurfaces() {
      return []
    },
  }
}
