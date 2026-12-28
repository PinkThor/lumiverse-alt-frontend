/**
 * Pure render plan.
 *
 * Upstream `applyPaint`/`decorate` mutated live elements and stashed the previous
 * class/style in `data-prism-original-*` attributes so they could be undone.
 * This module produces the same information as data: which class list, which
 * attributes, which inline CSS variables belong on each span. The host applies
 * it; the host can also invert it because the "original" values are carried
 * explicitly rather than read back from the DOM.
 *
 * Output shape per span (`PrismRenderSpan`):
 *
 * ```html
 * <span class="ldc-prism-paint ldc-prism-segment"
 *       data-prism-paint="solid" data-prism-kind="dialogue"
 *       data-prism-speaker="Ada" data-prism-source="reporting-verb"
 *       data-prism-confidence="0.95" data-prism-message-id="m1"
 *       data-prism-segment-id="k9f2"
 *       style="--ldc-fallback:#112233;--ldc-color:#112233">
 *   "dialogue"
 * </span>
 * ```
 */

import { CSS_CONTRACT, LOW_CONFIDENCE_THRESHOLD } from './constants';
import { paintBackground, safePaint, safeChannels, type Channels, type Paint } from './color';
import type { Attribution, SegmentKind } from './segments';

/** Why a segment was left unpainted. Published as `data-prism-unresolved-reason`. */
export type UnresolvedReason =
  | 'hybrid-low-confidence'
  | 'tentative-speaker'
  | 'speaker-known-no-color'
  | 'ambiguous-color'
  | 'speaker-not-found'
  | 'no-dialogue-seed';

export interface RenderSpanInput {
  kind: SegmentKind;
  quote: string;
  segmentKey: string;
  contentHash: string;
  messageId: string;
  swipeId: number;
  start: number;
  end: number;
  attribution: Attribution;
  /** Paint for this speaker's channel, when paintable. */
  channels?: Channels | null;
  /** A pre-existing color tag on this run, if any. */
  existingColor?: string | null;
  /** Engine name; `hybrid` defers low-confidence paint. */
  engine?: string;
  /** Paint manually set, bypassing the defer threshold. */
  manual?: boolean;
  /** Number of speakers claiming `existingColor`. */
  existingColorOwners?: number;
  /**
   * The element's pre-plan class/title/tabindex. Hosts pass these so the plan
   * itself is a complete reversal record; omitted means "nothing to restore".
   */
  original?: { className: string | null; title: string | null; tabIndex: string | null };
}

export interface PrismRenderSpan {
  className: string;
  /** Attribute name -> serialized value. Booleans serialize as `'true'`. */
  attributes: Record<string, string>;
  /** Inline CSS custom properties, in emission order. */
  style: Record<string, string>;
  /** Text the span wraps. Escaping is the host's job. */
  text: string;
  /** Source offsets so the host can splice without re-matching. */
  range: { start: number; end: number };
  /** Offsets of the original (pre-plan) class/style, for reversal. */
  original: { className: string | null; title: string | null; tabIndex: string | null };
  /** True when the span carries paint; false when it is a marker only. */
  painted: boolean;
  kind: SegmentKind;
  segmentKey: string;
}

export interface PrismRenderPlan {
  messageId: string;
  swipeId: number;
  contentHash: string;
  engine: string;
  spans: PrismRenderSpan[];
  /** Spans the host must leave untouched, with the reason. */
  skipped: Array<{ segmentKey: string | null; reason: UnresolvedReason; kind: SegmentKind }>;
  /** Count of spans that will visibly change. */
  paintableCount: number;
  unresolvedCount: number;
}

/** Computes the paint style declaration set for a paint. */
export function paintStyle(paint: Paint): Record<string, string> {
  const style: Record<string, string> = {
    [CSS_CONTRACT.varFallback]: paint.anchor,
    [CSS_CONTRACT.varColor]: paint.stops[0],
  };
  if (paint.mode === 'gradient' && paint.stops.length >= 2) {
    style[CSS_CONTRACT.varGradient] = paintBackground(paint);
  }
  return style;
}

/**
 * `class` + attribute string for a paint, matching upstream `paintAttrs`.
 * Exposed for hosts that assemble HTML themselves.
 */
export function paintAttributes(paint: Paint, extraClass = ''): { className: string; attributes: string; style: string } {
  const safe = safePaint(paint);
  const className = [CSS_CONTRACT.paintClass, extraClass].filter(Boolean).join(' ');
  const style = Object.entries(paintStyle(safe))
    .map(([property, value]) => `${property}:${value};`)
    .join('');
  const attributes = [
    `class="${className}"`,
    `${CSS_CONTRACT.dataPaint}="${safe.mode}"`,
    `style="${style}"`,
  ].join(' ');
  return { className, attributes, style };
}

/**
 * Decides why a segment cannot be painted. Order matters: the first applicable
 * reason is what the user sees in the tooltip.
 */
export function unresolvedReason(input: {
  hybridDeferred?: boolean;
  tentative?: boolean;
  speakerKey?: string | null;
  paintable?: boolean;
  existingColor?: string | null;
  existingColorOwners?: number;
}): UnresolvedReason | null {
  if (input.hybridDeferred) return 'hybrid-low-confidence';
  if (input.tentative) return 'tentative-speaker';
  if (input.speakerKey && input.paintable === false) return 'speaker-known-no-color';
  if (!input.speakerKey && input.existingColor) {
    return (input.existingColorOwners ?? 0) > 1 ? 'ambiguous-color' : 'speaker-not-found';
  }
  if (!input.speakerKey) return 'no-dialogue-seed';
  return null;
}

/**
 * Builds one plan span. Pure: everything it needs is in the input.
 *
 * `painted` requires all of: a resolved speaker, an enabled channel, a paint,
 * and (for hybrid) confidence at or above the defer threshold — unless the
 * attribution is manual.
 */
export function planSpan(input: RenderSpanInput, markUncertain = true): PrismRenderSpan {
  const channels = input.channels ?? null;
  const channel =
    channels && input.kind === 'thought'
      ? channels.thought
      : channels && input.kind === 'dialogue'
        ? channels.dialogue
        : null;
  const hybridDeferred =
    input.engine === 'hybrid' &&
    !input.manual &&
    input.attribution.source !== 'manual' &&
    input.attribution.confidence < 0.68;
  const paintable =
    input.kind !== 'ignored' &&
    Boolean(input.attribution.speakerKey) &&
    channel?.enabled === true &&
    !hybridDeferred;

  const className: string[] = [];
  if (paintable) className.push(CSS_CONTRACT.paintClass);
  className.push(CSS_CONTRACT.segmentClass);
  if (!paintable) className.push(CSS_CONTRACT.unpaintedClass);

  const attributes: Record<string, string> = {
    [CSS_CONTRACT.dataMessageId]: input.messageId,
    [CSS_CONTRACT.dataSegmentId]: input.segmentKey,
    [CSS_CONTRACT.dataKind]: input.kind,
    [CSS_CONTRACT.dataSpeaker]: input.attribution.speakerName ?? '',
    [CSS_CONTRACT.dataSource]: input.attribution.source,
    [CSS_CONTRACT.dataConfidence]: input.attribution.confidence.toFixed(2),
  };
  if (paintable && channel) attributes[CSS_CONTRACT.dataPaint] = channel.paint.mode;

  const reason = unresolvedReason({
    hybridDeferred,
    tentative: false,
    speakerKey: input.attribution.speakerKey,
    paintable: Boolean(channel?.enabled),
    existingColor: input.existingColor ?? null,
    existingColorOwners: input.existingColorOwners,
  });
  if (reason) attributes[CSS_CONTRACT.dataUnresolvedReason] = reason;
  if (input.attribution.speakerKey && channel && !channel.enabled) {
    attributes[CSS_CONTRACT.dataNeedsColor] = 'true';
  }
  if (hybridDeferred) attributes[CSS_CONTRACT.dataHybridDeferred] = 'true';
  if (
    markUncertain &&
    input.attribution.confidence > 0 &&
    input.attribution.confidence < LOW_CONFIDENCE_THRESHOLD
  ) {
    attributes[CSS_CONTRACT.dataConfidenceLevel] = 'low';
  }

  const style = paintable && channel ? paintStyle(safePaint(channel.paint)) : {};
  return {
    className: className.join(' '),
    attributes,
    style,
    text: input.quote,
    range: { start: input.start, end: input.end },
    original: input.original ?? { className: null, title: null, tabIndex: null },
    painted: paintable,
    kind: input.kind,
    segmentKey: input.segmentKey,
  };
}

/** The tooltip text upstream sets as `title`, reproduced as data. */
export function spanTitle(input: {
  attribution: Attribution;
  hybridDeferred?: boolean;
  tentative?: boolean;
  existingColor?: string | null;
  existingColorOwners?: number;
  paintable?: boolean;
}): string {
  const { attribution } = input;
  if (input.hybridDeferred) {
    return `Hybrid left this unpainted: ${attribution.speakerName ?? 'speaker'} was only ${Math.round(
      attribution.confidence * 100,
    )}% certain. Right-click to confirm.`;
  }
  if (input.tentative) return `${attribution.speakerName ?? 'Speaker'} \u00b7 observed by Hybrid, awaiting approval`;
  if (attribution.speakerKey) {
    return input.paintable === false
      ? `${attribution.speakerName ?? 'Speaker'} \u00b7 identified, but no color is assigned yet`
      : `${attribution.speakerName ?? 'Speaker'} \u00b7 assigned from ${attribution.source} \u00b7 ${Math.round(
          attribution.confidence * 100,
        )}%`;
  }
  if (input.existingColor) {
    return `Existing ${input.existingColor} \u00b7 ${
      (input.existingColorOwners ?? 0) > 1 ? 'claimed by multiple speakers' : 'speaker unknown'
    }`;
  }
  return 'Prism could not identify this speaker';
}

/** Rebuilds a `Channels` value for a candidate's existing paint. */
export function channelsForCandidate(
  binding: { channels?: unknown; color?: unknown } | null | undefined,
): Channels | null {
  if (!binding) return null;
  return safeChannels(binding.channels as never, binding.color);
}

/**
 * Assembles a plan from already-segmented spans.
 *
 * `skipped` lists segments the host should leave alone; `unresolvedCount` is
 * what the UI shows as "review" pressure.
 */
export function buildRenderPlan(input: {
  messageId: string;
  swipeId: number;
  contentHash: string;
  engine?: string;
  spans: RenderSpanInput[];
  markUncertain?: boolean;
}): PrismRenderPlan {
  const engine = input.engine ?? 'hybrid';
  // A span may pin its own engine (e.g. a host mixing a dom overpass with a
  // hybrid review), otherwise the plan-level engine applies.
  const spans = input.spans.map((span) =>
    planSpan({ ...span, engine: span.engine ?? engine }, input.markUncertain ?? true),
  );
  const skipped: PrismRenderPlan['skipped'] = [];
  for (const span of spans) {
    const reason = span.attributes[CSS_CONTRACT.dataUnresolvedReason];
    if (span.painted || !reason) continue;
    skipped.push({ segmentKey: span.segmentKey, reason: reason as UnresolvedReason, kind: span.kind });
  }
  const paintableCount = spans.filter((span) => span.painted).length;
  return {
    messageId: input.messageId,
    swipeId: input.swipeId,
    contentHash: input.contentHash,
    engine,
    spans,
    skipped,
    paintableCount,
    unresolvedCount: skipped.length,
  };
}

/**
 * Serializes a plan span to HTML. Provided so tests can assert the exact
 * attribute contract, and so a non-DOM renderer (SSR, static export) can emit
 * identical markup. Escaping matches upstream `esc`.
 */
export function renderSpanHtml(span: PrismRenderSpan): string {
  const attributes = [
    `class="${escapeHtml(span.className)}"`,
    ...Object.entries(span.attributes).map(([name, value]) => `${name}="${escapeHtml(value)}"`),
    ...(Object.keys(span.style).length
      ? [
          `style="${Object.entries(span.style)
            .map(([property, value]) => `${property}:${escapeHtml(value)}`)
            .join(';')}"`,
        ]
      : []),
  ];
  return `<span ${attributes.join(' ')}>${escapeHtml(span.text)}</span>`;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/**
 * Reversal payload: what a host needs to undo one applied span.
 * Mirrors the `data-prism-original-*` bookkeeping upstream kept on the element,
 * but explicit, so reversal does not depend on reading the DOM back.
 */
export interface PrismReversalRecord {
  segmentKey: string;
  className: string | null;
  attributes: Record<string, string>;
  style: Record<string, string>;
  /** `'\0'` in upstream meant "there was no original property". */
  original: { className: string | null; title: string | null; tabIndex: string | null };
}

export function reversalFor(span: PrismRenderSpan): PrismReversalRecord {
  return {
    segmentKey: span.segmentKey,
    className: span.original.className,
    attributes: { ...span.attributes },
    style: { ...span.style },
    original: span.original,
  };
}
