/**
 * Markup rewriting ("bake") and existing-color ownership.
 *
 * Baking is the only operation in the whole core that produces *persistent*
 * changes to a message body, so it is deliberately defensive:
 *
 * - it refuses to write when the quote cannot be located exactly
 * - it prefers recoloring an existing exact enclosing tag over nesting a new one
 * - it reports `already-tagged` instead of rewriting when the color is correct
 * - it never reflows whitespace or entities; only the color token changes
 *
 * Ownership decides whether an existing `<font color>` tag is evidence for a
 * speaker. Current assignments beat historical ones; historical beat nothing;
 * a color claimed by two speakers resolves to nobody.
 */

import { normalizeHex } from './color';
import type { PrismBinding } from './types';
import {
  locateVisibleQuote,
  normalizeLocatorText,
  visibleSourceProjection,
  type QuoteLocator,
} from './markup';

/** Result of a bake attempt. `status` is the host-facing outcome. */
export interface BakeResult {
  content: string;
  changed: boolean;
  status: 'baked' | 'already-baked' | 'no-color' | 'quote-not-found';
  action?: string;
}

/** Candidate view used by ownership checks. */
export interface OwnershipCandidate {
  key: string;
  name: string;
  color?: string | null;
  tentative?: boolean;
  binding?: {
    color?: string | null;
    previousColors?: readonly string[] | null;
    channels?: {
      dialogue?: { paint?: { anchor?: string | null; stops?: readonly string[] | null } | null } | null;
      thought?: { paint?: { anchor?: string | null } | null } | null;
    } | null;
  } | null;
}

/** Colors a candidate currently claims. */
function currentColors(candidate: OwnershipCandidate): string[] {
  return [candidate.binding?.color ?? null, candidate.color ?? null]
    .map(normalizeHex)
    .filter((value): value is string => Boolean(value));
}

/** Colors a candidate used to claim (anchors, stops, history). */
function historicalColors(candidate: OwnershipCandidate): string[] {
  const binding = candidate.binding;
  return [
    binding?.channels?.dialogue?.paint?.anchor ?? null,
    ...(binding?.channels?.dialogue?.paint?.stops ?? []),
    binding?.channels?.thought?.paint?.anchor ?? null,
    ...(binding?.previousColors ?? []),
  ]
    .map(normalizeHex)
    .filter((value): value is string => Boolean(value));
}

/**
 * Who owns an existing color tag?
 *
 * Three tiers, in order:
 * 1. tentative candidates are ignored entirely; a pending observation cannot
 *    shadow a confirmed assignment
 * 2. current assignments (`color`, dialogue stop 0) win; if any exist, history
 *    is not consulted — this is what stops a migrated old anchor from
 *    out-voting the present owner
 * 3. otherwise historical evidence, then tentative evidence
 */
export function existingColorOwners(
  color: unknown,
  candidates: readonly OwnershipCandidate[],
): OwnershipCandidate[] {
  const normalized = normalizeHex(color);
  if (!normalized) return [];
  const confirmed = candidates.filter((candidate) => !candidate.tentative);
  const current = confirmed.filter((candidate) => currentColors(candidate).includes(normalized));
  if (current.length) return current;
  const historical = confirmed.filter((candidate) => historicalColors(candidate).includes(normalized));
  if (historical.length) return historical;
  return candidates.filter(
    (candidate) => candidate.tentative && historicalColors(candidate).includes(normalized),
  );
}

/** Exactly-one owner, or `null` when ambiguous/unowned. */
export function candidateForExistingColor(
  color: unknown,
  candidates: readonly OwnershipCandidate[],
): OwnershipCandidate | null {
  const matches = existingColorOwners(color, candidates);
  return matches.length === 1 ? (matches[0] as OwnershipCandidate) : null;
}

/** Builds an ownership candidate from a saved binding. */
export function ownershipCandidateFromBinding(binding: PrismBinding, key?: string): OwnershipCandidate {
  return {
    key: key ?? `character:${binding.speakerUid}`,
    name: binding.name,
    color: binding.color,
    binding: {
      color: binding.color,
      previousColors: binding.previousColors,
      channels: binding.channels,
    },
  };
}

/**
 * Recolors the exact tag that already encloses `range`.
 *
 * Returns `null` when no single tag encloses the whole quote exactly, in which
 * case {@link bakeQuoteMarkup} wraps instead. Matching the inner *projected*
 * text (tags stripped, markdown stripped, normalized) is what makes this safe:
 * it will not recolor a tag that merely overlaps.
 */
export function recolorExactEnclosingColorTag(
  content: unknown,
  range: { start: number; end: number },
  quote: unknown,
  color: string,
): { content: string; changed: boolean; action: string } | null {
  const source = String(content ?? '');
  const needle = normalizeLocatorText(quote);
  const pattern = /<(font|span)\b[^>]*>[\s\S]*?<\/\1>/gi;
  for (const match of source.matchAll(pattern)) {
    const tagName = String(match[1] ?? '').toLocaleLowerCase();
    const openingEndRelative = match[0].indexOf('>') + 1;
    const closingStartRelative = match[0].toLocaleLowerCase().lastIndexOf(`</${tagName}>`);
    if (openingEndRelative <= 0 || closingStartRelative < openingEndRelative) continue;
    const tagStart = match.index ?? 0;
    const innerStart = tagStart + openingEndRelative;
    const innerEnd = tagStart + closingStartRelative;
    if (range.start < innerStart || range.end > innerEnd) continue;
    const inner = match[0].slice(openingEndRelative, closingStartRelative);
    const projectedInner = normalizeLocatorText(visibleSourceProjection(inner, true).text);
    if (projectedInner !== needle) continue;
    const opening = match[0].slice(0, openingEndRelative);
    let recoloredOpening = opening;
    let currentColor: string | null = null;
    if (tagName === 'font') {
      const colorMatch = opening.match(/\bcolor\s*=\s*(["']?)(#[0-9a-f]{3,6})\1/i);
      if (!colorMatch) continue;
      currentColor = normalizeHex(colorMatch[2]);
      recoloredOpening = opening.replace(
        /(\bcolor\s*=\s*)(["']?)(#[0-9a-f]{3,6})\2/i,
        (_match, prefix: string, quoteMark: string) => `${prefix}${quoteMark}${color}${quoteMark}`,
      );
    } else {
      const styleMatch = opening.match(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i);
      if (!styleMatch) continue;
      const style = styleMatch[2] ?? '';
      const colorDecl = style.match(/(^|;)\s*color\s*:\s*([^;]+)/i);
      if (!colorDecl) continue;
      currentColor = normalizeHex(String(colorDecl[2] ?? '').trim());
      const nextStyle = style.replace(/(^|;)(\s*color\s*:\s*)([^;]+)/i, (_m, lead: string, prefix: string) => {
        return `${lead}${prefix}${color}`;
      });
      recoloredOpening = opening.replace(styleMatch[0], styleMatch[0].replace(style, nextStyle));
    }
    if (currentColor === color) return { content: source, changed: false, action: 'already-tagged' };
    if (recoloredOpening === opening) continue;
    return {
      content:
        source.slice(0, tagStart) +
        recoloredOpening +
        match[0].slice(openingEndRelative) +
        source.slice(tagStart + match[0].length),
      changed: true,
      action: tagName === 'span' ? 'recolored-span' : 'recolored-tag',
    };
  }
  return null;
}

/**
 * Bakes one quote's color into a message body.
 *
 * @param locator `quote`, `occurrenceIndex`, and context windows; used to find
 *   the exact segment the user pointed at.
 */
export function bakeQuoteMarkup(content: unknown, locator: QuoteLocator & { quote?: unknown }, color: unknown): BakeResult {
  const normalized = normalizeHex(color);
  const source = String(content ?? '');
  if (!normalized) return { content: source, changed: false, status: 'no-color' };
  const range = locateVisibleQuote(source, locator.quote, locator);
  if (!range) return { content: source, changed: false, status: 'quote-not-found' };
  const existing = recolorExactEnclosingColorTag(source, range, locator.quote, normalized);
  if (existing) {
    return {
      content: existing.content,
      changed: existing.changed,
      action: existing.action,
      status: existing.changed ? 'baked' : 'already-baked',
    };
  }
  return {
    content: `${source.slice(0, range.start)}<font color="${normalized}">${source.slice(range.start, range.end)}</font>${source.slice(range.end)}`,
    changed: true,
    action: 'wrapped-tag',
    status: 'baked',
  };
}
