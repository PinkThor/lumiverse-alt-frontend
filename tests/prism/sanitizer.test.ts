/**
 * Sanitizer safety.
 *
 * Every case here is an attack or a compatibility carrier. The rule the suite
 * pins: a value either matches a grammar this module defines — a hex color, a
 * relative/HTTP(S) URL, one of the three Prism paint properties — or it does not
 * reach the output at all. Nothing is "cleaned" and passed on.
 */

import './dom-env'
import { describe, expect, test } from 'bun:test'
import { renderMarkdown, sanitizeAttributes, sanitizeBodyHtml } from '../../src/lib/markdown'
import {
  normalizeStyleColor,
  sanitizePaintAttribute,
  sanitizeUrl,
  styleAttributeReason,
} from '../../src/lib/stylePaint'

describe('style attribute: arbitrary CSS', () => {
  test('rejects url() and keeps the valid color beside it', () => {
    const html = renderMarkdown('<span style="color:#00ff00;background:url(javascript:alert(1))">x</span>')
    expect(html).not.toContain('background')
    expect(html).not.toContain('url')
    expect(html).toContain('--ldc-color:#00FF00')
  })

  test('rejects expression()', () => {
    expect(sanitizePaintAttribute('width:expression(alert(1))')).toBeNull()
    expect(renderMarkdown('<span style="width:expression(alert(1))">z</span>')).not.toContain('expression')
  })

  test('rejects positioning and layout declarations', () => {
    expect(sanitizePaintAttribute('position:fixed;top:0;inset:0;z-index:9999')).toBeNull()
  })

  test('rejects @import and behavior', () => {
    expect(sanitizePaintAttribute('--ldc-color:@import url(evil.css)')).toBeNull()
    expect(sanitizePaintAttribute('behavior:url(x.htc)')).toBeNull()
  })

  test('rejects !important on a paint value', () => {
    expect(sanitizePaintAttribute('--ldc-color:#112233 !important')).toBeNull()
    expect(sanitizePaintAttribute('color:#112233 !important')).toBeNull()
  })

  test('rejects a second declaration smuggled into a paint value', () => {
    expect(sanitizePaintAttribute('--ldc-color:#112233;--ldc-color:#445566')).toBe('--ldc-color:#112233')
    expect(sanitizePaintAttribute('--ldc-color:#112233;background:red')).toBe('--ldc-color:#112233')
  })

  test('rejects a gradient that is not one of the two exact shapes', () => {
    expect(sanitizePaintAttribute('--ldc-gradient:linear-gradient(135deg,#AABBCC,#DDEEFF)')).toBe(
      '--ldc-gradient:linear-gradient(135deg,#AABBCC,#DDEEFF)',
    )
    expect(sanitizePaintAttribute('--ldc-gradient:radial-gradient(ellipse,#AABBCC,#DDEEFF)')).toBe(
      '--ldc-gradient:radial-gradient(ellipse,#AABBCC,#DDEEFF)',
    )
    // A trailing declaration cannot ride along: the gradient is kept, the extra
    // declaration is dropped, and nothing is concatenated into the value.
    expect(sanitizePaintAttribute('--ldc-gradient:linear-gradient(135deg,#AABBCC,#DDEEFF);x:y')).toBe(
      '--ldc-gradient:linear-gradient(135deg,#AABBCC,#DDEEFF)',
    )
    expect(sanitizePaintAttribute('--ldc-gradient:url(evil)')).toBeNull()
    expect(sanitizePaintAttribute('--ldc-gradient:linear-gradient(135deg,red,blue)')).toBeNull()
  })

  test('classifies attempts so the intent is asserted, not just the outcome', () => {
    expect(styleAttributeReason('color:#fff')).toBe('ok')
    expect(styleAttributeReason('')).toBe('empty')
    expect(styleAttributeReason('font-size:3em')).toBe('no-paint')
    expect(styleAttributeReason('background:url(x)')).toBe('unsafe')
    expect(styleAttributeReason('position:fixed')).toBe('unsafe')
  })
})

describe('URL scheme allowlist', () => {
  test('accepts http, https, mailto, tel, relative and fragment', () => {
    for (const url of ['https://example.com/a', 'http://example.com', 'mailto:a@b.c', 'tel:+100', '/uploads/x', './x', '#a']) {
      expect(sanitizeUrl(url)).toBe(url)
    }
  })

  test('rejects javascript, data, vbscript and unknown schemes', () => {
    for (const url of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<script>', 'vbscript:x', 'file:///etc/passwd', 'blob:x']) {
      expect(sanitizeUrl(url)).toBeNull()
    }
  })

  test('rejects a scheme hidden behind whitespace or control characters', () => {
    expect(sanitizeUrl('java\tscript:alert(1)')).toBeNull()
    expect(sanitizeUrl('  javascript:alert(1)')).toBeNull()
    expect(sanitizeUrl('\u0000javascript:alert(1)')).toBeNull()
  })

  test('drops a javascript href from rendered markdown', () => {
    const html = renderMarkdown('<a href="javascript:alert(1)">j</a>')
    expect(html).not.toContain('javascript')
    expect(html).not.toContain('href')
  })

  test('keeps a safe href and marks it external', () => {
    const html = renderMarkdown('<a href="https://example.com">ok</a>')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('rel="noopener noreferrer nofollow"')
  })

  test('drops a src with a bad scheme but keeps a relative one', () => {
    expect(renderMarkdown('<img src="javascript:alert(1)">')).not.toContain('javascript')
    expect(renderMarkdown('<img src="/uploads/a.png">')).toContain('src="/uploads/a.png"')
  })
})

describe('event and capability attributes', () => {
  test('removes every on* handler', () => {
    const html = renderMarkdown(
      '<div onmouseover="x" onclick="y" onload="z" onerror="w">body</div>',
    )
    expect(html).not.toMatch(/\son[a-z]+=/i)
    expect(html).toContain('body')
  })

  test('removes srcdoc, formaction and unknown data attributes', () => {
    const cleaned = sanitizeAttributes(
      '<iframe srcdoc="<script>x</script>"></iframe><form formaction="x"></form><span data-evil="1">a</span>',
    )
    expect(cleaned).not.toContain('srcdoc')
    expect(cleaned).not.toContain('formaction')
    expect(cleaned).not.toContain('data-evil')
  })

  test('drops an image whose only purpose was the handler', () => {
    expect(renderMarkdown('<img src=x onerror=alert(1)>')).not.toMatch(/onerror/i)
  })

  test('removes unknown elements entirely', () => {
    expect(renderMarkdown('<script>alert(1)</script>')).not.toContain('alert(1)')
    expect(renderMarkdown('<object data="x"></object>')).not.toContain('object')
  })
})

describe('existing color markup survives', () => {
  test('<font color> is kept as a normalized hex', () => {
    expect(renderMarkdown('<font color="#ff0000">red</font>')).toContain('<font color="#FF0000">')
  })

  test('<font color> rejects a non-hex value', () => {
    const html = renderMarkdown('<font color="url(evil)">x</font>')
    expect(html).not.toContain('color=')
  })

  test('legacy style color becomes paint plus the class that renders it', () => {
    const html = renderMarkdown('<span style="color:#00ff00">green</span>')
    expect(html).toContain('--ldc-color:#00FF00')
    expect(html).toContain('ldc-inline-color')
  })

  test('an existing class is preserved when the inline color is converted', () => {
    const html = renderMarkdown('<span class="ldc-inline-color" style="color:#00ff00">g</span>')
    expect(html).toContain('ldc-inline-color')
    expect(html).toContain('--ldc-color:#00FF00')
  })

  test('short hex is expanded, not passed through', () => {
    expect(normalizeStyleColor('#abc')).toBe('#AABBCC')
    expect(normalizeStyleColor('abc')).toBe('#AABBCC')
    expect(normalizeStyleColor('#AABBCC')).toBe('#AABBCC')
  })
})

describe('prism attribute allowlist', () => {
  const painted =
    '<span class="ldc-prism-paint ldc-prism-segment" data-prism-paint="solid" data-prism-kind="dialogue" data-prism-speaker="Ada" style="--ldc-color:#FF0000;--ldc-fallback:#FF0000">q</span>'

  test('keeps the contract attributes in native mode', () => {
    const html = sanitizeBodyHtml(painted, { prism: true })
    expect(html).toContain('data-prism-paint="solid"')
    expect(html).toContain('data-prism-kind="dialogue"')
    expect(html).toContain('data-prism-speaker="Ada"')
    expect(html).toContain('style="--ldc-color:#FF0000;--ldc-fallback:#FF0000"')
  })

  test('does not keep them on the plain path', () => {
    expect(sanitizeBodyHtml(painted, { prism: false })).not.toContain('data-prism-paint')
  })

  test('still strips script and handlers in native mode', () => {
    const html = sanitizeBodyHtml(
      '<span data-prism-paint="solid" onclick="x">q</span><script>bad()</script>',
      { prism: true },
    )
    expect(html).not.toContain('onclick')
    expect(html).not.toContain('bad()')
  })

  test('a prism attribute cannot carry markup', () => {
    const html = sanitizeBodyHtml('<span data-prism-speaker="<img src=x>">q</span>', { prism: true })
    expect(html).not.toContain('<img')
  })
})
