/**
 * The paint contract this frontend accepts from a message body, and the strict
 * validators the sanitizer applies to every attribute it keeps.
 *
 * Message bodies are user/model text, so the host must not let them inject CSS.
 * An arbitrary `style` attribute can position elements, load URLs
 * (`background:url(...)`), or hide the interface. Two carriers are legitimate
 * and both are rewritten before they reach the DOM:
 *
 * - `<font color="#RRGGBB">` — the portable identity anchor Prism reads back.
 * - `style="color:#RRGGBB"` — the legacy shape older chats contain.
 *
 * The native renderer additionally emits `--ldc-color`, `--ldc-fallback` and
 * `--ldc-gradient`, which are Prism's published contract. Those three are the
 * only properties that can survive sanitization, and each value is validated
 * against an exact grammar. No other declaration, at-rule, URL, expression or
 * `!important` can be produced by this module, so none can reach the DOM.
 */

const PAINT_PROPERTIES = new Set(['--ldc-color', '--ldc-fallback', '--ldc-gradient'])
const GRADIENT_PAINT =
  /^(?:linear-gradient\(\d{1,3}deg((?:,#[0-9A-Fa-f]{6}){1,3})\)|radial-gradient\(ellipse((?:,#[0-9A-Fa-f]{6}){1,3})\))$/

/** Six-digit uppercase hex, or null. Accepts `#RGB`, `RGB`, `#RRGGBB`, `RRGGBB`. */
export function normalizeStyleColor(value: unknown): string | null {
  const raw = String(value ?? '').trim()
  const short = /^#?([0-9a-f]{3})$/i.exec(raw)
  if (short) {
    const digits = short[1] as string
    return `#${digits
      .split('')
      .map((digit) => digit + digit)
      .join('')
      .toUpperCase()}`
  }
  const full = /^#?([0-9a-f]{6})$/i.exec(raw)
  return full ? `#${(full[1] as string).toUpperCase()}` : null
}

/** A validated paint value, or null when the value is not exactly allowed. */
function normalizePaintValue(property: string, value: unknown): string | null {
  const text = String(value ?? '').trim()
  if (property === '--ldc-gradient') {
    const match = GRADIENT_PAINT.exec(text)
    if (!match) return null
    const stops = (match[1] ?? match[2] ?? '').split(',').filter(Boolean)
    return stops.length >= 2 ? text : null
  }
  const hex = normalizeStyleColor(text)
  // Only the canonical six-digit form is emitted, so a three-digit shorthand
  // can never disagree with what the extension wrote.
  return hex && /^#[0-9A-F]{6}$/.test(hex) ? hex : null
}

/**
 * Rewrites a style attribute to at most validated Prism paint.
 *
 * Not a CSS parser on purpose: it splits on `;`, keeps only the paint
 * properties, and validates each value against an exact grammar. Everything
 * else — `url()`, `expression()`, at-rules, unrelated custom properties,
 * `!important` — cannot come back out, because a non-matching value is dropped
 * rather than cleaned.
 */
export function sanitizePaintAttribute(value: unknown): string | null {
  const text = String(value ?? '')
  if (!text.trim()) return null
  const declared = new Map<string, string>()
  for (const declaration of text.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    const property = declaration.slice(0, colon).trim().toLowerCase()
    if (property === 'color' || property === '-webkit-text-fill-color') {
      const hex = normalizePaintValue('--ldc-color', declaration.slice(colon + 1))
      if (hex && !declared.has('--ldc-color')) declared.set('--ldc-color', hex)
      continue
    }
    if (!PAINT_PROPERTIES.has(property) || declared.has(property)) continue
    const normalized = normalizePaintValue(property, declaration.slice(colon + 1))
    if (normalized) declared.set(property, normalized)
  }
  if (!declared.size) return null
  return [...declared.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([property, entry]) => `${property}:${entry}`)
    .join(';')
}

/** `<font color>` value: a normalized hex, or null. */
export function normalizeFontColor(value: unknown): string | null {
  return normalizePaintValue('--ldc-color', value)
}

/**
 * URL scheme allowlist for `href`/`src`.
 *
 * Relative URLs, fragments, and the three schemes the app actually uses pass;
 * `javascript:`, `data:`, `vbscript:`, and anything with a scheme that is not
 * listed do not. Leading/trailing whitespace and control characters are
 * removed first, because a browser ignores them when it resolves the scheme.
 */
export function sanitizeUrl(value: unknown): string | null {
  const raw = String(value ?? '')
  if (!raw) return null
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001F\u007F\s]+/g, '').trim()
  if (!cleaned) return null
  if (cleaned.startsWith('#') || cleaned.startsWith('/') || cleaned.startsWith('?')) return raw.trim()
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned)
  if (!scheme) return raw.trim()
  const name = (scheme[1] as string).toLowerCase()
  return name === 'http' || name === 'https' || name === 'mailto' || name === 'tel' ? raw.trim() : null
}

/** Why a style attribute was rejected. Used by the sanitizer tests. */
export function styleAttributeReason(value: unknown): 'ok' | 'empty' | 'no-paint' | 'unsafe' {
  const text = String(value ?? '').trim()
  if (!text) return 'empty'
  // Reported first so a test can assert the attempt itself was recognised.
  if (/url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:|position\s*:/i.test(text)) return 'unsafe'
  return sanitizePaintAttribute(text) ? 'ok' : 'no-paint'
}
