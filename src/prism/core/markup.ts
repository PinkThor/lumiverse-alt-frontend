/**
 * Portable markup extraction and quote location.
 *
 * Prism never parses arbitrary HTML; it recognises exactly three portable
 * color carriers and treats everything else as text. This module reproduces
 * that deliberately narrow surface:
 *
 * | carrier | pattern |
 * |---|---|
 * | `font` | `<font color="#RRGGBB">…</font>` |
 * | `inline-style` | `<span style="…color:#RRGGBB…">…</span>` |
 * | `bbcode` | `[color=#RRGGBB]…[/color]` |
 *
 * All functions are pure: they return ranges and rewritten strings, never DOM.
 */

import { normalizeHex } from './color';
import type { TagSource } from './constants';

/** A color-carrying region of a message body. */
export interface ColorTag {
  start: number;
  end: number;
  color: string;
  quote: string;
  source: TagSource;
}

/** A color region with no decoded text, as used by transcript scanning. */
export interface ColorRange {
  start: number;
  end: number;
  color: string;
}

const COLOR_HEX = '(#[0-9a-f]{3,6})';

/** Strips tags/entities down to the words a reader would see. */
export function decodeObservedText(value: unknown): string {
  return String(value ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts every color carrier in document order.
 *
 * Overlapping tags are resolved to the outermost: a tag fully contained inside
 * an earlier one is dropped, because the first tag already claims that text.
 */
export function extractPortableColorTags(content: unknown): ColorTag[] {
  const text = String(content ?? '');
  const found: ColorTag[] = [];
  const patterns: Array<{ source: TagSource; pattern: RegExp }> = [
    {
      source: 'font',
      pattern: new RegExp(`<font\\b[^>]*\\bcolor\\s*=\\s*["']?${COLOR_HEX}["']?[^>]*>([\\s\\S]*?)<\\/font>`, 'gi'),
    },
    {
      source: 'inline-style',
      pattern: new RegExp(
        `<span\\b[^>]*\\bstyle\\s*=\\s*["'][^"']*\\bcolor\\s*:\\s*${COLOR_HEX}[^"']*["'][^>]*>([\\s\\S]*?)<\\/span>`,
        'gi',
      ),
    },
    {
      source: 'bbcode',
      pattern: new RegExp(`\\[color\\s*=\\s*["']?${COLOR_HEX}["']?\\]([\\s\\S]*?)\\[\\/color\\]`, 'gi'),
    },
  ];
  for (const { source, pattern } of patterns) {
    for (const match of text.matchAll(pattern)) {
      const color = normalizeHex(match[1]);
      const quote = decodeObservedText(match[2]);
      if (!color || !quote) continue;
      const start = match.index ?? 0;
      found.push({ start, end: start + match[0].length, color, quote, source });
    }
  }
  return found
    .sort((left, right) => left.start - right.start || right.end - left.end)
    .filter(
      (entry, index, list) =>
        !list.slice(0, index).some((parent) => entry.start >= parent.start && entry.end <= parent.end),
    );
}

/**
 * Color regions with entity-decoded text, used by transcript registry import.
 *
 * The returned `text` is the decoded body so ranges line up with what a reader
 * sees, while `ranges` keeps original offsets into `text`.
 */
export function styledColorRanges(value: unknown): { text: string; ranges: ColorRange[] } {
  const text = String(value ?? '')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  const ranges: ColorRange[] = [];
  const patterns: RegExp[] = [
    /<font\b[^>]*\bcolor\s*=\s*["']?(#[0-9a-f]{6}|#[0-9a-f]{3})["']?[^>]*>[\s\S]*?<\/font>/gi,
    /<span\b[^>]*\bstyle\s*=\s*["'][^"']*\bcolor\s*:\s*(#[0-9a-f]{6}|#[0-9a-f]{3})[^"']*["'][^>]*>[\s\S]*?<\/span>/gi,
    /\[color\s*=\s*["']?(#[0-9a-f]{6}|#[0-9a-f]{3})["']?\][\s\S]*?\[\/color\]/gi,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const color = normalizeHex(match[1]);
      const start = match.index ?? 0;
      if (color) ranges.push({ color, start, end: start + match[0].length });
    }
  }
  return { text, ranges };
}

/** Entity kinds the locator understands. */
const NAMED_ENTITIES: Record<string, string> = {
  quot: '"',
  apos: "'",
  '#39': "'",
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  ldquo: '\u201c',
  rdquo: '\u201d',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
};

/** Decodes one entity starting at `index`, or `null` if none starts there. */
export function decodeProjectionEntity(
  source: string,
  index: number,
): { value: string; length: number } | null {
  const tail = source.slice(index);
  const named = tail.match(/^&(quot|apos|#39|amp|lt|gt|nbsp|ldquo|rdquo|lsquo|rsquo|ndash|mdash|hellip);/i);
  if (named) {
    const key = (named[1] ?? '').toLocaleLowerCase();
    return { value: NAMED_ENTITIES[key] ?? '', length: named[0].length };
  }
  const numeric = tail.match(/^&#(x[0-9a-f]+|\d+);/i);
  if (!numeric) return null;
  const body = numeric[1] ?? '';
  const code = body[0]?.toLocaleLowerCase() === 'x' ? parseInt(body.slice(1), 16) : parseInt(body, 10);
  if (!Number.isFinite(code) || code <= 0) return null;
  try {
    return { value: String.fromCodePoint(code), length: numeric[0].length };
  } catch {
    return null;
  }
}

/** Visible text plus an index map back into the source string. */
export interface VisibleProjection {
  text: string;
  map: Array<{ start: number; end: number }>;
}

/**
 * Projects a message body to what the reader sees, keeping offsets.
 *
 * Removed: escaped legacy tags (`&lt;font ...&gt;`), BBCode color wrappers, HTML
 * tags (with a 1200-char guard so a stray `<` cannot eat the message), and
 * optionally Markdown emphasis markers. Entities are decoded and their spans
 * map back to the entity source.
 */
export function visibleSourceProjection(content: unknown, stripMarkdown = false): VisibleProjection {
  const source = String(content ?? '');
  const chars: string[] = [];
  const map: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < source.length; ) {
    const rest = source.slice(index);
    const escapedTag = rest.match(/^&lt;\/?(?:font|span|em|i|strong|b)\b[\s\S]{0,600}?&gt;/i);
    if (escapedTag) {
      index += escapedTag[0].length;
      continue;
    }
    const bbcode = rest.match(/^\[\/?color(?:\s*=\s*[^\]]+)?\]/i);
    if (bbcode) {
      index += bbcode[0].length;
      continue;
    }
    if (source[index] === '<') {
      const end = source.indexOf('>', index + 1);
      if (end >= 0 && end - index <= 1200) {
        index = end + 1;
        continue;
      }
    }
    const entity = source[index] === '&' ? decodeProjectionEntity(source, index) : null;
    if (entity) {
      for (const char of entity.value) {
        chars.push(char);
        map.push({ start: index, end: index + entity.length });
      }
      index += entity.length;
      continue;
    }
    if (stripMarkdown && /[*_~`]/.test(source[index] as string)) {
      let end = index + 1;
      while (end < source.length && source[end] === source[index] && end - index < 3) end += 1;
      if (end - index <= 3) {
        index = end;
        continue;
      }
    }
    chars.push(source[index] as string);
    map.push({ start: index, end: index + 1 });
    index += 1;
  }
  return { text: chars.join(''), map };
}

/**
 * Folds typographic variants a quote may legitimately differ by: curly quotes,
 * dashes, zero-width characters, and NFKC compatibility forms.
 */
export function canonicalLocatorChunk(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015]/g, '-')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
}

/** Comparison key for locating a quote: canonical, whitespace-collapsed, lowercased. */
export function normalizeLocatorText(value: unknown): string {
  return canonicalLocatorChunk(value).replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}

/** Normalizes a projection while keeping a char -> source-range map. */
export function normalizedProjection(projection: VisibleProjection): {
  text: string;
  map: Array<{ start: number; end: number }>;
} {
  let text = '';
  const map: Array<{ start: number; end: number }> = [];
  let pendingSpace: { start: number; end: number } | null = null;
  for (let index = 0; index < projection.text.length; index += 1) {
    const sourceRange = projection.map[index];
    if (!sourceRange) continue;
    const chunk = canonicalLocatorChunk(projection.text[index]);
    for (const char of chunk) {
      if (/\s/u.test(char)) {
        if (!pendingSpace) pendingSpace = { start: sourceRange.start, end: sourceRange.end };
        else pendingSpace.end = sourceRange.end;
        continue;
      }
      if (pendingSpace && text) {
        text += ' ';
        map.push(pendingSpace);
      }
      pendingSpace = null;
      text += char.toLocaleLowerCase();
      map.push(sourceRange);
    }
  }
  return { text, map };
}

export function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let count = 0;
  while (count < limit && left[count] === right[count]) count += 1;
  return count;
}

export function commonSuffixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let count = 0;
  while (count < limit && left[left.length - 1 - count] === right[right.length - 1 - count]) count += 1;
  return count;
}

/** Detail a caller may supply to disambiguate a repeated quote. */
export interface QuoteLocator {
  occurrenceIndex?: number;
  contextBefore?: string;
  contextAfter?: string;
}

/**
 * Locates a quote inside a message body and returns source offsets.
 *
 * Two passes: literal source, then Markdown-stripped source (because the
 * frontend renders `*emphasis*` as text but the stored body still has markers).
 * Within a pass, context windows are scored first — that is what makes
 * "which of the three identical 'Yes.' lines" answerable — and only then does
 * `occurrenceIndex` pick among equals.
 */
export function locateVisibleQuote(
  content: unknown,
  quote: unknown,
  locator: QuoteLocator = {},
): { start: number; end: number; stripMarkdown: boolean } | null {
  const needle = normalizeLocatorText(quote);
  if (!needle) return null;
  const beforeNeedle = normalizeLocatorText(locator.contextBefore).slice(-100);
  const afterNeedle = normalizeLocatorText(locator.contextAfter).slice(0, 100);
  for (const stripMarkdown of [false, true]) {
    const projected = normalizedProjection(visibleSourceProjection(content, stripMarkdown));
    const candidates: Array<{ found: number; score: number }> = [];
    let offset = 0;
    while (offset <= projected.text.length - needle.length) {
      const found = projected.text.indexOf(needle, offset);
      if (found < 0) break;
      const before = projected.text.slice(Math.max(0, found - 100), found);
      const after = projected.text.slice(found + needle.length, found + needle.length + 100);
      const score = commonSuffixLength(before, beforeNeedle) + commonPrefixLength(after, afterNeedle);
      candidates.push({ found, score });
      offset = found + Math.max(1, needle.length);
    }
    if (!candidates.length) continue;
    let chosen: { found: number; score: number } | null = null;
    if (beforeNeedle || afterNeedle) {
      const ranked = [...candidates].sort((a, b) => b.score - a.score || a.found - b.found);
      const best = ranked[0] as { found: number; score: number };
      if (best.score > 0 && (!ranked[1] || best.score > (ranked[1] as { score: number }).score)) {
        chosen = best;
      }
    }
    if (!chosen) {
      const occurrenceIndex = Math.max(0, Number(locator.occurrenceIndex) || 0);
      if (occurrenceIndex < candidates.length) chosen = candidates[occurrenceIndex] as { found: number; score: number };
      else if (candidates.length === 1) chosen = candidates[0] as { found: number; score: number };
    }
    if (!chosen) return null;
    const first = projected.map[chosen.found];
    const last = projected.map[chosen.found + needle.length - 1];
    if (!first || !last || last.end <= first.start) return null;
    return { start: first.start, end: last.end, stripMarkdown };
  }
  return null;
}

/** Escapes a string for literal use inside a RegExp. */
export function escapeRegExp(value: unknown): string {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
