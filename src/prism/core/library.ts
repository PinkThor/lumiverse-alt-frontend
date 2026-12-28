/**
 * Color library ("Color Bank") scoping, seeding, and duplicate detection.
 *
 * The library is operator-scoped and shared across chats; chat bindings are
 * local. Keeping them in sync is where Prism's most subtle rules live:
 *
 * - a chat save propagates to the library only for *stable* identities
 *   (persona, Cortex entity, card cast, or a pinned manual entry)
 * - a library key the user explicitly managed or deleted wins permanently; it is
 *   recorded in `colorBankManagedKeys` and never re-seeded
 * - deleting a chat color writes an exclusion (`colorBankExcludedNames`) so
 *   imports cannot resurrect it, but a roster save clears that exclusion
 *
 * All functions are pure except the ones documented as mutating.
 */

import { normalizeHex, safeChannels } from './color';
import { bindingRegistryColor } from './color';
import {
  bindingLibraryKeys,
  findBinding,
  libraryKeyForPersona,
  libraryKeysForCharacter,
  type SceneCharacter,
} from './bindings';
import { matchSceneCharacter } from './registry';
import { normalizeName, uniqueStrings } from './text';
import type { LibraryEntry, PrismBinding, PrismConfig, PrismGlobalState } from './types';

/** One row of the Color Bank UI. `scope: 'library'` rows may group several keys. */
export interface ColorBankEntry {
  key: string;
  keys: string[];
  scope: 'library' | 'chat';
  kind: 'character' | 'persona';
  name: string;
  color: string;
  channels: LibraryEntry['channels'];
  aliases: string[];
  source: string;
  pinned: boolean;
  updatedAt?: number;
}

/**
 * True when automatic imports are blocked for this name in this chat.
 * Set when the user deletes a chat color; cleared by an explicit roster save.
 */
export function colorBankExcluded(
  config: Pick<PrismConfig, 'colorBankExcludedNames'>,
  kind: 'character' | 'persona',
  name: unknown,
): boolean {
  return config.colorBankExcludedNames?.includes(`${kind}:${normalizeName(name)}`) === true;
}

/** Adds an exclusion. Mutates `config`. */
export function excludeFromColorBank(
  config: PrismConfig,
  kind: 'character' | 'persona',
  name: unknown,
): void {
  const key = `${kind}:${normalizeName(name)}`;
  config.colorBankExcludedNames = uniqueStrings([...(config.colorBankExcludedNames || []), key]);
}

/** Removes an exclusion. Mutates `config`. */
export function clearColorBankExclusion(
  config: PrismConfig,
  kind: 'character' | 'persona',
  name: unknown,
): void {
  const key = `${kind}:${normalizeName(name)}`;
  config.colorBankExcludedNames = (config.colorBankExcludedNames || []).filter((entry) => entry !== key);
}

/**
 * Lists every library and chat entry.
 *
 * Library rows are grouped by (kind, name, color, channels, aliases, source,
 * pinned); the group keeps the first key as `key` and every key in `keys`, which
 * is how the UI shows one entry with several storage identities.
 */
export function colorBankEntries(
  config: Pick<PrismConfig, 'bindings'>,
  globalState: Pick<PrismGlobalState, 'library'>,
): ColorBankEntry[] {
  const groups = new Map<string, ColorBankEntry>();
  for (const [key, entry] of Object.entries(globalState.library)) {
    const kind: 'character' | 'persona' = key.startsWith('persona') ? 'persona' : 'character';
    const signature = JSON.stringify([
      kind,
      entry.name,
      entry.color,
      entry.channels,
      entry.aliases,
      entry.source,
      entry.pinned,
    ]);
    const existing = groups.get(signature);
    if (existing) existing.keys.push(key);
    else {
      groups.set(signature, {
        ...entry,
        kind,
        scope: 'library',
        key,
        keys: [key],
      });
    }
  }
  const chat = Object.entries(config.bindings).map(([key, entry]) => ({
    ...entry,
    scope: 'chat' as const,
    key,
    keys: [key],
  }));
  return [...groups.values(), ...chat];
}

/** Duplicate groups: same kind + normalized name in the library. */
export interface DuplicateGroup {
  id: string;
  name: string;
  kind: 'character' | 'persona';
  entries: ColorBankEntry[];
}

export function colorBankDuplicateGroups(entries: readonly ColorBankEntry[]): DuplicateGroup[] {
  const groups = new Map<string, DuplicateGroup>();
  for (const entry of entries) {
    if (entry.scope !== 'library' || !normalizeName(entry.name)) continue;
    const id = JSON.stringify([entry.kind, normalizeName(entry.name)]);
    let group = groups.get(id);
    if (!group) {
      group = { id, name: entry.name, kind: entry.kind, entries: [] };
      groups.set(id, group);
    }
    group.entries.push(entry);
  }
  return [...groups.values()].filter((group) => group.entries.length > 1);
}

/**
 * Writes a binding's paint into the library for every stable identity key.
 *
 * Skips: colorless bindings, chat-local bindings (`colorBankLocal`), identities
 * that are not stable, and keys the user has managed/deleted. Mutates
 * `globalState`; returns whether anything was written.
 */
export function syncBindingsToLibrary(
  config: Pick<PrismConfig, 'bindings'>,
  characters: readonly SceneCharacter[],
  persona: { id?: unknown; name?: unknown } | null,
  globalState: PrismGlobalState,
  now = Date.now(),
): boolean {
  let changed = false;
  for (const binding of Object.values(config.bindings)) {
    const color = bindingRegistryColor(binding);
    if (!color || binding.colorBankLocal === true) continue;
    const character =
      binding.kind === 'character'
        ? characters.find(
            (item) =>
              String(item.id) === String(binding.targetId) ||
              normalizeName(item.name) === normalizeName(binding.name),
          )
        : null;
    const stableIdentity =
      binding.kind === 'persona' ||
      Boolean(character?.characterId || character?.entityId) ||
      binding.source === 'cortex' ||
      (binding.source === 'manual' && binding.pinned === true);
    if (!stableIdentity) continue;
    const libraryKeys = bindingLibraryKeys(binding, characters, persona);
    if (libraryKeys.some((key) => globalState.colorBankManagedKeys?.includes(key))) continue;
    const base = libraryKeys.map((key) => globalState.library[key]).find(Boolean);
    for (const key of libraryKeys) {
      const prior = globalState.library[key];
      const next: LibraryEntry = {
        color,
        channels: safeChannels(binding.channels, color),
        aliases: uniqueStrings(binding.aliases),
        name: binding.name,
        source: binding.source as LibraryEntry['source'],
        pinned: binding.pinned !== false,
        updatedAt: now,
      };
      if (!prior) {
        globalState.library[key] = base ? { ...base } : next;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Seeds missing chat bindings from the library.
 *
 * Two lookups per character: a direct identity key, then a unique name match
 * across the whole library. A name match is skipped when it would apply to more
 * than one character in the scene, which is why two "Kaminari" siblings do not
 * both inherit a banked color.
 *
 * Mutates `config`; returns how many bindings were created.
 */
export function seedBindingsFromLibrary(
  config: PrismConfig,
  characters: readonly SceneCharacter[],
  persona: { id?: unknown; name?: unknown } | null,
  globalState: PrismGlobalState,
): number {
  let seeded = 0;
  let savedEntries: ColorBankEntry[] | undefined;
  for (const character of characters) {
    if (
      colorBankExcluded(config, 'character', character.name) ||
      findBinding(config, 'character', character.id, character.name, character.aliases)
    ) {
      continue;
    }
    const direct = libraryKeysForCharacter(character)
      .map((key) => globalState.library[key])
      .find(Boolean);
    savedEntries ??= colorBankEntries({ bindings: {} }, globalState);
    const named = direct
      ? null
      : matchSceneCharacter(
          savedEntries
            .filter((entry) => entry.kind === 'character')
            .map((entry) => ({ id: entry.key, name: entry.name, aliases: entry.aliases })),
          character.name,
        );
    const entry = direct ?? (named ? savedEntries.find((item) => item.key === named.id) : null);
    if (!entry?.color) continue;
    if (!direct && named) {
      const otherClaim = characters.some(
        (other) =>
          other !== character &&
          (matchSceneCharacter([{ id: 'entry', name: entry.name, aliases: entry.aliases }], other.name) !== null),
      );
      if (otherClaim) continue;
    }
    const targetId = String(character.entityId || character.characterId || character.id);
    const name = direct ? String(character.name) : entry.name;
    config.bindings[`character:${targetId}`] = {
      kind: 'character',
      targetId,
      name,
      aliases: uniqueStrings([
        ...(character.aliases || []),
        ...(entry.aliases || []),
        character.name,
      ]).filter((alias) => normalizeName(alias) !== normalizeName(name)),
      color: entry.color,
      channels: safeChannels(entry.channels, entry.color),
      previousColors: [],
      source: entry.source === 'generated' ? 'generated' : 'library',
      pinned: entry.pinned !== false,
      colorBankLocal: !direct,
      speakerUid: '',
      legacyRefs: [],
    };
    seeded += 1;
  }
  if (
    persona &&
    !colorBankExcluded(config, 'persona', persona.name) &&
    !findBinding(config, 'persona', persona.id, persona.name, [])
  ) {
    const entry = globalState.library[libraryKeyForPersona(persona)];
    if (entry?.color) {
      const targetId = String(persona.id);
      config.bindings[`persona:${targetId}`] = {
        kind: 'persona',
        targetId,
        name: String(persona.name),
        aliases: uniqueStrings(entry.aliases),
        color: entry.color,
        channels: safeChannels(entry.channels, entry.color),
        previousColors: [],
        source: entry.source === 'generated' ? 'generated' : 'library',
        pinned: entry.pinned !== false,
        colorBankLocal: false,
        speakerUid: '',
        legacyRefs: [],
      };
      seeded += 1;
    }
  }
  return seeded;
}

/**
 * Validates a Color Bank mutation against the row the user saw.
 *
 * `expected` is the serialized entry the UI displayed; a mismatch means another
 * tab (or an automatic sync) changed the row, so the write is refused with a
 * message rather than applied to unexpected data.
 */
export function assertColorBankEntryCurrent(
  expected: unknown,
  actual: ColorBankEntry | undefined,
): void {
  if (!actual || JSON.stringify(actual) !== String(expected)) {
    throw new Error('A Color Bank entry changed. Refresh the view and try again. Nothing was changed.');
  }
}

/** Marks library keys as user-managed so sync stops touching them. Mutates. */
export function manageColorBankKeys(globalState: PrismGlobalState, keys: readonly string[]): void {
  globalState.colorBankManagedKeys = uniqueStrings([...(globalState.colorBankManagedKeys || []), ...keys]);
}

/** Removes a library entry and manages its keys. Mutates. */
export function deleteLibraryEntry(globalState: PrismGlobalState, keys: readonly string[]): boolean {
  let removed = false;
  for (const key of keys) {
    if (key in globalState.library) {
      delete globalState.library[key];
      removed = true;
    }
  }
  manageColorBankKeys(globalState, keys);
  return removed;
}

/** Deletes a chat binding and excludes the name from automatic imports. Mutates. */
export function deleteChatBinding(config: PrismConfig, key: string): boolean {
  const binding: PrismBinding | undefined = config.bindings[key];
  if (!binding) return false;
  delete config.bindings[key];
  excludeFromColorBank(config, binding.kind, binding.name);
  return true;
}

/**
 * Merges duplicate library versions onto one preserved version.
 *
 * The surviving key list is the union of every key in the group, and each key's
 * entry is replaced by the preserved paint — so a future chat that resolves any
 * of those identities receives the chosen version. Mutates; returns keys written.
 */
export function consolidateLibraryGroup(
  globalState: PrismGlobalState,
  group: DuplicateGroup,
  keepKey: string,
  now = Date.now(),
): string[] {
  const preserved = group.entries.find((entry) => entry.key === keepKey);
  if (!preserved) throw new Error('Choose the library versions to preserve.');
  const keys = uniqueStrings(group.entries.flatMap((entry) => entry.keys));
  const aliases = uniqueStrings(group.entries.flatMap((entry) => entry.aliases));
  for (const key of keys) {
    globalState.library[key] = {
      color: normalizeHex(preserved.color) ?? preserved.color,
      channels: safeChannels(preserved.channels, preserved.color),
      aliases,
      name: preserved.name,
      source: preserved.source as LibraryEntry['source'],
      pinned: true,
      updatedAt: now,
    };
  }
  manageColorBankKeys(globalState, keys);
  return keys;
}
