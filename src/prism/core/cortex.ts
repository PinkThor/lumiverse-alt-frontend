/**
 * Cortex color-macro parsing and tag-observation classification.
 *
 * Cortex exposes a `{{characterColors}}` macro that other extensions may resolve
 * into free-form text. Prism does not trust its shape: it accepts several
 * dialects and then classifies each recognised color tag against the registry to
 * decide whether it is a confirmed use, a conflict, drift, or a new speaker.
 */

import { normalizeHex } from './color';
import { cleanDiscoveredSceneName, normalizeName } from './text';
import type { TagSource } from './constants';
import type { CompiledRegistry } from './registry';

/** One `Name: #RRGGBB` row recovered from a Cortex macro. */
export interface CortexColorEntry {
  name: string;
  color: string;
}

/**
 * Parses the Cortex character-color macro.
 *
 * Accepted dialects, in this order (first name wins per normalized name):
 * 1. `Name: #RRGGBB` / `Name = #RRGGBB`, optional `-`/`*` bullet, optional quotes
 * 2. `"Name": "#RRGGBB"` JSON-ish pairs anywhere in the text
 *
 * Wrapper `<character_colors>` tags and Markdown fences are stripped first,
 * because Cortex emits both. Empty input yields `[]`, never a throw.
 */
export function parseCortexColorMacro(text: unknown): CortexColorEntry[] {
  const source = String(text ?? '')
    .replace(/<\/?character_colors>/gi, '')
    .replace(/```[a-z]*\n?/gi, '')
    .trim();
  if (!source) return [];

  const found: CortexColorEntry[] = [];
  const patterns: RegExp[] = [
    /^\s*(?:[-*]\s*)?([^:=\n]{1,120}?)\s*[:=]\s*["']?(#[0-9a-f]{6})["']?\s*[,;]?\s*$/gim,
    /["']([^"'\n]{1,120})["']\s*:\s*["'](#[0-9a-f]{6})["']/gi,
  ];

  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const name = String(match[1] ?? '').trim();
      const color = normalizeHex(match[2]);
      if (!name || !color) continue;
      if (!found.some((entry) => normalizeName(entry.name) === normalizeName(name))) {
        found.push({ name, color });
      }
    }
  }
  return found;
}

/** Classification outcomes for a tagged quote. */
export type TagClassification =
  | 'confirmed-use'
  | 'color-collision'
  | 'speaker-conflict'
  | 'alias-suggestion'
  | 'color-drift'
  | 'known-speaker-color'
  | 'new-speaker'
  | 'unknown-color';

export interface TagClassificationResult {
  kind: TagClassification;
  confidence: number;
  matchedSpeakerUid: string | null;
  matchedTargetId: string | null;
  /** True when the tag confirms an existing owner; no review is created. */
  confirmed: boolean;
  suppressedReason?: string;
}

export interface TagIdentity {
  speakerUid?: string | null;
  name?: string | null;
  targetId?: string | null;
}

export interface ClassificationContext {
  identity?: TagIdentity | null;
  evidenceSource?: string;
  strong?: boolean;
}

export interface ClassificationTag {
  color: string;
  quote: string;
  source: TagSource;
  start: number;
  end: number;
}

/**
 * Classifies one observed color tag against the compiled registry.
 *
 * The branch order is the contract, and it encodes real precedence:
 * 1. a color registered to someone else, when we can tell who spoke, is a
 *    conflict (0.96) — but weak structural evidence downgrades it to a
 *    confirmed use with `suppressedReason`, because a bad grammar match must
 *    not manufacture a conflict
 * 2. a color with no speaker inference is simply a confirmed use (0.9)
 * 3. a matching speaker is a confirmed use (0.99)
 * ... down to `unknown-color` (0.55) when nothing is known.
 */
export function classifyTagObservation(
  tag: Pick<ClassificationTag, 'color'>,
  inferredName: string | null,
  registry: Pick<CompiledRegistry, 'byColor' | 'bySpeakerUid' | 'conflicts' | 'entries'>,
  context: ClassificationContext = {},
): TagClassificationResult {
  const colorOwner = registry.byColor?.[tag.color] || null;
  const identity = context.identity || null;
  const registrySpeaker = inferredName ? registrySpeakerByName(registry, inferredName) : null;
  const inferredSpeaker = identity?.speakerUid
    ? registry.bySpeakerUid?.[identity.speakerUid] || {
        speakerUid: identity.speakerUid,
        name: identity.name ?? '',
      }
    : registrySpeaker;
  const weakStructural = context.evidenceSource === 'structural-speech-tag' && context.strong !== true;
  const collision = (registry.conflicts || []).find((item) => item.color === tag.color);
  if (collision) {
    return {
      kind: 'color-collision',
      confidence: 0.98,
      matchedSpeakerUid: inferredSpeaker?.speakerUid ?? null,
      matchedTargetId: identity?.targetId ?? null,
      confirmed: false,
    };
  }
  if (colorOwner && !inferredName) {
    return {
      kind: 'confirmed-use',
      confidence: 0.9,
      matchedSpeakerUid: colorOwner.speakerUid,
      matchedTargetId: null,
      confirmed: true,
    };
  }
  if (colorOwner && inferredSpeaker?.speakerUid === colorOwner.speakerUid) {
    return {
      kind: 'confirmed-use',
      confidence: 0.99,
      matchedSpeakerUid: colorOwner.speakerUid,
      matchedTargetId: identity?.targetId ?? null,
      confirmed: true,
    };
  }
  if (colorOwner && (inferredSpeaker || identity)) {
    if (weakStructural) {
      return {
        kind: 'confirmed-use',
        confidence: 0.76,
        matchedSpeakerUid: colorOwner.speakerUid,
        matchedTargetId: null,
        confirmed: true,
        suppressedReason: 'weak-structural-conflict',
      };
    }
    return {
      kind: 'speaker-conflict',
      confidence: 0.96,
      matchedSpeakerUid: inferredSpeaker?.speakerUid ?? null,
      matchedTargetId: identity?.targetId ?? null,
      confirmed: false,
    };
  }
  if (colorOwner && inferredName) {
    if (weakStructural) {
      return {
        kind: 'confirmed-use',
        confidence: 0.76,
        matchedSpeakerUid: colorOwner.speakerUid,
        matchedTargetId: null,
        confirmed: true,
        suppressedReason: 'weak-structural-alias',
      };
    }
    return {
      kind: 'alias-suggestion',
      confidence: 0.82,
      matchedSpeakerUid: colorOwner.speakerUid,
      matchedTargetId: null,
      confirmed: false,
    };
  }
  if (!colorOwner && inferredSpeaker) {
    return {
      kind: 'color-drift',
      confidence: 0.95,
      matchedSpeakerUid: inferredSpeaker.speakerUid,
      matchedTargetId: identity?.targetId ?? null,
      confirmed: false,
    };
  }
  if (!colorOwner && identity) {
    return {
      kind: 'known-speaker-color',
      confidence: context.strong === true ? 0.94 : 0.74,
      matchedSpeakerUid: null,
      matchedTargetId: identity.targetId ?? null,
      confirmed: false,
    };
  }
  if (!colorOwner && inferredName) {
    return {
      kind: 'new-speaker',
      confidence: context.strong === true ? 0.9 : 0.72,
      matchedSpeakerUid: null,
      matchedTargetId: null,
      confirmed: false,
    };
  }
  return {
    kind: 'unknown-color',
    confidence: 0.55,
    matchedSpeakerUid: null,
    matchedTargetId: null,
    confirmed: false,
  };
}

/** Name match over registry entries, ignoring inherent ambiguity. */
function registrySpeakerByName(
  registry: Pick<CompiledRegistry, 'entries'>,
  value: string,
): { speakerUid: string; name: string } | null {
  const needle = normalizeName(value);
  if (!needle) return null;
  const matches = (registry.entries || []).filter((entry) =>
    [entry.name, ...(entry.aliases || [])].map(normalizeName).includes(needle),
  );
  if (matches.length === 1) {
    const only = matches[0] as { speakerUid: string; name: string };
    return { speakerUid: only.speakerUid, name: only.name };
  }
  if (matches.length > 1) return null;
  // Fall back to a unique short name ("Kaminari" for "Denki Kaminari").
  if (needle.length < 3 || /\s/u.test(needle)) return null;
  const short = (registry.entries || []).filter((entry) => {
    const parts = String(entry.name || '').trim().split(/\s+/u);
    return parts.length > 1 && [parts[0], parts[parts.length - 1]].map(normalizeName).includes(needle);
  });
  if (short.length !== 1) return null;
  const only = short[0] as { speakerUid: string; name: string };
  return { speakerUid: only.speakerUid, name: only.name };
}

/**
 * Speaker inference for one tag from its surrounding text.
 *
 * A "reporting verb" hit (0.96) is trusted; a bare capitalised noun before a
 * lowercase verb is only structural evidence (0.79) and is marked weak so
 * `classifyTagObservation` can refuse to build a conflict on it.
 */
export function inferTagSpeakerEvidence(
  content: unknown,
  tag: Pick<ClassificationTag, 'start' | 'end' | 'quote'>,
): { name: string | null; source: string; confidence: number; strong: boolean } {
  const before = decodeSurrounding(String(content ?? '').slice(Math.max(0, tag.start - 280), tag.start));
  const after = decodeSurrounding(String(content ?? '').slice(tag.end, tag.end + 280));
  const probe = `${before.slice(-220)} "${tag.quote.replace(/^[\u201c\u201d"]|[\u201c\u201d"]$/g, '')}" ${after.slice(0, 220)}`;
  const names = extractNamesLoose(probe);
  if (names.length === 1) {
    return { name: names[0] as string, source: 'reporting-verb', confidence: 0.96, strong: true };
  }
  const afterStructural = after.match(
    /^\s*[,;.!?\u2014\u2013-]*\s*([\p{Lu}][\p{L}\p{N}'\u2019. -]{0,60}?)\s+[\p{Ll}][\p{L}'\u2019-]{2,28}\b/u,
  );
  const beforeStructural = before.match(
    /([\p{Lu}][\p{L}\p{N}'\u2019. -]{0,60}?)\s+[\p{Ll}][\p{L}'\u2019-]{2,28}\b(?:[^.!?]{0,140})?$/u,
  );
  const name = cleanDiscoveredSceneName(afterStructural?.[1] ?? beforeStructural?.[1] ?? '') || null;
  return name
    ? { name, source: 'structural-speech-tag', confidence: 0.79, strong: false }
    : { name: null, source: 'unknown', confidence: 0, strong: false };
}

function decodeSurrounding(value: string): string {
  return value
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
 * Loose name extraction used only for tag inference: reporting verb on either
 * side of the quote. Deliberately narrower than `extractSceneNamesFromText`.
 */
function extractNamesLoose(value: string): string[] {
  const names: string[] = [];
  const verbs = REPORTING_VERBS;
  const before = new RegExp(
    `(?:^|[\\n.!?]\\s+)([\\p{Lu}][\\p{L}\\p{N}'\u2019. -]{0,60}?)\\s+${verbs}\\b(?:[^"\u201c\u201d\\n]{0,160})?[,:.]\\s*(?=["\u201c])`,
    'gmu',
  );
  for (const match of value.matchAll(before)) {
    if (match[1]) names.push(match[1]);
  }
  const after = new RegExp(
    `["\u201d][^"\u201c\u201d\\n]{1,500}["\u201d]\\s*[,;.!?\u2014\u2013-]*\\s*([\\p{Lu}][\\p{L}\\p{N}'\u2019. -]{0,60}?)\\s+${verbs}\\b`,
    'gmu',
  );
  for (const match of value.matchAll(after)) {
    if (match[1]) names.push(match[1]);
  }
  return [...new Set(names.map((name) => cleanDiscoveredSceneName(name)).filter(Boolean))];
}

const REPORTING_VERBS =
  '(?:say|said|says|ask|asked|asks|reply|replied|replies|answer|answered|answers|announce|announced|announces|observe|observed|observes|remark|remarked|remarks|state|stated|states|declare|declared|declares|note|noted|notes|explain|explained|explains|add|added|adds|continue|continued|continues|whisper|whispered|whispers|murmur|murmured|murmurs|mutter|muttered|mutters|breathe|breathed|breathes|hiss|hissed|hisses|growl|growled|growls|drawl|drawled|drawls|intone|intoned|intones|shout|shouted|shouts|yell|yelled|yells|cry|cried|cries|call|called|calls|snap|snapped|snaps|bark|barked|barks|exclaim|exclaimed|exclaims|retort|retorted|retorts|protest|protested|protests|insist|insisted|insists|warn|warned|warns|demand|demanded|demands|urge|urged|urges|correct|corrected|corrects|admit|admitted|admits|concede|conceded|concedes|agree|agreed|agrees|object|objected|objects|promise|promised|promises|laugh|laughed|laughs|sigh|sighed|sighs|scoff|scoffed|scoffs|groan|groaned|groans|repeat|repeated|repeats|echo|echoed|echoes|offer|offered|offers|assure|assured|assures)';

