/**
 * Text normalization, scene-name hygiene, and speaker identity.
 *
 * Ported from Prism `src/backend.ts`. These helpers decide who a speaker *is*;
 * changing them silently rewrites saved identities, so the regexes and the
 * reject tables are preserved literally.
 */

import {
  DISCOVERY_FRAGMENT_WORDS,
  DISCOVERY_NAME_STOPWORDS,
  MAX_ALIASES_PER_CHARACTER,
  MAX_ALIAS_LENGTH,
  MAX_NAME_LENGTH,
  NAME_PARTICLES,
  REPORTING_VERB_SOURCE,
  RESERVED_SCENE_NAMES,
} from './constants';
import { hashString } from './hash';

/** Case-insensitive comparison key for names. Locale-lowercased. */
export function normalizeName(value: unknown): string {
  return String(value ?? '').trim().toLocaleLowerCase();
}

/** Trimmed, non-empty strings deduplicated by {@link normalizeName}. */
export function uniqueStrings(values: Iterable<unknown> | null | undefined): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values ?? []) {
    const clean = String(value ?? '').trim();
    const key = normalizeName(clean);
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    output.push(clean);
  }
  return output;
}

/**
 * Sanitizer for text destined for a prompt or a stored name.
 * Strips control characters and angle/bracket punctuation that could break
 * markup, collapses whitespace, and truncates.
 */
export function promptField(value: unknown, maxLength: number = MAX_NAME_LENGTH): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[<>[\]{}]/g, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Validates a user-facing scene name. Returns `''` when the name is unusable,
 * which callers treat as "reject this candidate".
 */
export function cleanSceneName(value: unknown): string {
  const name = String(value ?? '')
    .replace(/^[\s*_[\]]+/, '')
    .replace(/[\s*_[\]]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name || name.length > 80 || /[<>\n\r{}"`=_]/.test(name)) return '';
  if (RESERVED_SCENE_NAMES.some((reserved) => new RegExp(`^${reserved}$`, 'i').test(name))) return '';
  return name;
}

/** Strips possessive suffix and rejects anything that reads as prose. */
export function cleanDiscoveredSceneName(value: unknown): string {
  const name = cleanSceneName(String(value ?? '').replace(/['\u2019]s$/i, ''));
  if (!name || DISCOVERY_NAME_STOPWORDS.has(name.toLocaleLowerCase())) return '';

  // Prose fragments produced by a loose grammar usually contain lowercase
  // lexical words ("The newspapers", "Let us"). Real multi-word names in
  // automatic speech tags should otherwise look like proper names. Declared
  // cast lists bypass this check because their contents are explicit.
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length > 6) return '';
  if (
    words.some((word, index) => {
      const bare = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (!bare || /^\d/u.test(bare) || /^\p{Lu}/u.test(bare)) return false;
      return index === 0 || !NAME_PARTICLES.has(bare.toLocaleLowerCase());
    })
  ) {
    return '';
  }
  return name;
}

/**
 * Final gate before an inferred name may become a review candidate.
 * `known: true` bypasses the lexical checks (the name came from the user's cast).
 */
export function plausibleInferredSceneName(
  value: unknown,
  options: { known?: boolean; strong?: boolean } = {},
): string {
  const name = cleanDiscoveredSceneName(value);
  if (!name) return '';
  if (options.known === true) return name;
  const words = name
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLocaleLowerCase())
    .filter(Boolean);
  if (!words.length || DISCOVERY_FRAGMENT_WORDS.has(words[0] ?? '')) return '';
  const lexical = words.filter(
    (word) => !DISCOVERY_FRAGMENT_WORDS.has(word) && !DISCOVERY_NAME_STOPWORDS.has(word),
  );
  if (!lexical.length) return '';
  if (options.strong !== true && words.length > 3) return '';
  return name;
}

/**
 * Removes machine-readable blocks (fenced code, JSON payloads, key/value lines)
 * before name mining. Without this, JSON keys are read as speakers.
 */
export function stripStructuredText(value: unknown): string {
  let text = String(value ?? '').replace(/```[\s\S]*?```/g, ' ');
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return '';
    } catch {
      // Not valid JSON: fall through to line-level filtering.
    }
  }
  text = text
    .split(/\r?\n/)
    .map((line) => {
      const clean = line.trim();
      if (!clean) return line;
      if (/^[{}\[\],]+$/.test(clean)) return '';
      if (/^\s*["'][^"']+["']\s*:\s*(?:["'{[ \d-]|true\b|false\b|null\b)/i.test(clean)) return '';
      return line;
    })
    .join('\n');
  return text;
}

/**
 * True when a block looks like structured data rather than prose. Used by the
 * frontend to skip painting inside JSON/code blocks.
 */
export function looksStructured(value: unknown): boolean {
  const text = String(value ?? '').trim();
  if (!text) return false;
  if (/^```(?:json|js|javascript|regex)?/i.test(text)) return true;
  if (text[0] === '{' || text[0] === '[') {
    try {
      JSON.parse(text);
      return true;
    } catch {
      // Not JSON; continue with the heuristic.
    }
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const hits = lines.filter(
    (line) =>
      /^\s*["'][^"']+["']\s*:\s*(?:["'{[ \d-]|true\b|false\b|null\b)/i.test(line) ||
      /^\s*[{}[\],]+\s*$/.test(line),
  );
  return hits.length >= Math.max(1, Math.ceil(lines.length * 0.55));
}

/**
 * Mines speaker names from prose using four grammars: explicit `Name:` labels,
 * "Name said ..." before a quote, "... said Name" after a quote, and declared
 * `Cast: A, B` lines.
 */
export function extractSceneNamesFromText(value: unknown): string[] {
  const text = stripStructuredText(value);
  if (!text.trim()) return [];
  const names: string[] = [];
  const add = (candidate: unknown, declared = false): void => {
    const name = declared
      ? cleanSceneName(String(candidate ?? '').replace(/['\u2019]s$/i, ''))
      : cleanDiscoveredSceneName(candidate);
    if (name) names.push(name);
  };

  const labelPattern =
    /(?:^|\n)\s*(?:[-*]\s+)?(?:\*\*|\[)?([^:\]\n*]{1,80}?)(?:\*\*|\])?\s*:\s*(?:\*\*)?\s*(?=["\u201c])/gmu;
  for (const match of text.matchAll(labelPattern)) add(match[1], true);

  const knownBefore = new RegExp(
    `(?:^|[\\n.!?]\\s+)([\\p{Lu}][\\p{L}\\p{N}'\u2019. -]{0,60}?)\\s+${REPORTING_VERB_SOURCE}\\b(?:[^"\u201c\u201d\\n]{0,160})?[,:.]\\s*(?=["\u201c])`,
    'gmu',
  );
  for (const match of text.matchAll(knownBefore)) add(match[1]);

  const knownAfter = new RegExp(
    `["\u201d][^"\u201c\u201d\\n]{1,500}["\u201d]\\s*[,;.!?\u2014\u2013-]*\\s*([\\p{Lu}][\\p{L}\\p{N}'\u2019. -]{0,60}?)\\s+${REPORTING_VERB_SOURCE}\\b`,
    'gmu',
  );
  for (const match of text.matchAll(knownAfter)) add(match[1]);

  const castPattern = /(?:^|\n)\s*(?:cast|characters|speakers|npcs)\s*:\s*([^\n]{1,240})/gimu;
  for (const match of text.matchAll(castPattern)) {
    for (const item of (match[1] ?? '').split(/[,;|/]/)) {
      add(item.replace(/\s*\([^)]*\)\s*$/, ''), true);
    }
  }
  return uniqueStrings(names);
}

/** Reads declared cast names from a character card's extension fields. */
export function extractSceneNamesFromCard(card: Record<string, unknown> | null | undefined): string[] {
  const names: string[] = [];
  const extensions =
    card?.extensions && typeof card.extensions === 'object'
      ? (card.extensions as Record<string, unknown>)
      : {};
  for (const key of ['character_names', 'characterNames', 'cast_names', 'castNames', 'characters', 'cast']) {
    const value = extensions[key];
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      names.push(cleanSceneName(typeof item === 'string' ? item : (item as { name?: unknown })?.name));
    }
  }
  for (const field of [
    'description',
    'personality',
    'scenario',
    'first_mes',
    'mes_example',
    'system_prompt',
    'post_history_instructions',
  ]) {
    names.push(...extractSceneNamesFromText(card?.[field]));
  }
  return uniqueStrings(names.filter(Boolean));
}

/**
 * Default stable speaker UID for an identity.
 *
 * DETERMINISTIC AND FROZEN — saved configs already contain these strings.
 * `hashString(\`${kind}:${normalized || fallback}\`)` in base 36.
 */
export function speakerUidFor(kind: 'character' | 'persona', name: unknown, fallback?: unknown): string {
  const identity = `${kind}:${normalizeName(name) || String(fallback ?? '')}`;
  return `prism-speaker-${hashString(identity).toString(36)}`;
}

/**
 * Truncates an alias list the way the prompt/import paths do: trimmed,
 * deduplicated, max-length enforced, and never equal to the speaker name.
 */
export function normalizeAliases(
  aliases: Iterable<unknown> | null | undefined,
  name: unknown,
  limit: number = MAX_ALIASES_PER_CHARACTER,
): string[] {
  const normalizedName = normalizeName(name);
  return uniqueStrings(
    [...(aliases ?? [])].map((alias) => cleanSceneName(promptField(alias, MAX_ALIAS_LENGTH))),
  )
    .filter(Boolean)
    .filter((alias) => normalizeName(alias) !== normalizedName)
    .slice(0, limit);
}
