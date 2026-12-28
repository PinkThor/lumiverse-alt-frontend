/**
 * Typed adapter boundary for structured dialogue spans.
 *
 * The renderer never consumes PrismCore shapes directly and PrismCore never
 * learns about this frontend. Two producers can feed the same render tree:
 *
 * - {@link fromPrismPlan}: a PrismCore `PrismRenderPlan` (the Prism path).
 * - {@link fromStructuredSpans}: harness-supplied structured dialogue spans,
 *   for a future generator that reports speakers structurally instead of
 *   emitting `<font color>` tags.
 *
 * Both produce {@link DialogueRenderModel}. The renderer, the cache, and the
 * tests only ever see that model, so replacing the producer does not touch the
 * component tree. Nothing here imports React, DOM, or a host API.
 */

export type DialogueKind = 'dialogue' | 'thought' | 'ignored'

/** A validated paint: one or more hex stops plus an optional gradient. */
export interface DialoguePaint {
  mode: 'solid' | 'gradient'
  stops: string[]
  angle?: number
  anchor: string
  type?: 'radial'
}

/** The resolved paint for one channel, already validated by the producer. */
export interface DialogueChannels {
  dialogue: { enabled: boolean; paint: DialoguePaint }
  thought: { enabled: boolean; paint: DialoguePaint; linkedToDialogue?: boolean }
}

/**
 * One span a producer wants painted.
 *
 * `start`/`end` are offsets into the message's *source* content (the string
 * before markdown rendering), not into rendered HTML.
 */
export interface DialogueSpanInput {
  kind: DialogueKind
  text: string
  start: number
  end: number
  segmentKey: string
  speakerName?: string | null
  /** Producer-specific evidence label; surfaced as `data-prism-source`. */
  source?: string
  confidence?: number
  channels?: DialogueChannels | null
  /** A pre-existing color on this run, used only as evidence/tooltip data. */
  existingColor?: string | null
  /** Legacy color markup around this run, published for reversal/debug. */
  originalColor?: string | null
}

/** A resolved, render-ready segment. */
export interface DialogueRenderSegment {
  kind: DialogueKind
  text: string
  start: number
  end: number
  segmentKey: string
  className: string
  /** `data-prism-*` attributes, already serialized to strings. */
  attributes: Record<string, string>
  /** Paint as a CSS custom-property map, e.g. `{ '--ldc-color': '#FF0000' }`. */
  style: Record<string, string>
  painted: boolean
}

export interface DialogueRenderModel {
  messageId: string
  swipeId: number
  contentHash: string
  engine: string
  segments: DialogueRenderSegment[]
  /**
   * True while the reply is still streaming. Gradients are flattened to their
   * first stop and the bubble carries `data-prism-streaming`, matching the
   * extension's streaming solid fallback.
   */
  streaming: boolean
  paintableCount: number
  unresolvedCount: number
}

/** Options shared by both producers. */
export interface AdaptOptions {
  messageId: string
  swipeId: number
  contentHash: string
  engine?: string
  streaming?: boolean
  markUncertain?: boolean
}

const PAINT_CLASS = 'ldc-prism-paint'
const SEGMENT_CLASS = 'ldc-prism-segment'
const UNPAINTED_CLASS = 'ldc-prism-unpainted'
const LOW_CONFIDENCE_THRESHOLD = 0.7
const HYBRID_DEFER_THRESHOLD = 0.68

/** Escapes into the attribute/text alphabet the HTML string path expects. */
export function escapeText(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function paintFor(
  channels: DialogueChannels | null | undefined,
  kind: DialogueKind,
): DialoguePaint | null {
  if (!channels || kind === 'ignored') return null
  const channel = kind === 'thought' ? channels.thought : channels.dialogue
  return channel?.enabled ? channel.paint : null
}

/**
 * A gradient cannot be painted mid-stream: the browser would repaint a
 * clipped background on every token. Collapse to the first stop, which is what
 * the extension's `[data-prism-streaming]` CSS rule does visually.
 */
function streamingPaint(paint: DialoguePaint): DialoguePaint {
  if (paint.mode !== 'gradient' || paint.stops.length < 2) return paint
  const first = paint.stops[0] as string
  return { mode: 'solid', stops: [first], anchor: paint.anchor }
}

function paintStyle(paint: DialoguePaint): Record<string, string> {
  const style: Record<string, string> = {
    '--ldc-fallback': paint.anchor,
    '--ldc-color': paint.stops[0] as string,
  }
  if (paint.mode === 'gradient' && paint.stops.length >= 2) {
    const stops = paint.stops.join(',')
    style['--ldc-gradient'] =
      paint.type === 'radial'
        ? `radial-gradient(ellipse,${stops})`
        : `linear-gradient(${paint.angle ?? 90}deg,${stops})`
  }
  return style
}

/**
 * Resolves one producer span into render classes, attributes and paint.
 *
 * The rules mirror the extension contract the installed Prism publishes, so
 * stored CSS and any downstream selector keep working:
 * painted spans carry `ldc-prism-paint ldc-prism-segment`; unpainted ones carry
 * `ldc-prism-segment ldc-prism-unpainted`; `data-prism-*` names come from
 * {@link PrismSpanAttributes}; gradients publish `--ldc-gradient` with no
 * spaces after the commas.
 */
function resolveSegment(
  span: DialogueSpanInput,
  options: AdaptOptions,
): DialogueRenderSegment {
  const streaming = options.streaming === true
  const deferredHybrid =
    (options.engine ?? 'hybrid') === 'hybrid' &&
    span.source !== 'manual' &&
    (span.confidence ?? 0) < HYBRID_DEFER_THRESHOLD
  const paint = paintFor(span.channels, span.kind)
  const painted = Boolean(paint) && span.kind !== 'ignored' && !deferredHybrid
  const effective = painted && paint ? (streaming ? streamingPaint(paint) : paint) : null

  const className = [painted ? PAINT_CLASS : '', SEGMENT_CLASS, painted ? '' : UNPAINTED_CLASS]
    .filter(Boolean)
    .join(' ')

  const attributes: Record<string, string> = {
    'data-prism-message-id': options.messageId,
    'data-prism-segment-id': span.segmentKey,
    'data-prism-kind': span.kind,
    'data-prism-speaker': span.speakerName ?? '',
    'data-prism-source': span.source ?? 'host-structured',
    'data-prism-confidence': (span.confidence ?? 0).toFixed(2),
  }
  if (effective) attributes['data-prism-paint'] = effective.mode
  if (deferredHybrid) attributes['data-prism-hybrid-deferred'] = 'true'
  if (painted && span.confidence != null && span.confidence < LOW_CONFIDENCE_THRESHOLD && options.markUncertain !== false) {
    attributes['data-prism-confidence-level'] = 'low'
  }
  if (span.originalColor) attributes['data-prism-original-color'] = span.originalColor

  return {
    kind: span.kind,
    text: span.text,
    start: span.start,
    end: span.end,
    segmentKey: span.segmentKey,
    className,
    attributes,
    style: effective ? paintStyle(effective) : {},
    painted,
  }
}

function finish(segments: DialogueRenderSegment[], options: AdaptOptions): DialogueRenderModel {
  const ordered = [...segments].sort((left, right) => left.start - right.start || right.end - left.end)
  return {
    messageId: options.messageId,
    swipeId: options.swipeId,
    contentHash: options.contentHash,
    engine: options.engine ?? 'hybrid',
    segments: ordered,
    streaming: options.streaming === true,
    paintableCount: ordered.filter((segment) => segment.painted).length,
    unresolvedCount: ordered.filter((segment) => !segment.painted).length,
  }
}

/**
 * Producer 2: structured dialogue spans from a harness.
 *
 * A generator that knows its speakers does not need `<font color>` tags at
 * all. It reports the runs and their speakers; the same renderer paints them.
 * This function is the entire integration surface for that future: no
 * PrismCore import, no DOM.
 */
export function fromStructuredSpans(
  spans: readonly DialogueSpanInput[],
  options: AdaptOptions,
): DialogueRenderModel {
  return finish(
    spans
      .filter((span) => span.kind !== 'ignored' && span.end > span.start)
      .map((span) => resolveSegment(span, options)),
    options,
  )
}

/** A span shape PrismCore's `PrismRenderPlan` already resolved. */
export interface PrismPlanSpan {
  className: string
  attributes: Record<string, string>
  style: Record<string, string>
  text: string
  range: { start: number; end: number }
  painted: boolean
  kind: string
  segmentKey: string
}

/**
 * Producer 1: a PrismCore render plan.
 *
 * PrismCore already decided classes, attributes and paint; this only carries
 * them across the boundary and applies the streaming fallback, so the shape is
 * identical to {@link fromStructuredSpans} output.
 */
export function fromPrismPlan(
  plan: {
    messageId: string
    swipeId: number
    contentHash: string
    engine: string
    spans: readonly PrismPlanSpan[]
  },
  options: { streaming?: boolean; markUncertain?: boolean } = {},
): DialogueRenderModel {
  const streaming = options.streaming === true
  const segments: DialogueRenderSegment[] = plan.spans.map((span) => {
    const style: Record<string, string> = { ...span.style }
    let className = span.className
    let painted = span.painted
    if (streaming && painted && span.attributes['data-prism-paint'] === 'gradient') {
      // Streaming solid fallback: keep the first stop, drop the gradient.
      delete style['--ldc-gradient']
      painted = true
      className = className
    }
    return {
      kind: (span.kind === 'thought' ? 'thought' : span.kind === 'ignored' ? 'ignored' : 'dialogue') as DialogueKind,
      text: span.text,
      start: span.range.start,
      end: span.range.end,
      segmentKey: span.segmentKey,
      className,
      attributes: { ...span.attributes },
      style,
      painted,
    }
  })
  return {
    messageId: plan.messageId,
    swipeId: plan.swipeId,
    contentHash: plan.contentHash,
    engine: plan.engine,
    segments: segments.sort((left, right) => left.start - right.start || right.end - left.end),
    streaming,
    paintableCount: segments.filter((segment) => segment.painted).length,
    unresolvedCount: segments.filter((segment) => !segment.painted).length,
  }
}
