/**
 * Native Prism render pass: markdown source -> painted HTML.
 *
 * The pass inserts *markers* into the markdown source before rendering, then
 * replaces those markers with span tags in the rendered HTML. That ordering is
 * what makes it exact: a marker is ordinary text to `marked`, so it lands in the
 * output wherever the visible character it annotates landed, inside `<em>`,
 * across `<strong>`, at the end of a table cell, and so on. There is no attempt
 * to reconstruct a character-offset map from HTML, which is where every
 * post-render DOM painter gets into trouble.
 *
 * Why not paint live elements: the extension ran after mount, stashed the
 * previous class/style on each node so it could undo its work, and therefore
 * needed a `MutationObserver` to notice re-renders. This renderer runs before
 * the element exists — the spans are part of the string Preact receives — so the
 * tree Preact builds is already final. Nothing is observed, cleared, or undone.
 *
 * Marker choice: two Private Use Area characters, which cannot appear in user
 * text (they are non-characters for content purposes) and are invisible to
 * markdown. A plan whose offsets cannot be resolved simply yields no markers,
 * never a corrupt document.
 */

import { marked } from 'marked'
import { sanitizePaintAttribute } from '../lib/stylePaint'
import type { DialogueRenderModel, DialogueRenderSegment } from './adapter'

/** Marker pair. `\uE000` opens a span, `\uE001` closes one. */
export const OPEN_MARK = '\uE000'
export const CLOSE_MARK = '\uE001'

export interface MarkedSource {
  source: string
  /** Segments that produced a marker pair, outermost first. */
  marked: number
  /** Segments whose offsets did not fit the visible text. */
  skipped: number
}

/**
 * Returns the markdown source with one marker pair around each segment.
 *
 * Segments are sorted outermost-first and insertion is a single pass, so nested
 * segments produce nested markers rather than crossed ones. A partially
 * overlapping segment is dropped: the paint is worth less than valid markup.
 */
export function markSource(source: string, model: DialogueRenderModel | null): MarkedSource {
  if (!model || model.segments.length === 0) return { source, marked: 0, skipped: 0 }
  const length = source.length
  const usable = nestedOnly(
    model.segments.filter(
      (segment) =>
        segment.kind !== 'ignored' &&
        Number.isFinite(segment.start) &&
        Number.isFinite(segment.end) &&
        segment.start >= 0 &&
        segment.end > segment.start &&
        segment.end <= length,
    ),
  )
  const skipped = model.segments.length - usable.length
  if (!usable.length) return { source, marked: 0, skipped }

  const opens = new Map<number, string[]>()
  const closes = new Map<number, string[]>()
  for (const segment of usable) {
    const open = opens.get(segment.start) ?? []
    open.push(OPEN_MARK)
    opens.set(segment.start, open)
    const close = closes.get(segment.end) ?? []
    close.push(CLOSE_MARK)
    closes.set(segment.end, close)
  }

  let output = ''
  for (let index = 0; index <= length; index += 1) {
    const closing = closes.get(index)
    if (closing) {
      // Closers innermost-first: the reverse of the open order at that depth.
      output += closing.reverse().join('')
    }
    const opening = opens.get(index)
    if (opening) output += opening.join('')
    if (index < length) output += source[index] as string
  }
  return { source: output, marked: usable.length, skipped }
}

/** Keeps only segments that nest or sit side by side, dropping crossed ones. */
function nestedOnly(segments: readonly DialogueRenderSegment[]): DialogueRenderSegment[] {
  const sorted = [...segments].sort((left, right) => left.start - right.start || right.end - left.end)
  const accepted: DialogueRenderSegment[] = []
  let outermostEnd = -1
  for (const segment of sorted) {
    if (segment.start >= outermostEnd) {
      outermostEnd = segment.end
      accepted.push(segment)
      continue
    }
    // Inside the previous block: accept only if strictly contained, which is
    // what makes it a valid nested span.
    const parent = accepted[accepted.length - 1] as DialogueRenderSegment
    if (segment.end <= parent.end) accepted.push(segment)
  }
  return accepted
}

function escapeAttribute(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Serializes a segment's opening tag.
 *
 * Attribute names are escaped and values escaped. The style map holds only the
 * three Prism paint properties, and each value is re-validated here, so a plan
 * object built elsewhere cannot smuggle a declaration through the renderer.
 */
export function segmentOpenTag(segment: DialogueRenderSegment): string {
  const attributes = [
    `class="${escapeAttribute(segment.className)}"`,
    ...Object.entries(segment.attributes).map(
      ([name, value]) => `${escapeAttribute(name)}="${escapeAttribute(value)}"`,
    ),
  ]
  const declarations = Object.entries(segment.style)
    .filter(([name]) => name === '--ldc-color' || name === '--ldc-fallback' || name === '--ldc-gradient')
    .map(([name, value]) => `${name}:${value}`)
    .join(';')
  const paint = sanitizePaintAttribute(declarations)
  if (paint) attributes.push(`style="${escapeAttribute(paint)}"`)
  return `<span ${attributes.join(' ')}>`
}

/**
 * Replaces marker pairs in rendered HTML with the segment tags they stand for.
 *
 * Markers may be split across HTML — an open marker inside `<em>` and its close
 * outside it — which would leave the span unbalanced. Runs of markup between a
 * pair are therefore closed and reopened around any tag they cross, so the
 * result is always well nested.
 */
export function expandMarkers(
  html: string,
  model: DialogueRenderModel,
  segments: readonly DialogueRenderSegment[] = model.segments,
): string {
  if (!html.includes(OPEN_MARK) && !html.includes(CLOSE_MARK)) return html
  const byStart = [...segments].sort((left, right) => left.start - right.start || right.end - left.end)
  let cursor = 0
  let output = ''
  const active: DialogueRenderSegment[] = []
  let segmentIndex = 0

  const closeAll = () => {
    for (let index = active.length - 1; index >= 0; index -= 1) output += '</span>'
    active.length = 0
  }
  const reopenAll = () => {
    for (const segment of active) output += segmentOpenTag(segment)
  }

  while (cursor < html.length) {
    if (html.startsWith(OPEN_MARK, cursor)) {
      const segment = byStart[segmentIndex]
      segmentIndex += 1
      if (segment) {
        output += segmentOpenTag(segment)
        active.push(segment)
      }
      cursor += OPEN_MARK.length
      continue
    }
    if (html.startsWith(CLOSE_MARK, cursor)) {
      const segment = active.pop()
      if (segment) output += '</span>'
      cursor += CLOSE_MARK.length
      continue
    }
    if (html[cursor] === '<' && active.length) {
      const close = html.indexOf('>', cursor + 1)
      if (close < 0) {
        output += html.slice(cursor)
        break
      }
      const tag = html.slice(cursor, close + 1)
      // An inline tag inside a painted run must not sit between our open span
      // and its close; close, emit the tag, reopen. Block tags do the same and
      // the browser repairs the nesting, which is the standard trick for
      // wrapping markup that crosses element boundaries.
      closeAll()
      output += tag
      reopenAll()
      cursor = close + 1
      continue
    }
    const nextOpen = html.indexOf(OPEN_MARK, cursor)
    const nextClose = html.indexOf(CLOSE_MARK, cursor)
    const nextMark = [nextOpen, nextClose].filter((value) => value >= 0).sort((a, b) => a - b)[0]
    const stop = nextMark ?? html.length
    output += html.slice(cursor, stop)
    cursor = stop
  }
  closeAll()
  return output
}

/** Result of one native render. */
export interface NativeRenderResult {
  html: string
  /** True when at least one span was painted. */
  painted: boolean
  /** Spans spliced into the HTML. */
  spans: number
  /** Spans the plan reported but the source could not fit. */
  skipped: number
}

/**
 * Renders message source with native Prism spans.
 *
 * Pure and total: `model: null` (native mode off, or no plan) returns exactly
 * what plain `marked` would produce, byte for byte.
 */
export function renderNative(
  source: string,
  model: DialogueRenderModel | null,
  heal: (value: string) => string,
): NativeRenderResult {
  const healed = heal(source)
  if (!model || model.segments.length === 0) {
    return { html: marked.parse(healed, { async: false }) as string, painted: false, spans: 0, skipped: 0 }
  }
  const markedSource = markSource(healed, model)
  const html = marked.parse(markedSource.source, { async: false }) as string
  if (!markedSource.marked) return { html, painted: false, spans: 0, skipped: markedSource.skipped }
  const expanded = expandMarkers(html, model)
  return {
    html: expanded,
    painted: true,
    spans: markedSource.marked,
    skipped: markedSource.skipped,
  }
}
