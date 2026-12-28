/**
 * Segmentation, attribution, and segment keys.
 *
 * This is the model-free heart of Prism's DOM overpass, ported out of the DOM:
 * where upstream walked `TreeWalker`/`Range` objects, this module walks a plain
 * block list and returns spans the host can apply. Every rule below is a
 * behaviour contract, not a suggestion — the confidence numbers and source
 * labels are what `data-prism-source` and `data-prism-confidence` publish, and
 * what the UI uses to explain itself.
 *
 * ## Blocks
 *
 * Text is grouped into blocks (paragraphs). Attribution is per block and per
 * order: the first quote in a block may use the block's speaker, and a resolved
 * quote seeds the next one. Two speakers alternating in a dialogue-only block
 * get the alternation rule.
 *
 * ## Segment keys
 *
 * Keys must be stable across reloads but change when the *content* changes, so
 * a saved override cannot silently attach to different words:
 *
 * - quote:   hash(`normalized\u241Fbefore48\u241Fafter48\u241Foccurrence`)
 * - existing: hash(`existing\u241Fcolor\u241Fnormalized\u241Findex`)
 * - thought (italics): hash(`thought\u241Fnormalized\u241Findex`)
 * - thought (single quotes): hash(`single-thought\u241Fnormalized\u241Findex`)
 *
 * `contentHash` is hash of the whole visible message text; an override only
 * applies when its stored `contentHash` still matches.
 */

import { VERBS, LOW_CONFIDENCE_THRESHOLD, HYBRID_DEFER_THRESHOLD, UNIT_SEP } from './constants';
import { hashText } from './hash';
import { escapeRegExp, normalizeLocatorText } from './markup';

/** Which evidence produced an attribution. Published as `data-prism-source`. */
export type AttributionSource =
  | 'manual'
  | 'existing-color'
  | 'speaker-label'
  | 'reporting-verb'
  | 'structural-speech-tag'
  | 'speech-noun'
  | 'action-beat'
  | 'paragraph-continuity'
  | 'previous-line'
  | 'alternation'
  | 'bubble-author'
  | 'fallback'
  | 'unresolved';

export interface Attribution {
  /** Candidate key, or `null` when unresolved. */
  speakerKey: string | null;
  speakerName: string | null;
  confidence: number;
  source: AttributionSource;
}

/** A speaker the attributor may choose. */
export interface AttributionCandidate {
  key: string;
  name: string;
  /** Lowercased names, aliases, and unique short-name parts. */
  names: string[];
  paintable: boolean;
  tentative?: boolean;
  primary?: boolean;
  color?: string | null;
}

export type SegmentKind = 'dialogue' | 'thought' | 'ignored';

/** One paragraph-equivalent unit of text. */
export interface TextBlock {
  /** Stable block id within the message; equal ids mean "same paragraph". */
  blockId: number;
  text: string;
}

/** A quoted run found in the message. */
export interface QuoteSegment {
  kind: SegmentKind;
  quote: string;
  /** Offset into the joined message text (blocks joined by blank lines). */
  start: number;
  end: number;
  blockId: number;
  segmentKey: string;
  occurrenceIndex: number;
  attribution: Attribution;
}

/** An existing `<font color>`/span/bbcode run, treated as identity evidence. */
export interface ExistingSegment {
  kind: SegmentKind;
  color: string;
  text: string;
  start: number;
  end: number;
  blockId: number;
  segmentKey: string;
  occurrenceIndex: number;
  attribution: Attribution;
}

export interface SegmentationOptions {
  /** Used to resolve manual overrides; index by override key. */
  overrides?: Record<string, { contentHash: string; segmentKey: string; speakerKey: string | null; kind: SegmentKind }>;
  messageId?: string;
  swipeId?: number;
  /** Attribution strictness. `strict` refuses heuristic guesses. */
  attributionMode?: 'strict' | 'balanced' | 'aggressive';
  /** Speaker inferred from the message bubble author, if any. */
  bubbleSpeakerKey?: string | null;
  /** When false, existing color runs are not used as evidence for later quotes. */
  useExistingAsEvidence?: boolean;
  /** Content hash to match against override records. */
  contentHash?: string;
  /** Speakers already attributed in earlier messages, newest last. */
  anchors?: string[];
  /** Last speaker in the previous turn. */
  lastTurnSpeakerKey?: string | null;
}

/** Confidence is floored/ceilinged into the two decimal places the UI shows. */
function conf(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Builds the lowercased name list for a candidate (name, aliases, short forms). */
export function candidateNames(
  name: unknown,
  aliases: readonly unknown[] = [],
  allNames: readonly unknown[] = [],
): string[] {
  const names = [name, ...aliases].map((value) => String(value ?? '').trim().toLowerCase()).filter(Boolean);
  const parts = String(name ?? '').split(/\s+/).filter((part) => part.length >= 2);
  for (const part of [parts[0], parts[parts.length - 1]]) {
    if (!part) continue;
    const owners = allNames.filter((other) =>
      String(other ?? '')
        .split(/\s+/)
        .some((token) => token.toLowerCase() === part.toLowerCase()),
    );
    if (owners.length === 1) names.push(part.toLowerCase());
  }
  return [...new Set(names)];
}

/** Whole-word name test, Unicode-aware. */
export function named(candidate: Pick<AttributionCandidate, 'names'>, text: unknown): boolean {
  const lower = String(text ?? '').toLowerCase();
  return candidate.names.some((name) =>
    new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(name)}(?=$|[^\\p{L}\\p{N}_])`, 'u').test(lower),
  );
}

/** True when a block contains nothing but quotes/punctuation (a dialogue exchange). */
export function dialogueOnlyBlock(value: unknown): boolean {
  return (
    String(value ?? '')
      .replace(/[\u201c][^\u201d\n]+[\u201d]|"[^"\n]+"/g, '')
      .replace(/[\s*_~()[\]{}.,!?;:'\u2014\u2013-]/g, '').length === 0
  );
}

/** The last two distinct anchors, oldest first. */
export function latestSpeakerPair(anchors: readonly string[]): string[] {
  const pair: string[] = [];
  for (let index = anchors.length - 1; index >= 0; index -= 1) {
    const speaker = anchors[index];
    if (speaker && !pair.includes(speaker)) pair.unshift(speaker);
    if (pair.length === 2) break;
  }
  return pair;
}

/**
 * Explicit evidence: labels, reporting verbs, speech nouns, and adjacent action
 * beats. Checked in descending confidence so the strongest signal wins.
 *
 * The eight probes and their confidences are an upstream contract; the UI shows
 * the percentage, and tests pin the numbers.
 */
export function explicit(
  text: string,
  start: number,
  end: number,
  candidates: readonly AttributionCandidate[],
): Attribution | null {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const beforeLine = before.slice(before.lastIndexOf('\n') + 1);
  const afterBreak = after.indexOf('\n');
  const afterLine = after.slice(0, afterBreak === -1 ? after.length : afterBreak);
  const verbs = VERBS.map((verb) => escapeRegExp(verb)).join('|');

  for (const candidate of candidates) {
    for (const rawName of candidate.names) {
      const name = escapeRegExp(rawName);
      const make = (confidence: number, source: AttributionSource): Attribution => ({
        speakerKey: candidate.key,
        speakerName: candidate.name,
        confidence,
        source,
      });
      if (
        new RegExp(`(?:^|\\n)\\s*(?:\\*\\*|\\[)?${name}(?:\\*\\*|\\])?\\s*(?::|[\u2014\u2013-])\\s*$`, 'iu').test(
          before,
        )
      ) {
        return make(0.99, 'speaker-label');
      }
      if (
        new RegExp(`${name}\\s+(?:${verbs})\\b(?:[^"\u201c\u201d\\n]{0,220})?$`, 'iu').test(
          beforeLine.slice(-300),
        )
      ) {
        return make(0.95, 'reporting-verb');
      }
      if (
        new RegExp(
          `^\\s*[,;.!?\u2014\u2013-]*\\s*(?:\\*\\*|\\[)?${name}(?:\\*\\*|\\])?\\s+(?:${verbs})\\b(?:[^"\u201c\u201d\\n]{0,220})?`,
          'iu',
        ).test(afterLine.slice(0, 300))
      ) {
        return make(0.95, 'reporting-verb');
      }
      if (
        new RegExp(
          `^\\s*[,;.!?\u2014\u2013-]*\\s*(?:${verbs})\\s+(?:\\*\\*|\\[)?${name}(?:\\*\\*|\\])?\\b`,
          'iu',
        ).test(afterLine.slice(0, 180))
      ) {
        return make(0.94, 'reporting-verb');
      }
      if (
        new RegExp(
          `^\\s*[,;.!?\u2014\u2013-]*\\s*(?:(?:came|rang|called)\\s+(?:from\\s+)?)?(?:\\*\\*|\\[)?${name}(?:\\*\\*|\\])?(?:['\u2019]s)?\\s+(?:voice|answer|reply|tone|words?)\\b`,
          'iu',
        ).test(afterLine.slice(0, 220))
      ) {
        return make(0.86, 'speech-noun');
      }
      if (
        new RegExp(
          `${name}(?:['\u2019]s)?\\s+(?:voice|answer|reply|tone|words?)\\b(?:[^"\u201c\u201d\\n]{0,180})?$`,
          'iu',
        ).test(beforeLine.slice(-240))
      ) {
        return make(0.85, 'speech-noun');
      }
      if (
        new RegExp(`${name}\\s+[\\p{Ll}][\\p{L}'\u2019-]{2,28}\\b(?:[^"\u201c\u201d\\n]{0,180})?$`, 'iu').test(
          beforeLine.slice(-240),
        )
      ) {
        return make(0.79, 'structural-speech-tag');
      }
      if (
        new RegExp(
          `^\\s*[,;.!?\u2014\u2013-]*\\s*(?:\\*\\*|\\[)?${name}(?:\\*\\*|\\])?\\s+[\\p{Ll}][\\p{L}'\u2019-]{2,28}\\b(?:[^"\u201c\u201d\\n]{0,180})?`,
          'iu',
        ).test(afterLine.slice(0, 240))
      ) {
        return make(0.79, 'structural-speech-tag');
      }
    }
  }
  return null;
}

export interface ResolveAttrInput {
  text: string;
  start: number;
  end: number;
  candidates: readonly AttributionCandidate[];
  bubbleKey?: string | null;
  sameBlockSpeakerKey?: string | null;
  anchors?: readonly string[];
  lastTurnSpeakerKey?: string | null;
  standalone: boolean;
  mode: 'strict' | 'balanced' | 'aggressive';
}

/**
 * Heuristic attribution ladder.
 *
 * Order is the contract. `strict` stops after explicit evidence and paragraph
 * continuity, which is what makes it safe for users who dislike guesses;
 * `aggressive` adds a last-resort fallback marked at 34%.
 */
export function resolveAttr(input: ResolveAttrInput): Attribution {
  const {
    text,
    start,
    end,
    candidates,
    bubbleKey,
    sameBlockSpeakerKey,
    anchors = [],
    lastTurnSpeakerKey,
    standalone,
    mode,
  } = input;
  const byKey = (key: string | null | undefined): AttributionCandidate | null =>
    key ? candidates.find((candidate) => candidate.key === key) || null : null;
  const make = (
    candidate: AttributionCandidate | null,
    confidence: number,
    source: AttributionSource,
  ): Attribution => ({
    speakerKey: candidate?.key ?? null,
    speakerName: candidate?.name ?? null,
    confidence: candidate ? conf(confidence) : 0,
    source: candidate ? source : 'unresolved',
  });

  const hit = explicit(text, start, end, candidates);
  if (hit) return hit;

  const sameBlock = byKey(sameBlockSpeakerKey);
  if (sameBlock) return make(sameBlock, 0.86, 'paragraph-continuity');
  if (mode === 'strict') return make(null, 0, 'unresolved');

  const before = text.slice(0, start);
  const line = before.slice(before.lastIndexOf('\n') + 1);
  const lines = before.split(/\r?\n/);
  const previousLine = lines.length > 1 ? (lines[lines.length - 2] ?? '') : '';

  const actionMatches = candidates.filter((candidate) => named(candidate, line.slice(-220)));
  if (actionMatches.length === 1 && /[.!?*]\s*$/.test(line)) {
    return make(actionMatches[0] as AttributionCandidate, 0.78, 'action-beat');
  }

  if (standalone && lastTurnSpeakerKey) {
    const pair = latestSpeakerPair(anchors);
    if (pair.length === 2) {
      const alternate = pair.find((key) => key !== lastTurnSpeakerKey);
      const candidate = byKey(alternate);
      if (candidate) return make(candidate, 0.76, 'alternation');
    }
  }

  if (previousLine && !/[\u201c\u201d"]/.test(previousLine)) {
    const previousMatches = candidates.filter((candidate) => named(candidate, previousLine.slice(-220)));
    if (previousMatches.length === 1) return make(previousMatches[0] as AttributionCandidate, 0.68, 'previous-line');
  }

  const bubble = byKey(bubbleKey);
  if (bubble) return make(bubble, candidates.length === 1 ? 0.84 : 0.61, 'bubble-author');
  if (candidates.length === 1) return make(candidates[0] as AttributionCandidate, 0.82, 'bubble-author');
  if (mode === 'aggressive') {
    const fallback = candidates.find((candidate) => candidate.primary) || candidates[0] || null;
    return make(fallback, 0.34, fallback ? 'fallback' : 'unresolved');
  }
  return make(null, 0, 'unresolved');
}

/**
 * Conservative attribution for thoughts. Thoughts get a *narrower* ladder than
 * dialogue: they never use reporting verbs, because "he thought" is exactly the
 * case that reads as narration. Confidences are lower by design.
 */
export function conservativeThoughtAttribution(input: {
  blockText: string;
  establishedSpeakerKey?: string | null;
  candidateNameByKey?: (key: string) => string | null;
  candidates: readonly AttributionCandidate[];
  bubbleKey?: string | null;
}): Attribution {
  const { blockText, establishedSpeakerKey, candidates, bubbleKey } = input;
  const namedMatches = candidates.filter((candidate) => named(candidate, blockText));
  if (namedMatches.length === 1) {
    const only = namedMatches[0] as AttributionCandidate;
    return { speakerKey: only.key, speakerName: only.name, confidence: 0.78, source: 'action-beat' };
  }
  const established = establishedSpeakerKey
    ? candidates.find((candidate) => candidate.key === establishedSpeakerKey) || null
    : null;
  if (established) {
    return { speakerKey: established.key, speakerName: established.name, confidence: 0.72, source: 'paragraph-continuity' };
  }
  const bubble = bubbleKey ? candidates.find((candidate) => candidate.key === bubbleKey) || null : null;
  if (bubble) {
    return {
      speakerKey: bubble.key,
      speakerName: bubble.name,
      confidence: candidates.length === 1 ? 0.82 : 0.61,
      source: 'bubble-author',
    };
  }
  if (candidates.length === 1) {
    const only = candidates[0] as AttributionCandidate;
    return { speakerKey: only.key, speakerName: only.name, confidence: 0.8, source: 'bubble-author' };
  }
  return { speakerKey: null, speakerName: null, confidence: 0, source: 'unresolved' };
}

/** Frozen quote segment key. */
export function quoteSegmentKey(
  quote: string,
  text: string,
  start: number,
  end: number,
  occurrenceIndex: number,
): string {
  const normalized = quote.replace(/\s+/g, ' ').trim().toLowerCase();
  return hashText(
    [
      normalized,
      text.slice(Math.max(0, start - 48), start),
      text.slice(end, end + 48),
      occurrenceIndex,
    ].join(UNIT_SEP),
  );
}

/** Frozen existing-color segment key. */
export function existingSegmentKey(color: string, text: string, index: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase();
  return hashText(['existing', color, normalized, index].join(UNIT_SEP));
}

/** Frozen italics-thought segment key. */
export function thoughtSegmentKey(quote: string, index: number): string {
  return hashText(['thought', quote.trim().toLowerCase(), String(index)].join(UNIT_SEP));
}

/** Frozen single-quote-thought segment key. */
export function singleThoughtSegmentKey(quote: string, index: number): string {
  return hashText(['single-thought', quote.trim().toLowerCase(), index].join(UNIT_SEP));
}

/** Override storage key. */
export function overrideKey(messageId: unknown, swipeId: unknown, segmentKey: unknown): string {
  return `${String(messageId ?? '')}:${Math.max(0, Number(swipeId) || 0)}:${String(segmentKey ?? '')}`;
}

/**
 * Looks up a manual override, but only when it still describes this content.
 * A hash mismatch means the message was edited or re-swiped, so the override is
 * treated as absent rather than applied to different words.
 */
export function overrideFor(
  overrides: SegmentationOptions['overrides'],
  messageId: unknown,
  swipeId: unknown,
  contentHash: string,
  segmentKey: string,
): { speakerKey: string | null; kind: SegmentKind } | null {
  const record = overrides?.[overrideKey(messageId, swipeId, segmentKey)];
  if (!record) return null;
  return record.contentHash === contentHash ? { speakerKey: record.speakerKey, kind: record.kind } : null;
}

/** Number of times `quote` appears before `start`. Locale- and space-normalized. */
export function quoteOccurrenceIndex(text: string, start: number, quote: string): number {
  const needle = normalizeLocatorText(quote);
  const before = normalizeLocatorText(String(text ?? '').slice(0, Math.max(0, start)));
  if (!needle) return 0;
  let count = 0;
  let offset = 0;
  while (offset <= before.length - needle.length) {
    const found = before.indexOf(needle, offset);
    if (found < 0) break;
    count += 1;
    offset = found + Math.max(1, needle.length);
  }
  return count;
}

/** Locator detail stored with an override so it can be re-found after edits. */
export function locatorDetail(
  text: string,
  start: number,
  end: number,
  quote: string,
): { occurrenceIndex: number; contextBefore: string; contextAfter: string } {
  return {
    occurrenceIndex: quoteOccurrenceIndex(text, start, quote),
    contextBefore: String(text ?? '').slice(Math.max(0, start - 80), start),
    contextAfter: String(text ?? '').slice(end, end + 80),
  };
}

/**
 * Joins blocks into one text with blank-line separators, recording each block's
 * `[start, end)` so offsets can be mapped back. This mirrors how the frontend
 * concatenates DOM units before matching quotes.
 */
export function joinBlocks(blocks: readonly TextBlock[]): {
  text: string;
  spans: Array<{ blockId: number; start: number; end: number }>;
} {
  let text = '';
  const spans: Array<{ blockId: number; start: number; end: number }> = [];
  let lastBlock: number | null = null;
  for (const block of blocks) {
    if (text && block.blockId !== lastBlock) text += '\n\n';
    const start = text.length;
    text += block.text;
    spans.push({ blockId: block.blockId, start, end: text.length });
    lastBlock = block.blockId;
  }
  return { text, spans };
}

/** `contentHash` for a message body: base-36 FNV-1a of the raw string. */
export function contentHashOf(content: unknown): string {
  return hashText(String(content ?? ''));
}

/**
 * Finds quoted dialogue runs: curly quotes first, then straight quotes.
 *
 * Only single-line quotes are matched (upstream `[^”\n]+`), because a quote that
 * spans lines is almost always a formatting accident rather than dialogue.
 */
export function findQuotes(text: string): Array<{ quote: string; start: number; end: number }> {
  const found: Array<{ quote: string; start: number; end: number }> = [];
  for (const match of text.matchAll(/\u201c[^\u201d\n]+\u201d|"[^"\n]+"/g)) {
    const start = match.index ?? 0;
    found.push({ quote: match[0], start, end: start + match[0].length });
  }
  return found;
}

/** Single-quote / curly-single-quote thought runs, right-to-left per node upstream. */
export function findSingleQuotedThoughts(text: string): Array<{ quote: string; start: number; end: number }> {
  const found: Array<{ quote: string; start: number; end: number }> = [];
  for (const match of text.matchAll(/\u2018[^\u2019\n]+\u2019|(?<![\p{L}\p{N}])'[^'\n]{2,}'(?![\p{L}\p{N}])/gu)) {
    const start = match.index ?? 0;
    found.push({ quote: match[0], start, end: start + match[0].length });
  }
  return found;
}

/**
 * Italic thought candidates. Upstream skipped italics containing quotation
 * marks (those are dialogue) and anything structured.
 */
export function isThoughtItalic(text: string): boolean {
  return Boolean(text.trim()) && !/[\u201c\u201d"]/.test(text);
}

/** True when hybrid should defer painting (unconfident, non-manual evidence). */
export function shouldDeferHybrid(
  engine: string,
  attribution: Attribution,
  kind: SegmentKind = 'dialogue',
): boolean {
  if (engine !== 'hybrid') return false;
  if (attribution.source === 'manual') return false;
  if (kind === 'ignored') return true;
  return attribution.confidence < HYBRID_DEFER_THRESHOLD;
}

/** True when the uncertainty marker should be shown. */
export function isLowConfidence(attribution: Attribution, markUncertain = true): boolean {
  return markUncertain && attribution.confidence < LOW_CONFIDENCE_THRESHOLD;
}

export { UNIT_SEP };

/** One message body ready for planning: blocks plus already-known evidence. */
export interface SegmentMessageInput {
  /** Paragraph units in document order. */
  blocks: readonly TextBlock[];
  messageId: string;
  swipeId?: number;
  candidates: readonly AttributionCandidate[];
  overrides?: SegmentationOptions['overrides'];
  attributionMode?: 'strict' | 'balanced' | 'aggressive';
  bubbleKey?: string | null;
  /** When false, existing color runs do not seed later quotes in the block. */
  useExistingAsEvidence?: boolean;
  /** Speakers from earlier messages, newest last. */
  anchors?: readonly string[];
  lastTurnSpeakerKey?: string | null;
  /**
   * Italic runs the host already identified (text + its index among italics).
   * Supply these only when the host knows which nodes were `<em>`/`<i>`; the
   * core never parses HTML itself.
   */
  thoughts?: readonly { text: string; index: number }[];
}

export interface SegmentMessageResult {
  /** Hash of the joined visible text; overrides are validated against this. */
  contentHash: string;
  /** Joined text the offsets refer to. */
  text: string;
  quotes: QuoteSegment[];
  thoughts: QuoteSegment[];
}

/**
 * End-to-end segmentation: blocks -> quotes -> attribution -> keys.
 *
 * This is the single entry point a host needs for the DOM-free path. It walks
 * blocks in order and, within each block, quotes left to right, which is what
 * makes `paragraph-continuity` and `alternation` behave like the DOM overpass.
 *
 * Override precedence: a manual override wins over heuristics for the same
 * segment, and `kind: 'ignored'` clears the speaker.
 */
export function segmentMessage(input: SegmentMessageInput): SegmentMessageResult {
  const mode = input.attributionMode ?? 'balanced';
  const joined = joinBlocks(input.blocks);
  const contentHash = contentHashOf(joined.text);
  const quotes: QuoteSegment[] = [];
  const anchors: string[] = [...(input.anchors ?? [])];
  let lastTurnSpeakerKey = input.lastTurnSpeakerKey ?? null;

  for (const block of input.blocks) {
    const span = joined.spans.find((entry) => entry.blockId === block.blockId);
    if (!span) continue;
    const blockText = block.text;
    const blockQuotes = findQuotes(blockText);
    if (!blockQuotes.length) continue;
    const standalone = dialogueOnlyBlock(blockText);
    let sameBlockSpeakerKey: string | null = null;

    for (const found of blockQuotes) {
      // Offsets are block-local; shift into the joined text for keys/locators.
      const start = span.start + found.start;
      const end = span.start + found.end;
      const occurrenceIndex = quoteOccurrenceIndex(joined.text, start, found.quote);
      const segmentKey = quoteSegmentKey(found.quote, joined.text, start, end, occurrenceIndex);
      const override = overrideFor(
        input.overrides,
        input.messageId,
        input.swipeId ?? 0,
        contentHash,
        segmentKey,
      );
      let attribution: Attribution;
      let kind: SegmentKind = 'dialogue';
      if (override) {
        const candidate = override.speakerKey
          ? input.candidates.find((entry) => entry.key === override.speakerKey) || null
          : null;
        kind = override.kind;
        attribution =
          kind === 'ignored'
            ? { speakerKey: null, speakerName: null, confidence: 1, source: 'manual' }
            : {
                speakerKey: candidate?.key ?? override.speakerKey,
                speakerName: candidate?.name ?? null,
                confidence: 1,
                source: 'manual',
              };
      } else {
        attribution = resolveAttr({
          text: joined.text,
          start,
          end,
          candidates: input.candidates,
          bubbleKey: input.bubbleKey ?? null,
          sameBlockSpeakerKey,
          anchors,
          lastTurnSpeakerKey,
          standalone,
          mode,
        });
      }

      if (kind === 'dialogue' && attribution.speakerKey) {
        sameBlockSpeakerKey = attribution.speakerKey;
        lastTurnSpeakerKey = attribution.speakerKey;
        if (
          ['manual', 'speaker-label', 'reporting-verb', 'structural-speech-tag', 'speech-noun', 'action-beat'].includes(
            attribution.source,
          )
        ) {
          anchors.push(attribution.speakerKey);
          while (anchors.length > 10) anchors.shift();
        }
      }
      quotes.push({
        kind,
        quote: found.quote,
        start,
        end,
        blockId: block.blockId,
        segmentKey,
        occurrenceIndex,
        attribution,
      });
    }
  }

  const thoughts: QuoteSegment[] = [];
  for (const thought of input.thoughts ?? []) {
    const segmentKey = thoughtSegmentKey(thought.text, thought.index);
    const override = overrideFor(
      input.overrides,
      input.messageId,
      input.swipeId ?? 0,
      contentHash,
      segmentKey,
    );
    const attribution = override
      ? {
          speakerKey: override.speakerKey,
          speakerName:
            input.candidates.find((candidate) => candidate.key === override.speakerKey)?.name ?? null,
          confidence: 1,
          source: 'manual' as AttributionSource,
        }
      : conservativeThoughtAttribution({
          blockText: joined.text,
          candidates: input.candidates,
          bubbleKey: input.bubbleKey ?? null,
        });
    const start = joined.text.indexOf(thought.text);
    thoughts.push({
      kind: override?.kind ?? 'thought',
      quote: thought.text,
      start: start < 0 ? 0 : start,
      end: start < 0 ? thought.text.length : start + thought.text.length,
      blockId: 0,
      segmentKey,
      occurrenceIndex: thought.index,
      attribution,
    });
  }

  return { contentHash, text: joined.text, quotes, thoughts };
}
