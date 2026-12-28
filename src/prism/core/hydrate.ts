/**
 * Hybrid hydration: the closed loop, minus host I/O.
 *
 * Upstream's `hydrateGeneratedMessage` does four things: read the message, pick
 * the registry snapshot that produced it, walk the portable tags, and either
 * confirm usage or record a review observation. Only the first two need a host.
 * This module owns the last two so any frontend can run the loop.
 *
 * No model call, no network, no message mutation: it returns what the caller
 * should record.
 */

import { MAX_PROVISIONAL_HINTS } from './constants';
import { normalizeName } from './text';
import { extractPortableColorTags, type ColorTag } from './markup';
import {
  classifyTagObservation,
  inferTagSpeakerEvidence,
  type TagClassificationResult,
} from './cortex';
import { knownSceneIdentityByName, temporarySpeakerFor } from './registry';
import type { CompiledRegistry } from './registry';
import type { PrismConfig } from './types';
import { plausibleInferredSceneName } from './text';
import { hashString } from './hash';

/** A review candidate the caller may persist as an observation. */
export interface HydrationObservation {
  id: string;
  groupKey: string;
  messageId: string;
  swipeId: number;
  contentHash: string;
  quote: string;
  surroundingText: string;
  observedColor: string;
  inferredName: string;
  matchedSpeakerUid: string | null;
  matchedTargetId: string | null;
  registryRevision: string;
  kind: string;
  confidence: number;
  status: 'pending';
  resolvedSpeakerUid: null;
  source: ColorTag['source'];
  occurrenceIndex: number;
  evidenceOrigin: 'model-first-seen' | 'provisional-echo';
  evidenceSource: string;
  strongEvidence: boolean;
}

/** A confirmed registry hit; the caller may bump usage counters. */
export interface ConfirmedUse {
  speakerUid: string;
  color: string;
  quote: string;
}

export interface HydrationResult {
  tags: ColorTag[];
  confirmed: ConfirmedUse[];
  observations: HydrationObservation[];
  /** Tags that produced neither a confirmation nor a review row. */
  ignored: Array<{ color: string; kind: string }>;
  /**
   * Assistant-message ordinal this hydration belongs to. The caller stamps it on
   * observations so provisional hints can expire by message count rather than by
   * wall clock, matching upstream's `PROVISIONAL_MAX_ASSISTANT_MESSAGES`.
   */
  assistantIndex: number;
}

export interface HydrateInput {
  content: string;
  registry: CompiledRegistry;
  config: Pick<PrismConfig, 'bindings' | 'manualCharacters' | 'hiddenCharacters' | 'temporarySpeakers' | 'dismissedObservationKeys'>
    & Partial<Pick<PrismConfig, 'lastHydration'>>;
  messageId?: string;
  swipeId?: number;
  contentHash?: string;
  assistantIndex?: number;
  /** Registry revision recorded on the message being hydrated. */
  registryRevision?: string;
  /** Provisional hints that were injected for this generation. */
  provisional?: readonly { name: string; color: string }[];
}

/**
 * Runs tag extraction, speaker inference, and classification.
 *
 * Behaviour preserved from upstream, including the deliberate narrowness:
 *
 * - a tag that confirms a known owner only bumps usage; **no review row**
 * - a tag that does not confirm is only reviewable when it is a genuinely new
 *   speaker with a plausible name (`new-speaker`); conflicts, aliases, drift,
 *   and unknown colors are dropped as non-actionable diagnostics
 * - a temporary (chat-local) speaker *is* matched and counted, but never
 *   promoted, so chat continuity does not require accepting a new character
 * - an echoed provisional hint is recorded with `evidenceOrigin:
 *   'provisional-echo'` so it cannot manufacture independent evidence
 * - a dismissed group key suppresses re-review
 */
export function hydrateFromPortableTags(input: HydrateInput): HydrationResult {
  const tags = extractPortableColorTags(input.content);
  const confirmed: ConfirmedUse[] = [];
  const observations: HydrationObservation[] = [];
  const ignored: Array<{ color: string; kind: string }> = [];
  const messageId = String(input.messageId ?? '');
  const swipeId = Math.max(0, Number(input.swipeId) || 0);
  const contentHash = String(input.contentHash ?? hashString(input.content).toString(36));
  const registryRevision = String(input.registryRevision ?? input.registry.revision);
  const assistantIndex = Math.max(0, Number(input.assistantIndex) || 0);
  const occurrences = new Map<string, number>();

  for (const tag of tags) {
    const occurrenceKey = `${tag.color}:${tag.quote}`;
    const occurrenceIndex = occurrences.get(occurrenceKey) ?? 0;
    occurrences.set(occurrenceKey, occurrenceIndex + 1);

    const inference = inferTagSpeakerEvidence(input.content, tag);
    const knownIdentity = knownSceneIdentityByName(input.config as PrismConfig, inference.name);
    const inferredName =
      knownIdentity?.name ||
      plausibleInferredSceneName(inference.name, {
        known: Boolean(knownIdentity),
        strong: inference.strong === true,
      }) ||
      null;

    // A chat-local speaker is continuity, not a promotion request.
    if (inferredName && temporarySpeakerFor(input.config as PrismConfig, inferredName, tag.color)) {
      ignored.push({ color: tag.color, kind: 'temporary-speaker' });
      continue;
    }

    const classification: TagClassificationResult = classifyTagObservation(tag, inferredName, input.registry, {
      identity: knownIdentity
        ? { name: knownIdentity.name, speakerUid: null, targetId: knownIdentity.targetId }
        : null,
      evidenceSource: inference.source,
      strong: inference.strong === true,
    });

    if (classification.confirmed) {
      if (classification.matchedSpeakerUid) {
        confirmed.push({
          speakerUid: classification.matchedSpeakerUid,
          color: tag.color,
          quote: tag.quote,
        });
      } else {
        ignored.push({ color: tag.color, kind: classification.kind });
      }
      continue;
    }

    if (classification.kind !== 'new-speaker' || !inferredName) {
      ignored.push({ color: tag.color, kind: classification.kind });
      continue;
    }

    const provisionalEcho = (input.provisional ?? []).some(
      (entry) => normalizeName(entry.name) === normalizeName(inferredName) && entry.color === tag.color,
    );
    const groupKey = [
      classification.kind,
      normalizeName(inferredName),
      tag.color,
      classification.matchedSpeakerUid || '',
    ].join(':');
    if (input.config.dismissedObservationKeys?.[groupKey]) {
      ignored.push({ color: tag.color, kind: 'dismissed' });
      continue;
    }

    observations.push({
      id: `obs-${hashString([messageId, swipeId, contentHash, tag.start, tag.color, occurrenceIndex].join('|')).toString(36)}`,
      groupKey,
      messageId,
      swipeId,
      contentHash,
      quote: tag.quote,
      surroundingText: input.content.slice(Math.max(0, tag.start - 140), tag.end + 140),
      observedColor: tag.color,
      inferredName,
      matchedSpeakerUid: classification.matchedSpeakerUid,
      matchedTargetId: classification.matchedTargetId,
      registryRevision,
      kind: classification.kind,
      confidence: classification.confidence,
      status: 'pending',
      resolvedSpeakerUid: null,
      source: tag.source,
      occurrenceIndex,
      evidenceOrigin: provisionalEcho ? 'provisional-echo' : 'model-first-seen',
      evidenceSource: inference.source,
      strongEvidence: inference.strong === true,
    });
  }

  return { tags, confirmed, observations, ignored, assistantIndex };
}

/** True when hybrid review should even run for this config. */
export function shouldHydrate(config: Pick<PrismConfig, 'engine'>): boolean {
  return config.engine === 'hybrid';
}

/** Caps applied to hydration bookkeeping records. */
export function hydrationBudget(): { provisionalHints: number } {
  return { provisionalHints: MAX_PROVISIONAL_HINTS };
}
