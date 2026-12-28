/**
 * Registry compilation.
 *
 * The registry is the authoritative, ordered list of confirmed speakers that
 * (a) becomes the model-facing prompt block and (b) becomes the color table the
 * frontend attributes against. It must be a pure function of config: same config
 * in, same `revision` out, because revisions are recorded in overrides and
 * hydration records and used to match a generated message to the registry that
 * actually produced it.
 */

import {
  HYBRID_DISCOVERY_PALETTE,
  MAX_PROVISIONAL_HINTS,
  MAX_REGISTRY_CHARACTERS,
  PROVISIONAL_MAX_AGE_MS,
  PROVISIONAL_MAX_ASSISTANT_MESSAGES,
  UNIT_SEP,
} from './constants';
import { bindingRegistryColor, normalizeHex } from './color';
import { revisionHash } from './hash';
import {
  findBinding,
  personaOwnerForCharacter,
  registryBindingPriority,
  type SceneCharacter,
} from './bindings';
import { normalizeName, plausibleInferredSceneName, uniqueStrings } from './text';
import type { PrismBinding, PrismConfig } from './types';

/** One confirmed registry row. */
export interface RegistryEntry {
  speakerUid: string;
  kind: 'character' | 'persona';
  targetId: string;
  name: string;
  aliases: string[];
  color: string;
  source: string;
  pinned: boolean;
  usageCount: number;
  lastSeenAt: number;
}

export interface RegistryConflict {
  color: string;
  speakers: Array<{ speakerUid: string; name: string }>;
}

export interface CompiledRegistry {
  revision: string;
  entries: RegistryEntry[];
  byColor: Record<string, RegistryEntry>;
  bySpeakerUid: Record<string, RegistryEntry>;
  conflicts: RegistryConflict[];
  pendingCount: number;
  trimmedCount: number;
}

/**
 * A speaker that may be tagged but is not confirmed yet.
 *
 * Provisional rows are the only registry input that carries *clock* data; the
 * published shape omits timestamps so the prompt block stays stable across
 * regeneration. Internal aggregation uses {@link ProvisionalCandidate}.
 */
export interface ProvisionalHint {
  name: string;
  color: string;
  count: number;
  confidence: number;
  independentCount: number;
  strongEvidence: boolean;
  temporary: boolean;
}

interface ProvisionalCandidate extends ProvisionalHint {
  lastAssistantIndex: number;
  lastSeenAt: number;
}

/**
 * The bindings that are allowed to appear in the registry.
 *
 * Excluded: colorless bindings, personas unless `personaInCast` and the active
 * persona, rows owned by the persona, hidden names. Duplicates collapse to the
 * highest-priority binding, then sort by name so the output is stable.
 */
export function visibleRegistryBindings(
  config: Pick<PrismConfig, 'bindings' | 'personaInCast' | 'hiddenCharacters'>,
  persona: { id?: unknown; name?: unknown } | null = null,
): PrismBinding[] {
  const selected = new Map<string, PrismBinding>();
  const activePersonaBinding = persona
    ? findBinding(config, 'persona', persona.id, persona.name, [])
    : null;
  for (const binding of Object.values(config.bindings || {})) {
    if (!bindingRegistryColor(binding)) continue;
    if (binding.kind === 'persona' && (config.personaInCast !== true || binding !== activePersonaBinding)) {
      continue;
    }
    if (binding.kind !== 'persona' && personaOwnerForCharacter(config, binding, persona)) continue;
    if (binding.kind !== 'persona' && config.hiddenCharacters?.[normalizeName(binding.name)]) continue;
    const key = `${binding.kind}:${normalizeName(binding.name)}`;
    const current = selected.get(key);
    if (!current || registryBindingPriority(binding) > registryBindingPriority(current)) {
      selected.set(key, binding);
    }
  }
  return [...selected.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Compiles the registry.
 *
 * Ordering and its consequences:
 * - colors claimed by more than one speaker are `conflicts` and are excluded
 *   entirely; a colliding color is worse than no color
 * - remaining rows rank by persona > pinned > lastSeenAt > usageCount
 * - the top {@link MAX_REGISTRY_CHARACTERS} survive; the rest are counted in
 *   `trimmedCount`
 * - the revision hashes the *surviving* rows, so truncation changes it
 */
export function compileRegistry(
  config: PrismConfig,
  persona: { id?: unknown; name?: unknown } | null = null,
  pendingCount = 0,
): CompiledRegistry {
  const candidates: RegistryEntry[] = visibleRegistryBindings(config, persona)
    .map((binding) => {
      const speakerUid = binding.speakerUid;
      const usage = config.registryUsage?.[speakerUid] || { count: 0, lastSeenAt: 0 };
      // Character rows owned by the persona contribute their names as aliases so
      // the model can still tag an impersonated persona by its old name.
      const ownedAliases = Object.values(config.bindings || {})
        .filter(
          (other) =>
            other.kind !== 'persona' &&
            other !== binding &&
            personaOwnerForCharacter(config, other, persona) === binding,
        )
        .flatMap((other) => [other.name, ...(other.aliases || [])]);
      return {
        speakerUid,
        kind: (binding.kind === 'persona' ? 'persona' : 'character') as 'character' | 'persona',
        targetId: String(binding.targetId || ''),
        name: String(binding.name || ''),
        aliases: uniqueStrings([...(binding.aliases || []), ...ownedAliases])
          .filter((alias) => normalizeName(alias) !== normalizeName(binding.name))
          .sort((left, right) => left.localeCompare(right)),
        color: bindingRegistryColor(binding) as string,
        source: binding.source || 'manual',
        pinned: binding.pinned === true,
        usageCount: Math.max(0, Number(usage.count) || 0),
        lastSeenAt: Math.max(0, Number(usage.lastSeenAt) || 0),
      };
    })
    .filter((entry) => entry.color && entry.name);

  const ownersByColor = new Map<string, RegistryEntry[]>();
  for (const entry of candidates) {
    const owners = ownersByColor.get(entry.color);
    if (owners) owners.push(entry);
    else ownersByColor.set(entry.color, [entry]);
  }
  const conflicts: RegistryConflict[] = [...ownersByColor.entries()]
    .filter(([, owners]) => owners.length > 1)
    .map(([color, owners]) => ({
      color,
      speakers: owners.map((entry) => ({ speakerUid: entry.speakerUid, name: entry.name })),
    }));
  const conflictingColors = new Set(conflicts.map((conflict) => conflict.color));
  const eligible = candidates.filter((entry) => !conflictingColors.has(entry.color));
  eligible.sort((left, right) => {
    const leftRank =
      (left.kind === 'persona' ? 1e15 : 0) +
      (left.pinned ? 1e14 : 0) +
      left.lastSeenAt +
      left.usageCount * 1e6;
    const rightRank =
      (right.kind === 'persona' ? 1e15 : 0) +
      (right.pinned ? 1e14 : 0) +
      right.lastSeenAt +
      right.usageCount * 1e6;
    return rightRank - leftRank || left.name.localeCompare(right.name);
  });
  const entries = eligible.slice(0, MAX_REGISTRY_CHARACTERS);
  const revision = revisionHash(
    entries.map((entry) => [entry.speakerUid, entry.kind, entry.name, entry.color, ...entry.aliases].join('|')),
  );
  const byColor: Record<string, RegistryEntry> = {};
  for (const entry of entries) byColor[entry.color] = entry;
  const bySpeakerUid: Record<string, RegistryEntry> = {};
  for (const entry of entries) bySpeakerUid[entry.speakerUid] = entry;
  return {
    revision,
    entries,
    byColor,
    bySpeakerUid,
    conflicts,
    pendingCount,
    trimmedCount: Math.max(0, eligible.length - entries.length),
  };
}

/** Aggregated pending `new-speaker` observations, one row per group. */
export interface ReviewGroup {
  groupKey: string;
  kind: 'new-speaker';
  inferredName: string | null;
  observedColor: string;
  confidence: number;
  count: number;
  independentCount: number;
  echoCount: number;
  strongEvidence: boolean;
  evidenceOrigins: string[];
  evidenceSources: string[];
  lastAssistantIndex: number;
  lastIndependentSeenAt: number;
  messageCount: number;
  examples: string[];
  firstSeenAt: number;
  lastSeenAt: number;
}

interface RawReviewGroup {
  groupKey: string;
  kind: 'new-speaker';
  inferredName: string | null;
  observedColor: string;
  confidence: number;
  count: number;
  independentCount: number;
  echoCount: number;
  strongEvidence: boolean;
  evidenceOrigins: Set<string>;
  evidenceSources: Set<string>;
  lastAssistantIndex: number;
  lastIndependentSeenAt: number;
  messageIds: Set<string>;
  examples: string[];
  firstSeenAt: number;
  lastSeenAt: number;
}

/**
 * Aggregates pending new-speaker observations.
 *
 * Suppression rules (upstream-verified): a name already declared in the cast, a
 * temporary speaker with that name+color, a color already registered, an
 * implausible name, or a group with neither strong evidence nor two independent
 * sightings is dropped. Echoes of our own provisional hints do not count as
 * independence.
 */
export function pendingReviewGroups(config: PrismConfig): ReviewGroup[] {
  const groups = new Map<string, RawReviewGroup>();
  for (const observation of Object.values(config.observations || {})) {
    if (observation.status !== 'pending' || observation.kind !== 'new-speaker') continue;
    let group = groups.get(observation.groupKey);
    if (!group) {
      group = {
        groupKey: observation.groupKey,
        kind: 'new-speaker',
        inferredName: observation.inferredName,
        observedColor: observation.observedColor,
        confidence: 0,
        count: 0,
        independentCount: 0,
        echoCount: 0,
        strongEvidence: false,
        evidenceOrigins: new Set(),
        evidenceSources: new Set(),
        lastAssistantIndex: 0,
        lastIndependentSeenAt: 0,
        messageIds: new Set(),
        examples: [],
        firstSeenAt: observation.createdAt,
        lastSeenAt: observation.lastSeenAt,
      };
      groups.set(observation.groupKey, group);
    }
    group.count += 1;
    if (observation.evidenceOrigin === 'provisional-echo') {
      group.echoCount += 1;
    } else {
      group.independentCount += 1;
      group.lastAssistantIndex = Math.max(group.lastAssistantIndex, observation.assistantIndex || 0);
      group.lastIndependentSeenAt = Math.max(group.lastIndependentSeenAt, observation.lastSeenAt || 0);
      group.strongEvidence ||= observation.strongEvidence === true;
      group.confidence = Math.max(group.confidence, observation.confidence);
    }
    group.evidenceOrigins.add(observation.evidenceOrigin || 'model-first-seen');
    group.evidenceSources.add(observation.evidenceSource || 'unknown');
    group.messageIds.add(observation.messageId);
    group.firstSeenAt = Math.min(group.firstSeenAt, observation.createdAt);
    group.lastSeenAt = Math.max(group.lastSeenAt, observation.lastSeenAt);
    if (observation.quote && !group.examples.includes(observation.quote) && group.examples.length < 4) {
      group.examples.push(observation.quote);
    }
  }
  const registeredColors = new Set(
    visibleRegistryBindings(config)
      .map((binding) => bindingRegistryColor(binding))
      .filter((color): color is string => Boolean(color)),
  );
  return [...groups.values()]
    .map((group): ReviewGroup => ({
      groupKey: group.groupKey,
      kind: group.kind,
      inferredName: group.inferredName,
      observedColor: group.observedColor,
      confidence: group.confidence,
      count: group.count,
      independentCount: group.independentCount,
      echoCount: group.echoCount,
      strongEvidence: group.strongEvidence,
      evidenceOrigins: [...group.evidenceOrigins],
      evidenceSources: [...group.evidenceSources],
      lastAssistantIndex: group.lastAssistantIndex,
      lastIndependentSeenAt: group.lastIndependentSeenAt,
      messageCount: group.messageIds.size,
      examples: group.examples,
      firstSeenAt: group.firstSeenAt,
      lastSeenAt: group.lastSeenAt,
    }))
    .filter((group) => {
      if (!group.inferredName || !group.observedColor) return false;
      if (knownSceneIdentityByName(config, group.inferredName)) return false;
      if (temporarySpeakerFor(config, group.inferredName, group.observedColor)) return false;
      if (registeredColors.has(group.observedColor)) return false;
      if (!plausibleInferredSceneName(group.inferredName, { known: false, strong: group.strongEvidence })) {
        return false;
      }
      return group.strongEvidence || group.independentCount >= 2;
    })
    .sort((left, right) => right.confidence - left.confidence || right.lastSeenAt - left.lastSeenAt);
}

/** Names of every character identity the user has declared (bindings + manual roster). */
export interface SceneIdentityEntry {
  name: string;
  aliases: string[];
  speakerUid: string | null;
  targetId: string;
  binding: PrismBinding | null;
}

export function sceneIdentityEntries(
  config: Pick<PrismConfig, 'bindings' | 'manualCharacters'>,
): SceneIdentityEntry[] {
  const entries: SceneIdentityEntry[] = [];
  const seen = new Set<string>();
  for (const binding of Object.values(config?.bindings || {})) {
    if (binding.kind !== 'character') continue;
    const key = String(binding.speakerUid || `target:${binding.targetId}`);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      name: binding.name,
      aliases: uniqueStrings(binding.aliases),
      speakerUid: binding.speakerUid || null,
      targetId: String(binding.targetId || ''),
      binding,
    });
  }
  for (const manual of Object.values(config?.manualCharacters || {})) {
    const names = [manual.name, ...(manual.aliases || [])].map(normalizeName).filter(Boolean);
    if (
      entries.some((entry) =>
        [entry.name, ...(entry.aliases || [])].map(normalizeName).some((name) => names.includes(name)),
      )
    ) {
      continue;
    }
    entries.push({
      name: manual.name,
      aliases: uniqueStrings(manual.aliases),
      speakerUid: null,
      targetId: String(manual.id || ''),
      binding: null,
    });
  }
  return entries;
}

/** Resolves a name to a declared scene identity, or `null` when ambiguous. */
export function knownSceneIdentityByName(
  config: PrismConfig,
  value: unknown,
): SceneIdentityEntry | null {
  const needle = normalizeName(value);
  if (!needle) return null;
  const matches = sceneIdentityEntries(config).filter((entry) =>
    [entry.name, ...(entry.aliases || [])].map(normalizeName).includes(needle),
  );
  return matches.length === 1 ? (matches[0] as SceneIdentityEntry) : null;
}

/** Loose name matcher over a scene roster (exact, then unique first/last name). */
export function sceneCharacterMatches(
  characters: readonly SceneCharacter[],
  name: unknown,
): SceneCharacter[] {
  const needle = normalizeName(name);
  if (!needle) return [];
  const exact = characters.filter((character) =>
    [character.name, ...(character.aliases || [])].map(normalizeName).includes(needle),
  );
  if (exact.length) return exact;
  if (needle.length < 3 || /\s/u.test(needle)) return [];
  return characters.filter((character) => {
    const parts = String(character.name || '').trim().split(/\s+/u);
    return parts.length > 1 && [parts[0], parts[parts.length - 1]].map(normalizeName).includes(needle);
  });
}

/** Exactly-one match, or `null`. */
export function matchSceneCharacter(
  characters: readonly SceneCharacter[],
  name: unknown,
): SceneCharacter | null {
  const matches = sceneCharacterMatches(characters, name);
  return matches.length === 1 ? (matches[0] as SceneCharacter) : null;
}

/** Composite key for a chat-local temporary speaker. */
export function temporarySpeakerKey(name: unknown, color: unknown): string {
  const normalizedName = normalizeName(name);
  const normalizedColor = normalizeHex(color);
  return normalizedName && normalizedColor ? `${normalizedName}:${normalizedColor}` : '';
}

/** Finds a temporary (chat-local, unpromoted) speaker by name + color. */
export function temporarySpeakerFor(
  config: Pick<PrismConfig, 'temporarySpeakers'>,
  name: unknown,
  color: unknown,
) {
  const key = temporarySpeakerKey(name, color);
  if (!key) return null;
  return (
    Object.values(config.temporarySpeakers || {}).find(
      (speaker) => temporarySpeakerKey(speaker.name, speaker.color) === key,
    ) || null
  );
}

/** Freshness-filtered candidate list, including the clock fields used to score. */
function provisionalCandidates(config: PrismConfig, registry: CompiledRegistry, now: number): ProvisionalCandidate[] {
  const confirmedColors = new Set((registry.entries || []).map((entry) => entry.color));
  const currentAssistantIndex = config.lastHydration?.assistantIndex || 0;
  const pending: ProvisionalCandidate[] = pendingReviewGroups(config)
    .filter((group) => group.inferredName && group.observedColor)
    .filter((group) => group.confidence >= 0.75)
    .filter((group) => group.strongEvidence || group.independentCount >= 2)
    .map((group) => ({
      name: group.inferredName as string,
      color: group.observedColor,
      count: group.count,
      confidence: group.confidence,
      independentCount: group.independentCount,
      strongEvidence: group.strongEvidence,
      temporary: false,
      lastAssistantIndex: group.lastAssistantIndex,
      lastSeenAt: group.lastIndependentSeenAt || group.lastSeenAt,
    }));
  const temporary: ProvisionalCandidate[] = Object.values(config.temporarySpeakers || {}).map((speaker) => ({
    name: speaker.name,
    color: speaker.color,
    count: speaker.count || 1,
    confidence: 1,
    independentCount: speaker.count || 1,
    strongEvidence: true,
    temporary: true,
    lastAssistantIndex: speaker.lastAssistantIndex || 0,
    lastSeenAt: speaker.lastSeenAt || 0,
  }));
  return [...temporary, ...pending]
    .filter((entry) => !confirmedColors.has(entry.color))
    .filter(
      (entry) =>
        !entry.lastAssistantIndex ||
        !currentAssistantIndex ||
        currentAssistantIndex - entry.lastAssistantIndex <= PROVISIONAL_MAX_ASSISTANT_MESSAGES,
    )
    .filter((entry) => now - entry.lastSeenAt <= PROVISIONAL_MAX_AGE_MS);
}

/**
 * Provisional hints sent to the model during hybrid discovery.
 *
 * One row per name wins (temporary beats pending, then independent count, then
 * confidence, then recency). Colors that two names want are dropped rather than
 * published ambiguously. Timestamps are stripped from the published shape.
 */
export function provisionalRegistryHints(
  config: PrismConfig,
  registry: CompiledRegistry,
  now = Date.now(),
): ProvisionalHint[] {
  const bestByName = new Map<string, ProvisionalCandidate>();
  for (const entry of provisionalCandidates(config, registry, now)) {
    const key = normalizeName(entry.name);
    if (!key) continue;
    const current = bestByName.get(key);
    if (!current || provisionalScore(entry) > provisionalScore(current)) bestByName.set(key, entry);
  }

  const ownersByColor = new Map<string, ProvisionalCandidate[]>();
  for (const entry of bestByName.values()) {
    const owners = ownersByColor.get(entry.color);
    if (owners) owners.push(entry);
    else ownersByColor.set(entry.color, [entry]);
  }

  return [...bestByName.values()]
    .filter((entry) => ownersByColor.get(entry.color)?.length === 1)
    .map(
      ({ lastAssistantIndex: _lastAssistantIndex, lastSeenAt: _lastSeenAt, ...entry }): ProvisionalHint => entry,
    )
    .sort(
      (left, right) =>
        Number(right.temporary) - Number(left.temporary) ||
        right.independentCount - left.independentCount ||
        left.name.localeCompare(right.name),
    )
    .slice(0, MAX_PROVISIONAL_HINTS);
}

/** Upstream's provisional score, including recency as the final tiebreak. */
function provisionalScore(entry: ProvisionalCandidate): number {
  return (
    (entry.temporary ? 1e9 : 0) +
    entry.independentCount * 100 +
    entry.confidence * 10 +
    entry.lastSeenAt / 1e13
  );
}

/**
 * Colors available for new speakers: the reserved palette minus everything any
 * config path already mentions (registered, conflicting, provisional,
 * temporary, pending, or historical).
 */
export function hybridDiscoveryPalette(
  config: PrismConfig,
  registry: CompiledRegistry,
  provisional: readonly { color: string }[],
): string[] {
  const unavailable = new Set<string>([
    ...(registry.entries || []).map((entry) => entry.color),
    ...(registry.conflicts || []).map((conflict) => conflict.color),
    ...(provisional || []).map((entry) => entry.color),
    ...Object.values(config.temporarySpeakers || {}).map((entry) => entry.color),
    ...pendingReviewGroups(config).map((group) => group.observedColor),
    ...Object.values(config.bindings || {}).flatMap((binding) => binding.previousColors || []),
  ]);
  return HYBRID_DISCOVERY_PALETTE.filter((color) => !unavailable.has(color)).slice(0, 12);
}

export { UNIT_SEP };
