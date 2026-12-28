import DOMPurify from 'dompurify'
import { effectsStore } from './state'

export interface ExtIdentity {
  id: string
  identifier: string
  name: string
}

const FORBIDDEN_TAGS = new Set(['iframe', 'frame', 'object', 'embed', 'script'])
const OWNERSHIP_ATTRS = [
  'data-spindle-ext',
  'data-spindle-extension-root',
  'data-spindle-extension-id',
  'data-spindle-ext-id',
]

let purify: ReturnType<typeof DOMPurify> | null = null

function sanitizer() {
  if (!purify) {
    purify = DOMPurify(window)
    purify.addHook('afterSanitizeAttributes', (node) => {
      if (node instanceof Element) {
        for (const attr of OWNERSHIP_ATTRS) node.removeAttribute(attr)
      }
    })
  }
  return purify
}

export function sanitizeInjectedHtml(html: string): string {
  return sanitizer().sanitize(html, {
    FORBID_TAGS: ['iframe', 'frame', 'object', 'embed', 'form', 'script'],
    FORBID_ATTR: OWNERSHIP_ATTRS,
  })
}

/** In lean mode strip declarations that make the browser composite/blur every frame. */
export function sanitizeExtensionCss(css: string): string {
  if (effectsStore.get().mode === 'full') return css
  let out = css
  out = out.replace(/(^|[;{])\s*(?:-webkit-)?backdrop-filter\s*:[^;}]*;?/gi, '$1')
  out = out.replace(/(^|[;{])\s*filter\s*:[^;}]*;?/gi, '$1')
  out = out.replace(/(^|[;{])\s*animation(?:-[a-z-]+)?\s*:[^;}]*;?/gi, '$1')
  return out
}

interface InjectedStyleEntry {
  css: string
  scope?: 'global' | 'root'
  identifier: string
}

const injectedStyleEntries = new Map<HTMLStyleElement, InjectedStyleEntry>()

function styleTextFor(entry: InjectedStyleEntry): string {
  let text = sanitizeExtensionCss(entry.css)
  if (entry.scope === 'root') {
    try {
      text = `@scope ([data-spindle-ext-id="${CSS.escape(entry.identifier)}"]) {\n${text}\n}`
    } catch {
      text = entry.css
    }
  }
  return text
}

/** Re-apply every extension style when the effects policy changes. */
export function refreshExtensionStyles() {
  for (const [style, entry] of injectedStyleEntries) {
    style.textContent = styleTextFor(entry)
  }
}

effectsStore.subscribe(refreshExtensionStyles)

export function stampRoot(root: HTMLElement, ext: ExtIdentity) {
  root.setAttribute('data-spindle-ext', ext.id)
  root.setAttribute('data-spindle-extension-root', ext.id)
  root.setAttribute('data-spindle-ext-id', ext.identifier)
}

// ─── Message injection replay ─────────────────────────────────────────────

interface InjectionRecord {
  id: string
  extensionId: string
  wrapper: HTMLElement
  messageId: string | null
  targetSelector: string | null
  position: InsertPosition
  disposed: boolean
}

const injections = new Map<string, InjectionRecord>()
let injectionSeq = 0

function selectorForTarget(target: Element, messageRoot: Element): string | null {
  if (target === messageRoot) return null
  const component = target.getAttribute('data-component')
  if (component) {
    const sel = `[data-component="${CSS.escape(component)}"]`
    if (messageRoot.querySelector(sel) === target) return sel
  }
  for (const cls of Array.from(target.classList)) {
    const sel = `.${CSS.escape(cls)}`
    try {
      if (messageRoot.querySelector(sel) === target) return sel
    } catch {
      /* invalid class */
    }
  }
  const tag = target.tagName.toLowerCase()
  if (messageRoot.querySelector(tag) === target) return tag
  // Fallback: positional path from the message root.
  const parts: string[] = []
  let node: Element | null = target
  while (node && node !== messageRoot) {
    const parent: Element | null = node.parentElement
    if (!parent) return null
    const index = Array.from(parent.children).indexOf(node)
    parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${index + 1})`)
    node = parent
  }
  return parts.length ? parts.join(' > ') : null
}

function attachInjection(record: InjectionRecord, target: Element) {
  try {
    if (record.position === 'afterbegin' || record.position === 'beforeend') {
      target.insertAdjacentElement(record.position, record.wrapper)
    } else {
      target.insertAdjacentElement(record.position, record.wrapper)
    }
  } catch {
    target.appendChild(record.wrapper)
  }
}

/** Re-attach injections whose target message DOM was replaced/re-rendered. */
export function replayMessageInjections() {
  if (injections.size === 0) return
  for (const record of injections.values()) {
    if (record.disposed || !record.messageId) continue
    if (record.wrapper.isConnected) continue
    const root = document.querySelector(`[data-message-id="${CSS.escape(record.messageId)}"]`)
    if (!root) continue
    let target: Element | null = root
    if (record.targetSelector) {
      try {
        target = root.querySelector(record.targetSelector) ?? root
      } catch {
        target = root
      }
    }
    attachInjection(record, target)
  }
}

export interface ExtensionDomApi {
  inject(target: string | Element, html: string, position?: InsertPosition): Element
  uninject(element: Element): void
  addStyle(css: string, options?: { scope?: 'global' | 'root' }): () => void
  createElement(tag: string, attrs?: Record<string, string>): HTMLElement
  createSandboxFrame(options: Record<string, any>): any
  query(selector: string): Element | null
  queryAll(selector: string): Element[]
  getMessageId(target: Element): string | null
  findMessageElement(messageId: string): Element | null
  listMessageElements(): Array<{ messageId: string; element: Element }>
  cleanup(): void
}

export function createExtensionDomApi(ext: ExtIdentity): ExtensionDomApi {
  const ownedStyles = new Set<HTMLStyleElement>()
  const ownedNodes = new Set<HTMLElement>()
  const ownedInjections = new Set<string>()
  const ownedFrames = new Set<() => void>()

  function scopeSelectorRoot() {
    return `[data-spindle-ext="${CSS.escape(ext.id)}"]`
  }

  function inject(target: string | Element, html: string, position: InsertPosition = 'beforeend'): Element {
    const resolved =
      typeof target === 'string'
        ? (document.querySelector(target) as Element | null)
        : target
    if (!resolved) throw new Error(`ctx.dom.inject target not found: ${String(target)}`)
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-spindle-inj-id', `inj-${++injectionSeq}`)
    wrapper.setAttribute('data-spindle-ext', ext.id)
    wrapper.setAttribute('data-spindle-ext-id', ext.identifier)
    wrapper.innerHTML = sanitizeInjectedHtml(html)
    resolved.insertAdjacentElement(position, wrapper)

    const messageId = resolved.closest('[data-message-id]')?.getAttribute('data-message-id') ?? null
    const messageRoot = resolved.closest('[data-message-id]')
    const id = wrapper.getAttribute('data-spindle-inj-id')!
    const record: InjectionRecord = {
      id,
      extensionId: ext.id,
      wrapper,
      messageId,
      targetSelector: messageRoot ? selectorForTarget(resolved, messageRoot) : null,
      position,
      disposed: false,
    }
    injections.set(id, record)
    ownedInjections.add(id)
    return wrapper
  }

  function uninject(element: Element): void {
    const id = element.getAttribute?.('data-spindle-inj-id')
    if (id) {
      const rec = injections.get(id)
      if (rec) rec.disposed = true
      injections.delete(id)
      ownedInjections.delete(id)
    }
    element.remove?.()
  }

  function addStyle(css: string, options?: { scope?: 'global' | 'root' }): () => void {
    const style = document.createElement('style')
    style.setAttribute('data-spindle-ext', ext.id)
    style.setAttribute('data-spindle-ext-id', ext.identifier)
    style.setAttribute('data-spindle-style', 'true')
    const entry: InjectedStyleEntry = {
      css: css ?? '',
      scope: options?.scope === 'root' ? 'root' : 'global',
      identifier: ext.identifier,
    }
    style.textContent = styleTextFor(entry)
    document.head.appendChild(style)
    ownedStyles.add(style)
    injectedStyleEntries.set(style, entry)
    const dispose = () => {
      style.remove()
      ownedStyles.delete(style)
      injectedStyleEntries.delete(style)
    }
    return dispose
  }

  function createElement(tag: string, attrs?: Record<string, string>): HTMLElement {
    if (FORBIDDEN_TAGS.has(tag.toLowerCase())) {
      throw new Error(`ctx.dom.createElement does not allow <${tag}>; use createSandboxFrame`)
    }
    const el = document.createElement(tag)
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (OWNERSHIP_ATTRS.includes(key)) continue
        if (/^on/i.test(key)) continue
        el.setAttribute(key, String(value))
      }
    }
    return el
  }

  function createSandboxFrame(options: Record<string, any>) {
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-scripts')
    iframe.setAttribute('data-spindle-sandbox', 'true')
    iframe.style.width = '100%'
    iframe.style.border = '0'
    iframe.style.display = 'block'
    const minHeight = options.minHeight ?? 40
    const maxHeight = options.maxHeight ?? 4000
    iframe.style.height = `${Math.min(maxHeight, Math.max(minHeight, options.initialHeight ?? minHeight))}px`
    const listeners = new Set<(payload: unknown) => void>()

    const send = (payload: unknown) => {
      try {
        iframe.contentWindow?.postMessage(payload, '*')
      } catch {
        /* ignore */
      }
    }

    const buildSrcdoc = (html: string) => {
      const escaped = JSON.stringify(JSON.stringify(html))
      return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0}</style></head><body>
<script>
(function(){
  const post = (m) => parent.postMessage(m, '*');
  window.spindleSandbox = {
    postMessage: post,
    onMessage: (fn) => window.addEventListener('message', (e) => fn(e.data)),
    requestResize: (h) => post({ __spindleSandbox: 'resize', height: h }),
  };
  const content = ${escaped};
  (function(){ try { document.open(); document.write(content); document.close(); } catch (e) { document.body.innerHTML = content; } })();
  try { parent.postMessage({ __spindleSandbox: 'ready' }, '*'); } catch (e) {}
})();
</script></body></html>`
    }

    const onWindowMessage = (e: MessageEvent) => {
      if (e.source !== iframe.contentWindow) return
      const data = e.data
      if (data && typeof data === 'object' && (data as any).__spindleSandbox === 'resize') {
        const h = Number((data as any).height)
        if (Number.isFinite(h)) {
          iframe.style.height = `${Math.min(maxHeight, Math.max(minHeight, h))}px`
        }
        return
      }
      for (const listener of [...listeners]) {
        try {
          listener(data)
        } catch (err) {
          console.error('[spindle] sandbox listener failed', err)
        }
      }
    }
    window.addEventListener('message', onWindowMessage)

    const handle = {
      element: iframe,
      setContent(html: string) {
        iframe.srcdoc = buildSrcdoc(html)
      },
      postMessage: send,
      onMessage(handler: (payload: unknown) => void) {
        listeners.add(handler)
        return () => listeners.delete(handler)
      },
      destroy() {
        window.removeEventListener('message', onWindowMessage)
        listeners.clear()
        iframe.remove()
        ownedNodes.delete(iframe as any)
        ownedFrames.delete(handle.destroy)
      },
    }
    ownedNodes.add(iframe as any)
    ownedFrames.add(handle.destroy)
    handle.setContent(options.html ?? '')
    return handle
  }

  function scopedRoots(): HTMLElement[] {
    return Array.from(document.querySelectorAll(scopeSelectorRoot())) as HTMLElement[]
  }

  function query(selector: string): Element | null {
    for (const root of scopedRoots()) {
      try {
        const found = root.querySelector(selector)
        if (found) return found
      } catch {
        /* invalid selector */
      }
    }
    return null
  }

  function queryAll(selector: string): Element[] {
    const out: Element[] = []
    for (const root of scopedRoots()) {
      try {
        out.push(...Array.from(root.querySelectorAll(selector)))
      } catch {
        /* invalid selector */
      }
    }
    return out
  }

  function getMessageId(target: Element): string | null {
    return target.closest('[data-message-id]')?.getAttribute('data-message-id') ?? null
  }

  function findMessageElement(messageId: string): Element | null {
    return document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
  }

  function listMessageElements(): Array<{ messageId: string; element: Element }> {
    return Array.from(document.querySelectorAll('[data-message-id]')).map((element) => ({
      messageId: element.getAttribute('data-message-id')!,
      element,
    }))
  }

  function cleanup() {
    for (const style of [...ownedStyles]) {
      style.remove()
      injectedStyleEntries.delete(style)
    }
    ownedStyles.clear()
    for (const id of [...ownedInjections]) {
      const rec = injections.get(id)
      if (rec) rec.disposed = true
      injections.delete(id)
      rec?.wrapper.remove()
    }
    ownedInjections.clear()
    for (const node of [...ownedNodes]) node.remove?.()
    ownedNodes.clear()
    for (const dispose of [...ownedFrames]) {
      try {
        dispose()
      } catch {
        /* ignore */
      }
    }
    ownedFrames.clear()
  }

  return {
    inject,
    uninject,
    addStyle,
    createElement,
    createSandboxFrame,
    query,
    queryAll,
    getMessageId,
    findMessageElement,
    listMessageElements,
    cleanup,
  }
}
