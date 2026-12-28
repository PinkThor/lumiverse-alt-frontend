/**
 * Schema-versioned configuration and preference models with migration hooks.
 *
 * `safeConfig` and `safeGlobalState` are total functions: they accept anything
 * (including `null`, a string, or a half-migrated object) and return a fully
 * valid, version-stamped structure. That property is what lets the extension run
 * against old storage without an explicit migration step.
 *
 * Migration mechanisms preserved from upstream, in the order they apply:
 *
 * | # | Mechanism | Trigger |
 * |---|---|---|
 * | 1 | `assumeLegacyThoughtLink` for library entries | global `version < 3` |
 * | 2 | `assumeLegacyThoughtLink` for chat bindings | config `version < 6` |
 * | 3 | legacy `dialogColor`/`color` promotion | stored `color` vs channels |
 * | 4 | speaker UID backfill + split | missing or duplicated `speakerUid` |
 * | 5 | override `speakerKey` retargeting | binding `legacyRefs` |
 * | 6 | thought-link inference from paint equality | no explicit flag |
 * | 7 | resolved observation / dismissal / override caps | size limits |
 */

import {
  AUTO_USER_MODES,
  ATTRIBUTION_MODES,
  BINDING_SOURCES,
  CONFIG_SCHEMA_VERSION,
  DEFAULT_ANCHOR,
  ENGINE_VALUES,
  EXISTING_STYLE_POLICIES,
  GLOBAL_SCHEMA_VERSION,
  MAX_DISMISSED_SIGNATURES,
  MAX_HYDRATED_MESSAGES,
  MAX_LIBRARY_ALIASES,
  MAX_NAME_LENGTH,
  MAX_OVERRIDES,
  MAX_PREVIOUS_COLORS,
  MAX_RESOLVED_OBSERVATIONS,
  OBSERVATION_KINDS,
  OVERRIDE_KINDS,
  PROVISIONAL_MAX_AGE_MS,
  TAG_SOURCES,
  THOUGHT_DETECTION_MODES,
} from './constants';
import { bindingRegistryColor, safeChannels, safePaint, type RawChannels } from './color';
import { normalizeHex } from './color';
import { speakerUidFor, uniqueStrings, cleanSceneName, normalizeName } from './text';
import type {
  ManualCharacter,
  Observation,
  PrismBinding,
  PrismConfig,
  PrismGlobalState,
  PrismOverride,
  PrismPreferences,
  TemporarySpeaker,
} from './types';

/** Field defaults for a chat config. Frozen upstream; exported for tests. */
export const DEFAULT_CONFIG = Object.freeze({
  version: CONFIG_SCHEMA_VERSION,
  engine: 'hybrid' as const,
  autoUserMode: 'quoted' as const,
  personaEnabled: true,
  personaInCast: false,
  promptCharacterColors: true,
  promptThoughtColors: false,
  promptDelivery: 'interceptor' as const,
  promptTemplate: '',
  hybridDiscovery: true,
});

export const DEFAULT_PREFERENCES: Readonly<PrismPreferences> = Object.freeze({
  prismEnabled: true,
  preferredEngine: 'hybrid',
  domAttributionMode: 'balanced',
  autoAssignMissing: true,
  personaMode: 'quoted',
  personaColorsEnabled: true,
  personaInCast: false,
  markUncertain: true,
  mobileDoubleTap: true,
  thoughtDetection: 'off',
  existingStylePolicy: 'enhance',
  useExistingAsEvidence: true,
  bakeManualCorrections: false,
  modalSize: 'auto',
  modalExpanded: false,
  modalLayout: 'auto',
  modalScale: 1,
  modalShape: 'rounded',
  showSaveIndicator: true,
});

/** Clamps to a known engine, then to a known fallback, then to `'hybrid'`. */
export function normalizeEngine(value: unknown, fallback: unknown = 'hybrid'): 'dom' | 'hybrid' | 'llm' {
  const engines: readonly unknown[] = ENGINE_VALUES;
  if (engines.includes(value)) return value as 'dom' | 'hybrid' | 'llm';
  return engines.includes(fallback) ? (fallback as 'dom' | 'hybrid' | 'llm') : 'hybrid';
}

/** True when the engine relies on model-emitted `<font color>` tags. */
export function usesModelTags(engine: unknown): boolean {
  return engine === 'hybrid' || engine === 'llm';
}

/** True when the engine applies local DOM painting. */
export function usesDomOverpass(engine: unknown): boolean {
  return engine === 'dom' || engine === 'hybrid';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

/** A fresh, empty config seeded from preferences. */
export function cloneDefaultConfig(
  preferredEngine: unknown = DEFAULT_CONFIG.engine,
  personaEnabled: unknown = DEFAULT_CONFIG.personaEnabled,
  personaMode: unknown = DEFAULT_CONFIG.autoUserMode,
  personaInCast: unknown = DEFAULT_CONFIG.personaInCast,
): PrismConfig {
  return {
    version: CONFIG_SCHEMA_VERSION,
    engine: normalizeEngine(preferredEngine),
    autoUserMode: (AUTO_USER_MODES as readonly unknown[]).includes(personaMode)
      ? (personaMode as PrismConfig['autoUserMode'])
      : DEFAULT_CONFIG.autoUserMode,
    personaEnabled: personaEnabled !== false,
    personaInCast: personaInCast === true,
    promptCharacterColors: DEFAULT_CONFIG.promptCharacterColors,
    promptThoughtColors: DEFAULT_CONFIG.promptThoughtColors,
    promptDelivery: DEFAULT_CONFIG.promptDelivery,
    promptTemplate: DEFAULT_CONFIG.promptTemplate,
    hybridDiscovery: DEFAULT_CONFIG.hybridDiscovery,
    bindings: {},
    overrides: {},
    manualCharacters: {},
    temporarySpeakers: {},
    hiddenCharacters: {},
    observations: {},
    hydratedMessages: {},
    dismissedObservationKeys: {},
    registryUsage: {},
    lastHydration: null,
    cortexStatus: null,
  };
}

/** Coerces stored preferences into the current shape. Total. */
export function safePreferences(raw: unknown): PrismPreferences {
  const source = isObject(raw) ? raw : {};
  const layout = source.modalLayout;
  const scale = Number(source.modalScale);
  return {
    prismEnabled: source.prismEnabled !== false,
    preferredEngine: normalizeEngine(source.preferredEngine),
    domAttributionMode: (ATTRIBUTION_MODES as readonly unknown[]).includes(source.domAttributionMode)
      ? (source.domAttributionMode as PrismPreferences['domAttributionMode'])
      : DEFAULT_PREFERENCES.domAttributionMode,
    autoAssignMissing: source.autoAssignMissing !== false,
    personaMode: (AUTO_USER_MODES as readonly unknown[]).includes(source.personaMode)
      ? (source.personaMode as PrismPreferences['personaMode'])
      : DEFAULT_PREFERENCES.personaMode,
    personaColorsEnabled: source.personaColorsEnabled !== false,
    personaInCast:
      typeof source.personaInCast === 'boolean'
        ? source.personaInCast
        : DEFAULT_PREFERENCES.personaInCast,
    markUncertain: source.markUncertain !== false,
    mobileDoubleTap: source.mobileDoubleTap !== false,
    thoughtDetection: (THOUGHT_DETECTION_MODES as readonly unknown[]).includes(source.thoughtDetection)
      ? (source.thoughtDetection as PrismPreferences['thoughtDetection'])
      : DEFAULT_PREFERENCES.thoughtDetection,
    existingStylePolicy: (EXISTING_STYLE_POLICIES as readonly unknown[]).includes(source.existingStylePolicy)
      ? (source.existingStylePolicy as PrismPreferences['existingStylePolicy'])
      : DEFAULT_PREFERENCES.existingStylePolicy,
    useExistingAsEvidence: source.useExistingAsEvidence !== false,
    bakeManualCorrections: source.bakeManualCorrections === true,
    modalSize: (['auto', 'compact', 'large'] as readonly unknown[]).includes(source.modalSize)
      ? (source.modalSize as PrismPreferences['modalSize'])
      : DEFAULT_PREFERENCES.modalSize,
    modalExpanded: source.modalExpanded === true,
    // Legacy 'tabs' is a renamed 'horizontal', not a distinct mode.
    modalLayout: layout === 'tabs'
      ? 'horizontal'
      : (['auto', 'split', 'horizontal', 'accessibility'] as readonly unknown[]).includes(layout)
        ? (layout as PrismPreferences['modalLayout'])
        : DEFAULT_PREFERENCES.modalLayout,
    modalScale: [0.7, 0.8, 0.9, 1, 1.1, 1.25].includes(scale) ? scale : DEFAULT_PREFERENCES.modalScale,
    modalShape: (['rounded', 'soft', 'square'] as readonly unknown[]).includes(source.modalShape)
      ? (source.modalShape as PrismPreferences['modalShape'])
      : DEFAULT_PREFERENCES.modalShape,
    showSaveIndicator: source.showSaveIndicator !== false,
  };
}

/**
 * Coerces stored global state. `version < 3` additionally promotes
 * default-paint thought channels to linked, which is how pre-version-3 records
 * were meant to render but could not express.
 */
export function safeGlobalState(raw: unknown): PrismGlobalState {
  const source = isObject(raw) ? raw : {};
  const sourceVersion = Number(source.version || 0);
  const assumeLegacyThoughtLink = sourceVersion < 3;
  const library: PrismGlobalState['library'] = {};
  if (isObject(source.library)) {
    for (const [key, item] of Object.entries(source.library)) {
      if (!isObject(item)) continue;
      const storedColor = normalizeHex(item.color);
      const rawChannels = isObject(item.channels) ? (item.channels as RawChannels) : null;
      const color = normalizeHex(rawChannels?.dialogue?.paint?.stops?.[0]) || storedColor;
      if (!color) continue;
      const sourceValue = item.source;
      library[key] = {
        color,
        channels: safeChannels(rawChannels, color, assumeLegacyThoughtLink),
        aliases: uniqueStrings(item.aliases as unknown[]) as string[],
        name: String(item.name ?? '').trim(),
        source: (['cortex', 'transcript', 'preset', 'generated', 'manual'] as readonly unknown[]).includes(sourceValue)
          ? (sourceValue as 'cortex' | 'transcript' | 'preset' | 'generated' | 'manual')
          : 'library',
        pinned: typeof item.pinned === 'boolean' ? item.pinned : sourceValue !== 'generated',
        updatedAt: Number(item.updatedAt) || 0,
      };
    }
  }
  return {
    version: GLOBAL_SCHEMA_VERSION,
    preferences: safePreferences(source.preferences),
    library,
    colorBankManagedKeys: uniqueStrings(source.colorBankManagedKeys as unknown[]),
  };
}

/**
 * Coerces stored chat config. `version < 6` enables the legacy thought-link
 * promotion for bindings, matching upstream's staggered migration.
 *
 * @param raw anything that came out of storage
 * @param options.preferredEngine engine to use when the config has none
 * @param options.now clock override for TTL pruning (tests)
 */
export function safeConfig(raw: unknown, options: { preferredEngine?: unknown; now?: number } = {}): PrismConfig {
  const fallback = cloneDefaultConfig(options.preferredEngine);
  if (!isObject(raw)) return fallback;
  const now = options.now ?? Date.now();

  const mode = (AUTO_USER_MODES as readonly unknown[]).includes(raw.autoUserMode)
    ? (raw.autoUserMode as PrismConfig['autoUserMode'])
    : fallback.autoUserMode;

  const configVersion = Number(raw.version || 0);
  const assumeLegacyThoughtLink = configVersion < 6;

  const bindings: Record<string, PrismBinding> = {};
  if (isObject(raw.bindings)) {
    for (const [key, value] of Object.entries(raw.bindings)) {
      if (!isObject(value)) continue;
      const storedColor = normalizeHex(value.color);
      const rawChannels = isObject(value.channels) ? (value.channels as RawChannels) : null;
      const color = normalizeHex(rawChannels?.dialogue?.paint?.stops?.[0]) || storedColor;
      const name = String(value.name ?? '').trim();
      if (!color || !name) continue;
      const kind: 'character' | 'persona' = value.kind === 'persona' ? 'persona' : 'character';
      const previousColors = uniqueStrings([
        ...((value.previousColors as unknown[]) || []),
        ...(storedColor && storedColor !== color ? [storedColor] : []),
      ])
        .map(normalizeHex)
        .filter((hex): hex is string => Boolean(hex))
        .filter((hex) => hex !== color)
        .slice(-MAX_PREVIOUS_COLORS);
      bindings[key] = {
        colorBankLocal: value.colorBankLocal === true,
        kind,
        targetId: String(value.targetId ?? ''),
        name,
        aliases: uniqueStrings(value.aliases as unknown[]).slice(0, MAX_LIBRARY_ALIASES),
        color,
        channels: safeChannels(rawChannels, color, assumeLegacyThoughtLink),
        previousColors,
        source: (BINDING_SOURCES as readonly unknown[]).includes(value.source)
          ? (value.source as PrismBinding['source'])
          : 'manual',
        pinned: typeof value.pinned === 'boolean' ? value.pinned : value.source !== 'generated',
        speakerUid: String(
          value.speakerUid ||
            speakerUidFor(kind, name, value.targetId || key),
        ),
        legacyRefs: uniqueStrings([...((value.legacyRefs as unknown[]) || []), String(value.targetId ?? '')]),
      };
    }
  }

  const overrides: Record<string, PrismOverride> = {};
  if (isObject(raw.overrides)) {
    for (const [key, value] of Object.entries(raw.overrides)) {
      if (!isObject(value)) continue;
      const messageId = String(value.messageId ?? '').trim();
      const contentHash = String(value.contentHash ?? '').trim();
      const segmentKey = String(value.segmentKey || key || '').trim();
      if (!messageId || !contentHash || !segmentKey) continue;
      overrides[key] = {
        messageId,
        swipeId: Math.max(0, Number(value.swipeId) || 0),
        contentHash,
        segmentKey,
        quote: String(value.quote ?? '').slice(0, 1000),
        speakerKey: value.speakerKey == null ? null : String(value.speakerKey),
        kind: (OVERRIDE_KINDS as readonly unknown[]).includes(value.kind)
          ? (value.kind as PrismOverride['kind'])
          : 'dialogue',
        updatedAt: Math.max(0, Number(value.updatedAt) || 0),
      };
    }
  }
  capOverrides(overrides);

  const manualCharacters: Record<string, ManualCharacter> = {};
  if (isObject(raw.manualCharacters)) {
    for (const [key, value] of Object.entries(raw.manualCharacters)) {
      if (!isObject(value)) continue;
      const name = cleanSceneName(value.name);
      if (!name) continue;
      const id = String(value.id || key || `manual:${normalizeName(name)}`);
      manualCharacters[id] = {
        id,
        name,
        aliases: uniqueStrings(value.aliases as unknown[]),
        source: value.source === 'cortex-registry' ? 'cortex-registry' : 'manual-roster',
      };
    }
  }

  const temporarySpeakers: Record<string, TemporarySpeaker> = {};
  if (isObject(raw.temporarySpeakers)) {
    for (const [key, value] of Object.entries(raw.temporarySpeakers)) {
      if (!isObject(value)) continue;
      const name = cleanSceneName(value.name);
      const color = normalizeHex(value.color);
      if (!name || !color) continue;
      const id = String(value.id || key || `${normalizeName(name)}:${color}`);
      temporarySpeakers[id] = {
        id,
        name,
        color,
        count: Math.max(1, Number(value.count) || 1),
        createdAt: Math.max(0, Number(value.createdAt) || now),
        lastSeenAt: Math.max(0, Number(value.lastSeenAt) || Number(value.createdAt) || now),
        lastAssistantIndex: Math.max(0, Number(value.lastAssistantIndex) || 0),
      };
    }
  }
  const temporaryCutoff = now - PROVISIONAL_MAX_AGE_MS;
  for (const [key, value] of Object.entries(temporarySpeakers)) {
    if (value.lastSeenAt < temporaryCutoff) delete temporarySpeakers[key];
  }

  const hiddenCharacters: Record<string, true> = {};
  if (isObject(raw.hiddenCharacters)) {
    for (const [key, value] of Object.entries(raw.hiddenCharacters).slice(-500)) {
      if (value === true && normalizeName(key)) hiddenCharacters[normalizeName(key)] = true;
    }
  }

  const observations: Record<string, Observation> = {};
  if (isObject(raw.observations)) {
    for (const [key, value] of Object.entries(raw.observations)) {
      if (!isObject(value)) continue;
      const id = String(value.id || key || '').trim();
      const messageId = String(value.messageId || '').trim();
      const contentHash = String(value.contentHash || '').trim();
      const observedColor = normalizeHex(value.observedColor);
      if (!id || !messageId || !contentHash || !observedColor) continue;
      const kind = (OBSERVATION_KINDS as readonly unknown[]).includes(value.kind)
        ? (value.kind as Observation['kind'])
        : 'unknown-color';
      const inferredName = cleanSceneName(value.inferredName) || null;
      observations[id] = {
        id,
        groupKey: String(value.groupKey || `${kind}:${normalizeName(value.inferredName)}:${observedColor}`),
        messageId,
        swipeId: Math.max(0, Number(value.swipeId) || 0),
        contentHash,
        quote: String(value.quote || '').slice(0, 1200),
        surroundingText: String(value.surroundingText || '').slice(0, 1600),
        observedColor,
        inferredName,
        matchedSpeakerUid: value.matchedSpeakerUid ? String(value.matchedSpeakerUid) : null,
        registryRevision: String(value.registryRevision || ''),
        kind,
        confidence: Math.max(0, Math.min(1, Number(value.confidence) || 0)),
        status: (['pending', 'approved', 'temporary', 'dismissed'] as readonly unknown[]).includes(value.status)
          ? (value.status as Observation['status'])
          : 'pending',
        resolvedSpeakerUid: value.resolvedSpeakerUid ? String(value.resolvedSpeakerUid) : null,
        source: (TAG_SOURCES as readonly unknown[]).includes(value.source)
          ? (value.source as Observation['source'])
          : 'font',
        occurrenceIndex: Math.max(0, Number(value.occurrenceIndex) || 0),
        evidenceOrigin: (
          ['model-first-seen', 'prior-transcript', 'manual', 'cortex', 'provisional-echo'] as readonly unknown[]
        ).includes(value.evidenceOrigin)
          ? (value.evidenceOrigin as Observation['evidenceOrigin'])
          : 'model-first-seen',
        evidenceSource: (
          ['speaker-label', 'reporting-verb', 'structural-speech-tag', 'unknown'] as readonly unknown[]
        ).includes(value.evidenceSource)
          ? String(value.evidenceSource)
          : 'unknown',
        strongEvidence: value.strongEvidence === true,
        assistantIndex: Math.max(0, Number(value.assistantIndex) || 0),
        createdAt: Math.max(0, Number(value.createdAt) || now),
        lastSeenAt: Math.max(0, Number(value.lastSeenAt) || Number(value.createdAt) || now),
      };
    }
  }
  // Expire stale pending evidence, then bound the resolved tail.
  for (const [key, observation] of Object.entries(observations)) {
    if (observation.status === 'pending' && now - observation.lastSeenAt > PROVISIONAL_MAX_AGE_MS) {
      delete observations[key];
    }
  }
  const resolvedIds = Object.values(observations)
    .filter((observation) => observation.status !== 'pending')
    .sort((left, right) => right.lastSeenAt - left.lastSeenAt)
    .slice(MAX_RESOLVED_OBSERVATIONS)
    .map((observation) => observation.id);
  for (const id of resolvedIds) delete observations[id];

  const hydratedMessages: PrismConfig['hydratedMessages'] = {};
  if (isObject(raw.hydratedMessages)) {
    for (const [key, value] of Object.entries(raw.hydratedMessages).slice(-MAX_HYDRATED_MESSAGES)) {
      if (!key || !isObject(value)) continue;
      hydratedMessages[String(key)] = {
        messageId: String(value.messageId || String(key).split(':')[0] || ''),
        contentHash: String(value.contentHash || ''),
        swipeId: Math.max(0, Number(value.swipeId) || 0),
        registryRevision: String(value.registryRevision || ''),
        at: Math.max(0, Number(value.at) || 0),
      };
    }
  }

  const dismissedObservationKeys: Record<string, { at: number }> = {};
  if (isObject(raw.dismissedObservationKeys)) {
    for (const [key, value] of Object.entries(raw.dismissedObservationKeys)) {
      if (!key || (value !== true && !isObject(value))) continue;
      dismissedObservationKeys[String(key)] = {
        at: value === true ? 0 : Math.max(0, Number((value as { at?: unknown }).at) || 0),
      };
    }
  }
  capDismissed(dismissedObservationKeys);

  const registryUsage: PrismConfig['registryUsage'] = {};
  if (isObject(raw.registryUsage)) {
    for (const [key, value] of Object.entries(raw.registryUsage)) {
      if (!key || !isObject(value)) continue;
      registryUsage[String(key)] = {
        count: Math.max(0, Number(value.count) || 0),
        lastSeenAt: Math.max(0, Number(value.lastSeenAt) || 0),
      };
    }
  }
  // Usage rows only survive for speakers that still exist.
  const speakerUids = new Set(Object.values(bindings).map((binding) => String(binding.speakerUid)));
  for (const key of Object.keys(registryUsage)) if (!speakerUids.has(key)) delete registryUsage[key];

  const lastHydration = isObject(raw.lastHydration)
    ? {
        status: (['success', 'error', 'skipped'] as readonly unknown[]).includes(raw.lastHydration.status)
          ? (raw.lastHydration.status as 'success' | 'error' | 'skipped')
          : ('error' as const),
        messageId: String(raw.lastHydration.messageId || ''),
        registryRevision: String(raw.lastHydration.registryRevision || ''),
        correlationId: String(raw.lastHydration.correlationId || ''),
        assistantIndex: Math.max(0, Number(raw.lastHydration.assistantIndex) || 0),
        at: Math.max(0, Number(raw.lastHydration.at) || 0),
        error: String(raw.lastHydration.error || '').slice(0, 300),
      }
    : null;

  const config: PrismConfig = {
    version: CONFIG_SCHEMA_VERSION,
    engine: normalizeEngine(raw.engine, options.preferredEngine),
    autoUserMode: mode,
    personaEnabled: raw.personaEnabled !== false,
    personaInCast: raw.personaInCast === true,
    promptCharacterColors: raw.promptCharacterColors !== false,
    promptThoughtColors: raw.promptThoughtColors === true,
    promptDelivery: raw.promptDelivery === 'macro' ? 'macro' : 'interceptor',
    promptTemplate: String(raw.promptTemplate || '').slice(0, 6000),
    hybridDiscovery: raw.hybridDiscovery !== false,
    bindings,
    colorBankExcludedNames: uniqueStrings(raw.colorBankExcludedNames as unknown[]),
    overrides,
    manualCharacters,
    temporarySpeakers,
    hiddenCharacters,
    observations,
    hydratedMessages,
    dismissedObservationKeys,
    registryUsage,
    lastHydration,
    cortexStatus: isObject(raw.cortexStatus) ? raw.cortexStatus : null,
  };

  ensureBindingIdentities(config);
  return config;
}

/** Keeps the newest `MAX_OVERRIDES` corrections by `updatedAt`. */
export function capOverrides(overrides: Record<string, PrismOverride>): void {
  if (Object.keys(overrides).length <= MAX_OVERRIDES) return;
  const retained = new Set(
    Object.entries(overrides)
      .sort((left, right) => (right[1].updatedAt || 0) - (left[1].updatedAt || 0))
      .slice(0, MAX_OVERRIDES)
      .map(([key]) => key),
  );
  for (const key of Object.keys(overrides)) if (!retained.has(key)) delete overrides[key];
}

/** Keeps the newest `MAX_DISMISSED_SIGNATURES` dismissal records. */
export function capDismissed(dismissed: Record<string, { at: number }>): void {
  const retained = Object.entries(dismissed)
    .sort((left, right) => right[1].at - left[1].at)
    .slice(MAX_DISMISSED_SIGNATURES)
    .map(([key]) => key);
  for (const key of retained) delete dismissed[key];
}

/**
 * Repairs speaker identity. Mutates `config` in place and reports whether
 * anything changed (upstream returns the same boolean).
 *
 * Three repairs, in order:
 * 1. backfill a missing `speakerUid` from the default derivation
 * 2. keep `legacyRefs` including the current `targetId`
 * 3. split one UID shared by distinct identities, preserving the original
 *    owner and giving each other identity its default UID with a numeric
 *    suffix on collision
 *
 * Then it retargets saved overrides from legacy refs to the repaired UID. That
 * ordering matters: the newest target wins, so a stale legacy ref can never
 * steal a correction.
 */
export function ensureBindingIdentities(config: Pick<PrismConfig, 'bindings' | 'overrides'>): boolean {
  let changed = false;
  const bindings = Object.values(config.bindings || {});

  for (const binding of bindings) {
    if (!binding.speakerUid) {
      binding.speakerUid = speakerUidFor(binding.kind, binding.name, binding.targetId);
      changed = true;
    }
    const refs = uniqueStrings([...(binding.legacyRefs || []), binding.targetId]);
    if (JSON.stringify(refs) !== JSON.stringify(binding.legacyRefs || [])) {
      binding.legacyRefs = refs;
      changed = true;
    }
  }

  // Older alias-based saves could carry one speaker UID into another profile.
  // Keep the original owner and split only distinct identities, preserving paint.
  const groups = new Map<string, PrismBinding[]>();
  const reserved = new Set(bindings.map((binding) => binding.speakerUid));
  const identity = (binding: PrismBinding): string =>
    `${binding.kind}:${normalizeName(binding.name) || binding.targetId}`;
  const defaultUid = (binding: PrismBinding): string =>
    speakerUidFor(binding.kind, binding.name, binding.targetId);

  for (const binding of bindings) {
    const group = groups.get(binding.speakerUid);
    if (group) group.push(binding);
    else groups.set(binding.speakerUid, [binding]);
  }

  for (const [uid, group] of groups) {
    const owner = group.find((binding) => defaultUid(binding) === uid) || group[0];
    if (!owner) continue;
    const repaired = new Map<string, string>([[identity(owner), uid]]);
    for (const binding of group) {
      const key = identity(binding);
      if (!repaired.has(key)) {
        const base = defaultUid(binding);
        let next = base;
        for (let suffix = 1; reserved.has(next); suffix += 1) next = `${base}-${suffix}`;
        repaired.set(key, next);
        reserved.add(next);
      }
      const target = repaired.get(key);
      if (target && binding.speakerUid !== target) {
        binding.speakerUid = target;
        changed = true;
      }
    }
  }

  // Current targets take precedence over stale legacy references.
  const keyMap = new Map<string, string>();
  for (const binding of bindings) {
    const speakerKey = `${binding.kind}:${binding.speakerUid}`;
    for (const ref of binding.legacyRefs || []) keyMap.set(`${binding.kind}:${ref}`, speakerKey);
  }
  for (const binding of bindings) {
    keyMap.set(`${binding.kind}:${binding.targetId}`, `${binding.kind}:${binding.speakerUid}`);
  }
  for (const override of Object.values(config.overrides || {})) {
    if (!override.speakerKey) continue;
    const migrated = keyMap.get(override.speakerKey);
    if (migrated && migrated !== override.speakerKey) {
      override.speakerKey = migrated;
      changed = true;
    }
  }
  return changed;
}

/**
 * Retargets every override pointing at `oldKey`. Returns how many moved.
 * Used by Cortex registry repair when a binding key changes.
 */
export function migrateOverrideSpeakerKey(
  config: Pick<PrismConfig, 'overrides'>,
  oldKey: unknown,
  newKey: unknown,
): number {
  if (!oldKey || !newKey || oldKey === newKey) return 0;
  let migrated = 0;
  for (const override of Object.values(config.overrides || {})) {
    if (override.speakerKey === oldKey) {
      override.speakerKey = String(newKey);
      migrated += 1;
    }
  }
  return migrated;
}

/** Storage key for a binding: `${kind}:${targetId}`. */
export function bindingStorageKey(kind: 'character' | 'persona', targetId: unknown): string {
  return `${kind}:${String(targetId ?? '')}`;
}

/** The speaker key an override stores: `${kind}:${speakerUid}`. */
export function speakerKeyFor(binding: Pick<PrismBinding, 'kind' | 'speakerUid'>): string {
  return `${binding.kind}:${binding.speakerUid}`;
}

export { MAX_NAME_LENGTH, DEFAULT_ANCHOR, safePaint, bindingRegistryColor };
