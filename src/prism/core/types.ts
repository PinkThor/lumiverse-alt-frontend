/**
 * Storage model types.
 *
 * These mirror the JSON Prism writes to `lumi_dialogue_colors_v1`,
 * `prism_preferences_v1`, and `prism_transcript_recovery_v1`. Field names and
 * optionality are chosen to match what the extension actually persists, so a
 * round-trip through this package produces byte-identical JSON for the fields
 * it touches.
 */

import type { Channels, RawChannels } from './color';
import type { BindingSource, Engine, AutoUserMode, ObservationKind, TagSource, OverrideKind } from './constants';

/** One speaker's stored paint + identity. Keyed by `${kind}:${targetId}`. */
export interface PrismBinding {
  colorBankLocal: boolean;
  kind: 'character' | 'persona';
  targetId: string;
  name: string;
  aliases: string[];
  color: string;
  channels: Channels;
  previousColors: string[];
  source: BindingSource | 'library';
  pinned: boolean;
  speakerUid: string;
  legacyRefs: string[];
}

/** A manual quote correction. Keyed by `${messageId}:${swipeId}:${segmentKey}`. */
export interface PrismOverride {
  messageId: string;
  swipeId: number;
  contentHash: string;
  segmentKey: string;
  quote: string;
  speakerKey: string | null;
  kind: OverrideKind;
  updatedAt: number;
}

export interface ManualCharacter {
  id: string;
  name: string;
  aliases: string[];
  source: 'manual-roster' | 'cortex-registry';
}

export interface TemporarySpeaker {
  id: string;
  name: string;
  color: string;
  count: number;
  createdAt: number;
  lastSeenAt: number;
  lastAssistantIndex: number;
}

export interface Observation {
  id: string;
  groupKey: string;
  messageId: string;
  swipeId: number;
  contentHash: string;
  quote: string;
  surroundingText: string;
  observedColor: string;
  inferredName: string | null;
  matchedSpeakerUid: string | null;
  registryRevision: string;
  kind: ObservationKind;
  confidence: number;
  status: 'pending' | 'approved' | 'temporary' | 'dismissed';
  resolvedSpeakerUid: string | null;
  source: TagSource;
  occurrenceIndex: number;
  evidenceOrigin: 'model-first-seen' | 'prior-transcript' | 'manual' | 'cortex' | 'provisional-echo';
  evidenceSource: string;
  strongEvidence: boolean;
  assistantIndex: number;
  createdAt: number;
  lastSeenAt: number;
}

export interface HydratedMessage {
  messageId: string;
  contentHash: string;
  swipeId: number;
  registryRevision: string;
  at: number;
}

export interface RegistryUsage {
  count: number;
  lastSeenAt: number;
}

export interface LastHydration {
  status: 'success' | 'error' | 'skipped';
  messageId: string;
  registryRevision: string;
  correlationId: string;
  assistantIndex: number;
  at: number;
  error: string;
}

/** Chat-scoped config, schema version 14. */
export interface PrismConfig {
  version: 14;
  engine: Engine;
  autoUserMode: AutoUserMode;
  personaEnabled: boolean;
  personaInCast: boolean;
  promptCharacterColors: boolean;
  promptThoughtColors: boolean;
  promptDelivery: 'interceptor' | 'macro';
  promptTemplate: string;
  hybridDiscovery: boolean;
  bindings: Record<string, PrismBinding>;
  /**
   * Names blocked from automatic Color Bank/Cortex/transcript imports.
   * Absent on a freshly cloned default config, exactly like upstream, so this
   * stays optional; readers must use `?.`.
   */
  colorBankExcludedNames?: string[];
  overrides: Record<string, PrismOverride>;
  manualCharacters: Record<string, ManualCharacter>;
  temporarySpeakers: Record<string, TemporarySpeaker>;
  hiddenCharacters: Record<string, true>;
  observations: Record<string, Observation>;
  hydratedMessages: Record<string, HydratedMessage>;
  dismissedObservationKeys: Record<string, { at: number }>;
  registryUsage: Record<string, RegistryUsage>;
  lastHydration: LastHydration | null;
  cortexStatus: Record<string, unknown> | null;
}

/** Operator-scoped preferences, schema version 7. */
export interface PrismPreferences {
  prismEnabled: boolean;
  preferredEngine: Engine;
  domAttributionMode: 'strict' | 'balanced' | 'aggressive';
  autoAssignMissing: boolean;
  personaMode: AutoUserMode;
  personaColorsEnabled: boolean;
  personaInCast: boolean;
  markUncertain: boolean;
  mobileDoubleTap: boolean;
  thoughtDetection: 'off' | 'italics' | 'single-quotes' | 'italics-and-single-quotes';
  existingStylePolicy: 'preserve' | 'enhance' | 'replace';
  useExistingAsEvidence: boolean;
  bakeManualCorrections: boolean;
  modalSize: 'auto' | 'compact' | 'large';
  modalExpanded: boolean;
  modalLayout: 'auto' | 'split' | 'horizontal' | 'accessibility' | 'tabs';
  modalScale: number;
  modalShape: 'rounded' | 'soft' | 'square';
  showSaveIndicator: boolean;
}

/** A saved color library entry, keyed by an identity key like `character-card:<id>`. */
export interface LibraryEntry {
  color: string;
  channels: Channels;
  aliases: string[];
  name: string;
  source: 'cortex' | 'transcript' | 'preset' | 'generated' | 'manual' | 'library';
  pinned: boolean;
  updatedAt: number;
}

/** Operator-scoped global state, schema version 7. */
export interface PrismGlobalState {
  version: 7;
  preferences: PrismPreferences;
  library: Record<string, LibraryEntry>;
  colorBankManagedKeys: string[];
  /**
   * Transient migration hint. `loadGlobalState` sets it and `saveGlobalState`
   * intentionally strips it; it is never persisted.
   */
  personaPreferenceInitialized?: boolean;
}

export interface RecoveryMessage {
  id: string;
  content?: string;
  swipes?: string[];
  swipe_id?: number;
  metadata?: Record<string, unknown>;
}

/** Chat-scoped transcript backup, schema version 1. */
export interface RecoveryRecord {
  version: 1;
  prismVersion: string;
  chatId: string;
  mode: string;
  createdAt: number;
  messages: RecoveryMessage[];
}

/** Loose shapes accepted from storage. */
export type RawConfig = unknown;
export type RawGlobalState = unknown;
export type RawChannelsInput = RawChannels | null | undefined;

/** Options accepted by normalizers so tests can pin the clock. */
export interface NormalizeOptions {
  /** Epoch milliseconds. Defaults to `Date.now()`. */
  now?: number;
  /** Engine fallback from preferences (`safeConfig` second argument). */
  preferredEngine?: Engine;
}
