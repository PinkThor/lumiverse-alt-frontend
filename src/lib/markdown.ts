import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { normalizeFontColor, sanitizePaintAttribute, sanitizeUrl } from './stylePaint'

marked.setOptions({ gfm: true, breaks: true })

const ALLOWED_TAGS = [
  'p', 'br', 'hr', 'span', 'div', 'a', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'sub', 'sup',
  'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'details', 'summary', 'font', 'small',
]

/**
 * `style` is deliberately in the base list.
 *
 * Legacy chats carry `<span style="color:#RRGGBB">`, and Prism depends on that
 * run being recognized as an existing color rather than vanishing. The
 * attribute is not passed through: {@link sanitizeAttributes} rewrites every
 * style value down to validated `--ldc-*` paint, so allowing the attribute here
 * only decides whether the *conversion* can happen, never what reaches the DOM.
 */
const ALLOWED_ATTR = [
  'href', 'title', 'target', 'rel', 'src', 'alt', 'class', 'colspan', 'rowspan', 'color', 'start', 'open', 'style',
]

/**
 * Attributes the native Prism pass may emit.
 *
 * `style` is present because that pass writes `--ldc-color`-style custom
 * properties, and it is the only reason it is present: the post-pass below
 * rewrites every style attribute in the document down to validated paint, so
 * the allowance cannot be used to smuggle a declaration.
 */
const PRISM_ATTR = [
  ...ALLOWED_ATTR,
  'data-prism-paint',
  'data-prism-kind',
  'data-prism-speaker',
  'data-prism-source',
  'data-prism-confidence',
  'data-prism-confidence-level',
  'data-prism-message-id',
  'data-prism-segment-id',
  'data-prism-needs-color',
  'data-prism-unresolved-reason',
  'data-prism-hybrid-deferred',
]

const ALLOWED_URI = /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i

let purifier: ReturnType<typeof DOMPurify> | null = null

const INLINE_TAG_NAMES =
  'font|span|flair-choice|flair|details|summary|a|b|strong|i|em|u|s|del|sub|sup|small|br|div|p|code|blockquote|img'
const BROKEN_TAG_BREAK = new RegExp(
  `(<)\\s*\\n\\s*(?=\\/?(?:${INLINE_TAG_NAMES})\\b[^>\\n]*>)`,
  'gi',
)

/**
 * Models occasionally end a sentence with "<", then start the tag on a new
 * line (`.<` + `\n\nfont color="#CFB496">`). HTML treats `<` + whitespace as
 * text, so the raw tag leaked into the bubble. Join that "<" back to the tag
 * name. Only recognised inline tags are joined, so ordinary "a <\n b" prose
 * is untouched.
 */
export function healBrokenTagBreaks(text: string): string {
  if (!text || !/<\s*\n/.test(text)) return text
  return text.replace(BROKEN_TAG_BREAK, '<')
}

function getPurifier() {
  if (purifier) return purifier
  purifier = DOMPurify(window)
  return purifier
}

/**
 * A tag with its attribute list.
 *
 * Quoted values are matched as quoted strings, so a `<` or `>` inside one cannot
 * end the tag early and let a fragment be re-read as markup. Getting this wrong
 * is how a "sanitized" attribute value can become an element.
 */
const TAG = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g
const ATTRIBUTE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

/** Reads a class attribute out of a raw attribute string. */
function classNameOf(rawAttrs: string): string {
  const match = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(rawAttrs)
  return match ? (match[1] ?? match[2] ?? '') : ''
}

/** Escapes a value for a double-quoted attribute. */
function escapeAttributeValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Decodes the five entities an attribute value can contain after sanitizing. */
function decodeAttribute(value: string): string {
  return value
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
}

/**
 * Rewrites the attributes of every tag in sanitized HTML.
 *
 * This is the security boundary, and it is deliberately a strict allowlist
 * rather than a blocklist: an attribute is kept only when its *entire* value
 * matches a grammar this module defines. So `style` survives only as validated
 * paint, `href`/`src` only with a safe scheme, and `color` only as a hex.
 * Anything else is removed without being interpreted, which means no `url()`,
 * `expression()`, `javascript:`, `!important`, at-rule, or event handler can
 * reach the DOM regardless of how it was encoded.
 */
export function sanitizeAttributes(html: string): string {
  return html.replace(TAG, (tag, name: string, rawAttrs: string) => {
    const tagName = String(name).toLowerCase()
    if (!rawAttrs) return tag
    const kept: string[] = []
    let inlineClass = false
    ATTRIBUTE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = ATTRIBUTE.exec(rawAttrs))) {
      const attribute = String(match[1]).toLowerCase()
      const value = decodeAttribute(match[2] ?? match[3] ?? '')
      if (attribute === 'style') {
        const paint = sanitizePaintAttribute(value)
        if (!paint) continue
        kept.push(`style="${paint.replace(/"/g, '&quot;')}"`)
        // A legacy inline color survives as a variable, and the class is what
        // paints from it. Add the class the extension would have added rather
        // than leaving a declaration with no consumer.
        if (tagName === 'span' && !/(^|\s)ldc-(?:inline-color|prism-paint|prism-segment)(\s|$)/.test(classNameOf(rawAttrs))) {
          inlineClass = true
        }
        continue
      }
      if (attribute === 'color' && tagName === 'font') {
        const color = normalizeFontColor(value)
        if (color) kept.push(`color="${color}"`)
        continue
      }
      if (attribute === 'href' || attribute === 'src') {
        const url = sanitizeUrl(value)
        if (url && !/[<>]/.test(url)) kept.push(`${attribute}="${url.replace(/"/g, '&quot;')}"`)
        continue
      }
      if (attribute === 'class' || attribute === 'title' || attribute === 'alt') {
        // Escaped, not refused: these legitimately contain quotes and ampersands.
        kept.push(`${attribute}="${escapeAttributeValue(value)}"`)
        continue
      }
      if (attribute === 'target' || attribute === 'rel' || attribute === 'open') {
        if (!/[<>"']/.test(value)) kept.push(`${attribute}="${value}"`)
        continue
      }
      if (attribute === 'colspan' || attribute === 'rowspan' || attribute === 'start') {
        if (/^\d{1,3}$/.test(value.trim())) kept.push(`${attribute}="${value.trim()}"`)
        continue
      }
      if (attribute.startsWith('data-prism-')) {
        // A contract value is a plain token. Angle brackets, ampersands and
        // quotes are refused outright rather than re-escaped, so the attribute
        // can never hold anything that looks like markup.
        if (!/[<>&"']/.test(value)) kept.push(`${attribute}="${value}"`)
        continue
      }
      // Everything else is dropped: `on*`, `srcdoc`, `formaction`, `style`
      // variants we did not match, arbitrary data attributes, and so on.
    }
    // Links open away from the app, matching the previous behaviour.
    if (tagName === 'a' && kept.some((entry) => entry.startsWith('href='))) {
      kept.push('target="_blank"', 'rel="noopener noreferrer nofollow"')
    }
    if (inlineClass) {
      const at = kept.findIndex((entry) => entry.startsWith('class='))
      if (at >= 0) kept[at] = kept[at].replace(/"$/, ' ldc-inline-color"')
      else kept.push('class="ldc-inline-color"')
    }
    const attributes = kept.filter((entry, position) => kept.indexOf(entry) === position)
    const closing = tag.startsWith('</')
    if (closing) return `</${tagName}>`
    return attributes.length ? `<${tagName} ${attributes.join(' ')}>` : `<${tagName}>`
  })
}

/** Render a message body to sanitized HTML. Never runs on every stream token. */
export function renderMarkdown(text: string): string {
  if (!text) return ''
  text = healBrokenTagBreaks(text)
  let html: string
  try {
    html = marked.parse(text, { async: false }) as string
  } catch {
    html = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
  const clean = getPurifier().sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_URI_REGEXP: ALLOWED_URI,
    // DOMPurify allows every `data-*` attribute by default, which would make
    // the allowlist above advisory. It is authoritative here.
    ALLOW_DATA_ATTR: false,
  })
  return sanitizeAttributes(clean)
}

/**
 * Sanitizes already-rendered body HTML, optionally keeping the Prism contract
 * attributes the native render pass produces.
 *
 * `prism: true` is only ever passed by the native renderer, which is the sole
 * producer of those attributes. The HTML is still treated as untrusted: the
 * sanitizer removes unknown elements, and {@link sanitizeAttributes} removes
 * every attribute it cannot validate.
 */
export function sanitizeBodyHtml(html: string, options: { prism?: boolean } = {}): string {
  if (!html) return ''
  const clean = getPurifier().sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: options.prism ? PRISM_ATTR : ALLOWED_ATTR,
    ALLOWED_URI_REGEXP: ALLOWED_URI,
    ALLOW_DATA_ATTR: false,
  })
  return sanitizeAttributes(clean)
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
