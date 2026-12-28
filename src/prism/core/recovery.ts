/**
 * Transcript recovery and content-hash reconciliation.
 *
 * The core never touches a chat store, but it owns the *decisions*: what a
 * recovery record must contain, when a saved override/observation is stale, and
 * which message variants are still valid. The host performs the actual writes.
 */

import { MAX_HYDRATED_MESSAGES, PROVISIONAL_MAX_ASSISTANT_MESSAGES, PRISM_VERSION, RECOVERY_SCHEMA_VERSION } from './constants';
import { hashString } from './hash';
import type { PrismConfig, RecoveryMessage, RecoveryRecord } from './types';

/** One swipe's identity: which swipe, and the hash of its content. */
export interface ContentVariant {
  swipeId: number;
  content: string;
  contentHash: string;
}

/**
 * Every stored variant of a message with its content hash.
 *
 * The hash is base-36 FNV-1a of the raw string, matching `hashString(...)` in
 * upstream `messageContentVariants`. Stored overrides record this value now and
 * compare it later, so the function is frozen.
 */
export function messageContentVariants(message: {
  content?: unknown;
  swipes?: unknown;
} | null | undefined): ContentVariant[] {
  const swipes =
    Array.isArray(message?.swipes) && message.swipes.length ? message.swipes : [message?.content];
  return swipes.map((content, swipeId) => {
    const text = String(content ?? '');
    return { swipeId, content: text, contentHash: hashString(text).toString(36) };
  });
}

/**
 * Builds a recovery record for a planned mutation.
 *
 * `messages` must each carry the *original* content and identity, because the
 * point of the record is to restore the pre-mutation state.
 */
export function buildRecoveryRecord(input: {
  chatId: string;
  mode: string;
  messages: RecoveryMessage[];
  createdAt: number;
}): RecoveryRecord {
  return {
    version: RECOVERY_SCHEMA_VERSION,
    prismVersion: PRISM_VERSION,
    chatId: input.chatId,
    mode: input.mode,
    createdAt: input.createdAt,
    messages: input.messages.map((message) => ({
      id: String(message.id),
      ...(Array.isArray(message.swipes) ? { swipes: [...message.swipes] } : { content: message.content }),
      swipe_id: message.swipe_id,
      metadata: message.metadata ?? {},
    })),
  };
}

/** Parses a stored recovery record. Returns `null` when unusable. */
export function parseRecoveryRecord(raw: unknown): RecoveryRecord | null {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const source = parsed as Partial<RecoveryRecord>;
  if (!Array.isArray(source.messages)) return null;
  return {
    version: RECOVERY_SCHEMA_VERSION,
    prismVersion: String(source.prismVersion || ''),
    chatId: String(source.chatId || ''),
    mode: String(source.mode || ''),
    createdAt: Math.max(0, Number(source.createdAt) || 0),
    messages: source.messages as RecoveryMessage[],
  };
}

/** True when a recovery record has anything to restore. */
export function recoveryHasContent(record: RecoveryRecord | null | undefined): boolean {
  return Array.isArray(record?.messages) && record.messages.length > 0;
}

/** Patch to apply when restoring one message, matching upstream's payload shape. */
export function recoveryPatch(message: RecoveryMessage): Record<string, unknown> {
  return {
    ...(Array.isArray(message.swipes) ? { swipes: message.swipes } : { content: message.content }),
    swipe_id: message.swipe_id,
    metadata: message.metadata ?? {},
  };
}

/**
 * Prunes overrides/observations/hydration rows whose content no longer exists.
 *
 * This is the invalidation mechanism behind "override invalidation": a saved
 * correction carries `messageId` + `swipeId` + `contentHash`. When the user
 * edits or re-swipes the message, the stored hash is no longer among the live
 * variants, so the correction is dropped instead of being applied to different
 * words. Stale pending observations also expire by assistant-message count.
 *
 * Mutates `config` in place and returns the new assistant-message index.
 */
export function reconcileConfigWithMessages(
  config: PrismConfig,
  messages: readonly {
    id?: unknown;
    role?: unknown;
    is_user?: unknown;
    content?: unknown;
    swipes?: unknown;
  }[],
): number {
  const valid = new Map<string, Set<string>>();
  let assistantIndex = 0;
  for (const message of messages || []) {
    const messageId = String(message?.id || '');
    if (!messageId) continue;
    if (message.role === 'assistant' || message.is_user === false) assistantIndex += 1;
    valid.set(
      messageId,
      new Set(messageContentVariants(message).map((variant) => `${variant.swipeId}:${variant.contentHash}`)),
    );
  }
  const isCurrent = (messageId: string, swipeId: unknown, contentHash: unknown): boolean =>
    valid.get(String(messageId))?.has(`${Math.max(0, Number(swipeId) || 0)}:${String(contentHash || '')}`) === true;

  for (const [key, observation] of Object.entries(config.observations || {})) {
    if (!isCurrent(observation.messageId, observation.swipeId, observation.contentHash)) {
      delete config.observations[key];
    } else if (
      observation.status === 'pending' &&
      observation.assistantIndex &&
      assistantIndex - observation.assistantIndex > PROVISIONAL_MAX_ASSISTANT_MESSAGES
    ) {
      delete config.observations[key];
    }
  }
  for (const [key, override] of Object.entries(config.overrides || {})) {
    if (!isCurrent(override.messageId, override.swipeId, override.contentHash)) {
      delete config.overrides[key];
    }
  }
  for (const [key, hydration] of Object.entries(config.hydratedMessages || {})) {
    let messageId = String(hydration.messageId || '');
    if (!messageId) {
      messageId = [...valid.keys()].find((id) => key.startsWith(`${id}:`)) || '';
    }
    if (!isCurrent(messageId, hydration.swipeId, hydration.contentHash)) {
      delete config.hydratedMessages[key];
    }
  }
  return assistantIndex;
}

/** Hydration key: `${messageId}:${swipeId}:${contentHash}`. */
export function hydrationKey(messageId: unknown, swipeId: unknown, contentHash: unknown): string {
  return `${String(messageId ?? '')}:${Math.max(0, Number(swipeId) || 0)}:${String(contentHash ?? '')}`;
}

/**
 * Records that a message was hydrated, trimming to the newest
 * {@link MAX_HYDRATED_MESSAGES} keys. Mutates `config`.
 */
export function recordHydration(
  config: PrismConfig,
  entry: { messageId: string; swipeId: number; contentHash: string; registryRevision: string; at: number },
): string {
  const key = hydrationKey(entry.messageId, entry.swipeId, entry.contentHash);
  config.hydratedMessages[key] = {
    messageId: entry.messageId,
    contentHash: entry.contentHash,
    swipeId: entry.swipeId,
    registryRevision: entry.registryRevision,
    at: entry.at,
  };
  const keys = Object.keys(config.hydratedMessages);
  while (keys.length > MAX_HYDRATED_MESSAGES) {
    const oldest = keys.shift();
    if (oldest) delete config.hydratedMessages[oldest];
  }
  return key;
}

/** True when this exact content variant was already processed. */
export function wasHydrated(
  config: Pick<PrismConfig, 'hydratedMessages'>,
  messageId: unknown,
  swipeId: unknown,
  contentHash: unknown,
): boolean {
  return Boolean(config.hydratedMessages?.[hydrationKey(messageId, swipeId, contentHash)]);
}

/**
 * Applies an override, replacing any record at the same key.
 * Mutates `config`. Returns the storage key used.
 */
export function putOverride(
  config: Pick<PrismConfig, 'overrides'>,
  input: {
    messageId: string;
    swipeId: number;
    contentHash: string;
    segmentKey: string;
    quote: string;
    speakerKey: string | null;
    kind: 'dialogue' | 'thought' | 'ignored';
    updatedAt: number;
  },
): string {
  const key = `${input.messageId}:${Math.max(0, Number(input.swipeId) || 0)}:${input.segmentKey}`;
  config.overrides[key] = {
    messageId: input.messageId,
    swipeId: Math.max(0, Number(input.swipeId) || 0),
    contentHash: input.contentHash,
    segmentKey: input.segmentKey,
    quote: String(input.quote ?? '').slice(0, 1000),
    speakerKey: input.speakerKey,
    kind: input.kind,
    updatedAt: input.updatedAt,
  };
  return key;
}

/** Moves an override to a different swipe id, preserving its payload. */
export function rekeyOverride(
  config: Pick<PrismConfig, 'overrides'>,
  messageId: string,
  fromSwipeId: number,
  toSwipeId: number,
  segmentKey: string,
  updatedAt: number,
): boolean {
  const from = `${messageId}:${Math.max(0, Number(fromSwipeId) || 0)}:${segmentKey}`;
  const to = `${messageId}:${Math.max(0, Number(toSwipeId) || 0)}:${segmentKey}`;
  const existing = config.overrides[from];
  if (!existing || from === to) return false;
  delete config.overrides[from];
  config.overrides[to] = { ...existing, swipeId: Math.max(0, Number(toSwipeId) || 0), updatedAt };
  return true;
}
