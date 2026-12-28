/**
 * Binding lookup, ownership rules, and library identity keys.
 *
 * These functions answer "which saved speaker is this?" and "may this
 * automatic import replace that saved speaker?". Both answers are part of the
 * compatibility contract: changing an ownership rule retroactively changes
 * which speakers keep their colors.
 */

import { bindingRegistryColor } from './color';
import type { PrismBinding, PrismConfig } from './types';
import { normalizeName, uniqueStrings } from './text';

type BindingLike = PrismBinding;

/**
 * Finds a saved binding by target identity, then canonical name, then alias set.
 *
 * A canonical-name match wins over aliases (so a stale alias cannot shadow a
 * current name). Ambiguity returns `null` rather than picking arbitrarily; that
 * is what makes an unresolvable color stay unpainted instead of misattributed.
 */
export function findBinding(
  config: Pick<PrismConfig, 'bindings'>,
  kind: 'character' | 'persona',
  targetId: unknown,
  name: unknown,
  aliases: readonly unknown[] = [],
): BindingLike | null {
  const bindings = config.bindings || {};
  const directKey = `${kind}:${String(targetId ?? '')}`;
  const direct = bindings[directKey];
  if (direct) return direct;

  const sameKind = Object.values(bindings).filter((binding) => binding.kind === kind);
  const canonical = sameKind.filter((binding) => normalizeName(binding.name) === normalizeName(name));
  if (canonical.length) return canonical.length === 1 ? (canonical[0] as BindingLike) : null;

  const candidates = new Set([name, ...aliases].map(normalizeName).filter(Boolean));
  const matches = sameKind.filter((binding) =>
    [binding.name, ...(binding.aliases || [])]
      .map(normalizeName)
      .some((candidate) => candidates.has(candidate)),
  );
  return matches.length === 1 ? (matches[0] as BindingLike) : null;
}

/** Library identity keys for a scene character, most specific first. */
export function libraryKeysForCharacter(
  character: { characterId?: unknown; entityId?: unknown; name?: unknown } | null | undefined,
): string[] {
  return uniqueStrings([
    character?.characterId ? `character-card:${String(character.characterId)}` : '',
    character?.entityId ? `cortex-character:${String(character.entityId)}` : '',
    character?.name ? `character-name:${normalizeName(character.name)}` : '',
  ]);
}

/** Library identity key for a persona. */
export function libraryKeyForPersona(persona: { id?: unknown; name?: unknown } | null | undefined): string {
  return persona?.id ? `persona:${String(persona.id)}` : `persona-name:${normalizeName(persona?.name)}`;
}

/**
 * Which library keys a binding writes to. A persona only ever owns its own
 * persona key; a character owns every key of the matching scene character.
 */
export function bindingLibraryKeys(
  binding: BindingLike,
  characters: readonly SceneCharacter[],
  persona: { id?: unknown; name?: unknown } | null | undefined,
): string[] {
  if (binding.kind === 'persona') {
    return [libraryKeyForPersona({ id: binding.targetId, name: binding.name })];
  }
  const character = characters.find(
    (item) =>
      String(item.id) === String(binding.targetId) ||
      normalizeName(item.name) === normalizeName(binding.name),
  );
  if (character) return libraryKeysForCharacter(character);
  return uniqueStrings([`character-name:${normalizeName(binding.name)}`]);
}

/** Minimal scene-character shape this module needs. */
export interface SceneCharacter {
  id?: unknown;
  entityId?: unknown;
  characterId?: unknown;
  name?: unknown;
  aliases?: readonly unknown[];
  key?: string;
  status?: string;
  source?: string;
}

/**
 * Precedence when two bindings collapse to one registry row (same kind + name).
 * `pinned` dominates; then explicit user sources beat automatic ones.
 */
export function registryBindingPriority(binding: Pick<BindingLike, 'pinned' | 'source'>): number {
  const sourcePriority: Record<string, number> = {
    manual: 60,
    cortex: 50,
    transcript: 40,
    preset: 30,
    library: 20,
    generated: 10,
  };
  return (binding.pinned === true ? 100 : 0) + (sourcePriority[binding.source] || 0);
}

/**
 * Detects a Cortex character row that is really the active persona under
 * another identity. Older persona saves created such rows; they must not be
 * treated as independent cast members or the roster shows the user twice.
 *
 * Returns the owning persona binding when the match is unambiguous.
 */
export function personaOwnerForCharacter(
  config: Pick<PrismConfig, 'bindings'>,
  character: { kind?: string; name?: unknown; aliases?: readonly unknown[] } | null | undefined,
  persona: { id?: unknown; name?: unknown } | null | undefined = null,
): BindingLike | null {
  if (character?.kind === 'persona') return null;
  const personas: Array<Pick<BindingLike, 'kind' | 'targetId' | 'name' | 'aliases'>> = Object.values(
    config.bindings || {},
  ).filter((binding) => binding.kind === 'persona');
  if (persona && !personas.some((binding) => String(binding.targetId) === String(persona.id))) {
    personas.push({
      kind: 'persona',
      targetId: String(persona.id ?? ''),
      name: String(persona.name ?? ''),
      aliases: [],
    });
  }
  const names = (value: { name?: unknown; aliases?: readonly unknown[] }): string[] =>
    uniqueStrings([value.name, ...(value.aliases || [])])
      .map(normalizeName)
      .filter(Boolean);
  const ownNames = names(character || {});
  const exact = personas.filter((binding) => names(binding).some((name) => ownNames.includes(name)));
  if (exact.length) return exact.length === 1 ? (exact[0] as BindingLike) : null;
  const shortName = normalizeName(character?.name);
  if (shortName.length < 3) return null;
  const contains = (name: string): boolean => name !== shortName && ` ${name} `.includes(` ${shortName} `);
  const matches = personas.filter((binding) => names(binding).some(contains));
  if (matches.length !== 1) return null;
  const match = matches[0] as BindingLike;
  const otherCharacter = Object.values(config.bindings || {}).some(
    (binding) =>
      binding.kind !== 'persona' &&
      binding !== (character as unknown) &&
      normalizeName(binding.name) !== shortName &&
      names(binding).some(contains) &&
      !names(match).includes(normalizeName(binding.name)),
  );
  return otherCharacter ? null : match;
}

/**
 * Whether an automatic registry source may overwrite a saved binding.
 * Manual and pinned-color sources are never replaced.
 */
export function cortexMayReplace(
  binding: Pick<BindingLike, 'source'> | null | undefined,
  repairMode: boolean,
): boolean {
  if (!binding) return true;
  if (binding.source === 'manual') return false;
  return repairMode && ['generated', 'library', 'transcript', 'preset', 'cortex'].includes(binding.source);
}

/**
 * Transcript-scan ownership: does any binding still claim this color?
 * Used to keep legacy-tag recoloring from stealing an in-use color.
 */
export function colorOwners(
  config: Pick<PrismConfig, 'bindings'>,
  color: unknown,
  kind?: 'character' | 'persona',
): BindingLike[] {
  return Object.values(config.bindings || {}).filter(
    (binding) => (!kind || binding.kind === kind) && bindingRegistryColor(binding) === color,
  );
}
