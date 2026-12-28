import type { ExtIdentity, ExtensionDomApi } from './dom'
import { healBrokenTagBreaks } from '../lib/markdown'

export interface TagInterceptor {
  extensionId: string
  identifier: string
  extensionName: string
  tagName: string
  attrs?: Record<string, string>
  removeFromMessage: boolean
  handler: (payload: any) => void
  displaySlot?: (payload: any) => { key: string; aspectRatio: number } | null | undefined
}

const interceptors = new Map<string, TagInterceptor[]>()
const deliveredKeys = new Set<string>()

export interface InterceptMatch {
  interceptor: TagInterceptor
  payload: {
    extensionId: string
    tagName: string
    attrs: Record<string, string>
    content: string
    fullMatch: string
    messageId?: string
    chatId?: string
    isUser?: boolean
    isStreaming?: boolean
  }
  key: string
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) {
    attrs[m[1]] = m[2] ?? m[3] ?? m[4] ?? ''
  }
  return attrs
}

function attrsMatch(expected: Record<string, string> | undefined, actual: Record<string, string>): boolean {
  if (!expected) return true
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) return false
  }
  return true
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function registerTagInterceptor(
  ext: ExtIdentity,
  extensionName: string,
  options: { tagName: string; attrs?: Record<string, string>; removeFromMessage?: boolean; displaySlot?: any },
  handler: (payload: any) => void,
): () => void {
  const tagName = String(options?.tagName ?? '').trim().toLowerCase()
  if (!tagName) throw new Error('registerTagInterceptor requires a tagName')
  const entry: TagInterceptor = {
    extensionId: ext.id,
    identifier: ext.identifier,
    extensionName,
    tagName,
    attrs: options.attrs ? { ...options.attrs } : undefined,
    removeFromMessage: options.removeFromMessage !== false,
    handler,
    displaySlot: options.displaySlot,
  }
  const list = interceptors.get(tagName) ?? []
  list.push(entry)
  interceptors.set(tagName, list)
  return () => {
    const current = interceptors.get(tagName)
    if (!current) return
    const next = current.filter((item) => item !== entry)
    if (next.length) interceptors.set(tagName, next)
    else interceptors.delete(tagName)
  }
}

export function unregisterTagInterceptorsByExtension(extensionId: string) {
  for (const [tagName, list] of interceptors) {
    const next = list.filter((item) => item.extensionId !== extensionId)
    if (next.length) interceptors.set(tagName, next)
    else interceptors.delete(tagName)
  }
}

/**
 * While a reply is still streaming, a tag may be cut off mid-write. Drop the
 * trailing unfinished tag so raw markup does not flash in the bubble; the next
 * chunk re-runs this with the complete tag.
 */
function stripTrailingIncompleteTags(content: string, tagNames: Iterable<string>): string {
  const names = [...tagNames]
  let output = content
  for (const name of names) {
    const escaped = escapeRegExp(name)
    const opener = new RegExp(`<${escaped}(?![a-zA-Z0-9:-])[^>]*>`, 'gi')
    let last: RegExpExecArray | null = null
    let match: RegExpExecArray | null
    while ((match = opener.exec(output))) last = match
    if (!last) continue
    const close = new RegExp(`</${escaped}\\s*>`, 'i')
    if (!close.test(output.slice(last.index + last[0].length))) {
      output = output.slice(0, last.index)
    }
  }
  // A trailing partial tag (`<fla`, `<flair effect="sparkle`, `</flair`).
  const partial = /<(\/?)([a-zA-Z0-9:-]+)(?:\s[^<>]*)?$/
  const tail = partial.exec(output)
  if (tail) {
    const prefix = tail[2].toLowerCase()
    for (const name of names) {
      if (name.startsWith(prefix)) {
        return output.slice(0, tail.index)
      }
    }
  }
  return output
}

/** Strip registered tags from a message body and report what should be dispatched. */
export function stripMessageTags(
  content: string,
  context: { messageId?: string; chatId?: string; isUser?: boolean; isStreaming?: boolean },
): { content: string; matches: InterceptMatch[] } {
  content = healBrokenTagBreaks(content)
  if (!content || interceptors.size === 0 || !content.includes('<')) return { content, matches: [] }
  let output = content
  const matches: InterceptMatch[] = []
  const isStreaming = !!context.isStreaming

  for (const [tagName, list] of interceptors) {
    const re = new RegExp(`<${escapeRegExp(tagName)}\\b([^>]*)>([\\s\\S]*?)<\\/${escapeRegExp(tagName)}>`, 'gi')
    output = output.replace(re, (fullMatch, attrsRaw, inner) => {
      const attrs = parseAttrs(String(attrsRaw || ''))
      let remove = false
      for (const interceptor of list) {
        if (!attrsMatch(interceptor.attrs, attrs)) continue
        const payload = {
          extensionId: interceptor.extensionId,
          tagName,
          attrs,
          content: String(inner || ''),
          fullMatch,
          messageId: context.messageId,
          chatId: context.chatId,
          isUser: context.isUser,
          isStreaming,
        }
        const scope = context.messageId || context.chatId || 'global'
        // Streaming and final deliveries are distinct: extensions use
        // isStreaming to play cues live and defer effects until the reply ends.
        const stage = isStreaming ? 'streaming' : 'final'
        const key = [interceptor.extensionId, scope, stage, tagName, fullMatch].join('::')
        matches.push({ interceptor, payload, key })
        if (interceptor.removeFromMessage) remove = true
      }
      return remove ? '' : fullMatch
    })
  }

  if (isStreaming) output = stripTrailingIncompleteTags(output, interceptors.keys())

  return { content: output, matches }
}

/** Deliver each interception once per message+tag+match. Call from a DOM effect, not render. */
export function dispatchInterceptMatches(matches: InterceptMatch[]) {
  for (const match of matches) {
    if (deliveredKeys.has(match.key)) continue
    deliveredKeys.add(match.key)
    if (deliveredKeys.size > 5000) {
      // Bound memory; keys are display-dedup only and recomputed on reload.
      const first = deliveredKeys.values().next().value
      if (first) deliveredKeys.delete(first)
    }
    try {
      match.interceptor.handler(match.payload)
    } catch (err) {
      console.error(`[spindle] tag interceptor failed (${match.interceptor.extensionId})`, err)
    }
  }
}

export function resetInterceptDelivery() {
  deliveredKeys.clear()
}

// ─── Message widgets ──────────────────────────────────────────────────────

interface WidgetRecord {
  extensionId: string
  messageId: string
  widgetId: string
  frame: any
  container: HTMLElement
}

const widgets = new Map<string, WidgetRecord>()

function widgetKey(extensionId: string, messageId: string, widgetId: string) {
  return `${extensionId}::${messageId}::${widgetId}`
}

function attachWidget(record: WidgetRecord) {
  if (record.container.isConnected) return
  const slot = document.querySelector(`[data-spindle-widget-slot="${CSS.escape(record.messageId)}"]`)
  if (slot) slot.appendChild(record.container)
}

export function replayWidgets() {
  for (const record of widgets.values()) attachWidget(record)
}

export function createMessagesApi(ext: ExtIdentity, dom: ExtensionDomApi) {
  const attach = attachWidget

  return {
    registerTagInterceptor(
      options: { tagName: string; attrs?: Record<string, string>; removeFromMessage?: boolean; displaySlot?: any },
      handler: (payload: any) => void,
    ) {
      return registerTagInterceptor(ext, ext.name, options, handler)
    },
    renderWidget(options: {
      messageId: string
      widgetId: string
      html: string
      minHeight?: number
      maxHeight?: number
    }) {
      const key = widgetKey(ext.id, options.messageId, options.widgetId)
      const existing = widgets.get(key)
      if (existing) {
        existing.frame.setContent(options.html)
        attach(existing)
        return
      }
      const container = document.createElement('div')
      container.className = 'spindle-message-widget'
      container.setAttribute('data-spindle-ext', ext.id)
      container.setAttribute('data-spindle-ext-id', ext.identifier)
      const frame = dom.createSandboxFrame({
        html: options.html,
        autoResize: true,
        minHeight: options.minHeight ?? 40,
        maxHeight: options.maxHeight ?? 4000,
      })
      container.appendChild(frame.element)
      const record: WidgetRecord = {
        extensionId: ext.id,
        messageId: options.messageId,
        widgetId: options.widgetId,
        frame,
        container,
      }
      widgets.set(key, record)
      attach(record)
    },
    removeWidget(messageId: string, widgetId: string) {
      const key = widgetKey(ext.id, messageId, widgetId)
      const record = widgets.get(key)
      if (!record) return
      widgets.delete(key)
      try {
        record.frame.destroy()
      } catch {
        /* ignore */
      }
      record.container.remove()
    },
  }
}

export function removeWidgetsByExtension(extensionId: string) {
  for (const [key, record] of [...widgets]) {
    if (record.extensionId !== extensionId) continue
    widgets.delete(key)
    try {
      record.frame.destroy()
    } catch {
      /* ignore */
    }
    record.container.remove()
  }
}
