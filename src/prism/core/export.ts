/**
 * Registry JSON export/import.
 *
 * The exported document is a user-facing interchange format: people paste it
 * between chats and machines. Its shape is therefore frozen:
 *
 * ```json
 * {
 *   "format": "prism-registry",
 *   "version": 1,
 *   "exportedAt": "2026-01-01T00:00:00.000Z",
 *   "entries": [
 *     { "speakerUid": "…", "kind": "character", "name": "Ada",
 *       "aliases": [], "color": "#112233", "channels": { … } }
 *   ]
 * }
 * ```
 *
 * `exportedAt` is injected so export stays pure and deterministic under test.
 */

import {
  MAX_ALIASES_PER_CHARACTER,
  MAX_ALIAS_LENGTH,
  MAX_NAME_LENGTH,
  MAX_REGISTRY_CHARACTERS,
  REGISTRY_EXPORT_FORMAT,
  REGISTRY_EXPORT_VERSION,
} from './constants';
import { bindingRegistryColor, channelsToRaw, normalizeHex, safeChannels, type Channels } from './color';
import { hashString } from './hash';
import type { CompiledRegistry } from './registry';
import { cleanSceneName, normalizeAliases, normalizeName, promptField, uniqueStrings } from './text';
import type { PrismBinding, PrismConfig } from './types';

export interface RegistryExportEntry {
  speakerUid: string;
  kind: 'character' | 'persona';
  name: string;
  aliases: string[];
  color: string;
  channels: ReturnType<typeof channelsToRaw>;
}

export interface RegistryExportDocument {
  format: typeof REGISTRY_EXPORT_FORMAT;
  version: typeof REGISTRY_EXPORT_VERSION;
  exportedAt: string;
  entries: RegistryExportEntry[];
}

/**
 * Serializes the compiled registry.
 *
 * Channels come from the *live binding* when one matches by `speakerUid`, so a
 * gradient or unlinked thought channel survives the round-trip; a registry row
 * alone only carries a solid color.
 */
export function exportRegistryJson(
  config: Pick<PrismConfig, 'bindings'>,
  registry: CompiledRegistry,
  exportedAt: string = new Date(0).toISOString(),
): string {
  const document: RegistryExportDocument = {
    format: REGISTRY_EXPORT_FORMAT,
    version: REGISTRY_EXPORT_VERSION,
    exportedAt,
    entries: (registry.entries || []).map((entry) => {
      const binding =
        Object.values(config.bindings || {}).find((candidate) => candidate.speakerUid === entry.speakerUid) ||
        null;
      return {
        speakerUid: entry.speakerUid,
        kind: entry.kind,
        name: entry.name,
        aliases: [...entry.aliases],
        color: entry.color,
        channels: channelsToRaw(
          binding ? safeChannels(binding.channels, bindingRegistryColor(binding)) : safeChannels(null, entry.color),
        ),
      };
    }),
  };
  return JSON.stringify(document, null, 2);
}

/** Parses an exported document, tolerating a bare array of entries. */
export function parseRegistryExport(text: unknown): RegistryExportDocument | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(text ?? ''));
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) {
    return {
      format: REGISTRY_EXPORT_FORMAT,
      version: REGISTRY_EXPORT_VERSION,
      exportedAt: '',
      entries: parsed as RegistryExportEntry[],
    };
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const source = parsed as Partial<RegistryExportDocument>;
  if (!Array.isArray(source.entries)) return null;
  return {
    format: REGISTRY_EXPORT_FORMAT,
    version: REGISTRY_EXPORT_VERSION,
    exportedAt: typeof source.exportedAt === 'string' ? source.exportedAt : '',
    entries: source.entries,
  };
}

/** A binding produced by import, plus which library key it used. */
export interface ImportedEntry {
  key: string;
  binding: PrismBinding;
}

export interface ImportConflict {
  name: string;
  color: string;
  owner: string;
}

export interface ImportResult {
  bindings: Record<string, PrismBinding>;
  manualCharacters: PrismConfig['manualCharacters'];
  hiddenCharacters: Record<string, true>;
  imported: number;
  conflicts: ImportConflict[];
}

/**
 * Imports registry entries into a config.
 *
 * Behaviour preserved from upstream `importRegistry`:
 * - names pass `cleanSceneName(promptField(...))` and aliases are capped
 * - an entry whose color is already owned by a *different* speaker is a
 *   conflict and is skipped, reported back with the owner's name
 * - the old color is pushed onto `previousColors` (capped at 8, never the new
 *   color) so legacy tag normalization can still follow the change
 * - entries are merged into an existing binding when one matches by
 *   `speakerUid`, then canonical name + aliases, and are marked manual/pinned
 * - a duplicate name is un-hidden, because the user just re-declared it
 *
 * @param config mutated copy target semantics: this function does NOT mutate
 *   `config`; callers assign the returned maps. `conflictMessage` is returned
 *   instead of thrown so the host can surface its own error UI.
 */
export function importRegistryEntries(
  config: Pick<PrismConfig, 'bindings' | 'manualCharacters' | 'hiddenCharacters'>,
  entries: readonly unknown[],
): ImportResult {
  const result: ImportResult = {
    bindings: { ...config.bindings },
    manualCharacters: { ...config.manualCharacters },
    hiddenCharacters: { ...config.hiddenCharacters },
    imported: 0,
    conflicts: [],
  };
  const limited = (Array.isArray(entries) ? entries : []).slice(0, MAX_REGISTRY_CHARACTERS);

  for (const raw of limited) {
    if (!raw || typeof raw !== 'object') continue;
    const source = raw as Record<string, unknown>;
    const name = cleanSceneName(promptField(source.name, MAX_NAME_LENGTH));
    const color = normalizeHex(source.color);
    if (!name || !color) continue;
    const kind: 'character' | 'persona' = source.kind === 'persona' ? 'persona' : 'character';
    const aliases = normalizeAliases(
      uniqueStrings(source.aliases as unknown[]).map((alias) =>
        cleanSceneName(promptField(alias, MAX_ALIAS_LENGTH)),
      ),
      name,
      MAX_ALIASES_PER_CHARACTER,
    );
    const requestedUid = /^prism-speaker-[a-z0-9_-]{1,100}$/i.test(String(source.speakerUid ?? ''))
      ? String(source.speakerUid)
      : '';

    const existing =
      Object.values(result.bindings).find(
        (binding) => requestedUid && binding.speakerUid === requestedUid,
      ) || findByName(result.bindings, kind, name, aliases);

    const collision = Object.values(result.bindings).find(
      (binding) => binding !== existing && bindingRegistryColor(binding) === color,
    );
    if (collision) {
      result.conflicts.push({ name, color, owner: collision.name });
      continue;
    }

    const targetId = String(
      existing?.targetId ||
        (kind === 'persona'
          ? `persona-import:${hashString(normalizeName(name)).toString(36)}`
          : `manual:${hashString(normalizeName(name)).toString(36)}`),
    );
    const channels = safeChannels(
      (source.channels as never) ?? (existing ? (existing.channels as never) : null),
      color,
    );
    channels.dialogue.paint.stops[0] = color;
    channels.dialogue.paint.anchor = color;
    channels.thought.paint.anchor = color;
    if (channels.thought.linkedToDialogue) {
      channels.thought.paint = { ...channels.dialogue.paint, stops: [...channels.dialogue.paint.stops] };
    }
    const previousColors = uniqueStrings([
      ...((existing?.previousColors as string[]) || []),
      ...(existing?.color && existing.color !== color ? [existing.color] : []),
    ])
      .map(normalizeHex)
      .filter((value): value is string => Boolean(value))
      .filter((value) => value !== color)
      .slice(-8);

    const next: PrismBinding = {
      ...(existing || {}),
      kind,
      targetId,
      name,
      aliases,
      color,
      channels,
      speakerUid:
        existing?.speakerUid ||
        requestedUid ||
        `prism-speaker-${hashString(`${kind}:${normalizeName(name)}`).toString(36)}`,
      previousColors,
      source: 'manual',
      pinned: true,
      colorBankLocal: existing?.colorBankLocal ?? false,
      legacyRefs: uniqueStrings([...(existing?.legacyRefs || []), targetId]),
    };

    const oldKey = Object.entries(result.bindings).find(([, binding]) => binding === existing)?.[0];
    if (oldKey) delete result.bindings[oldKey];
    const key = oldKey || `${kind}:${targetId}`;
    result.bindings[key] = next;
    if (kind === 'character') {
      result.manualCharacters[targetId] = { id: targetId, name, aliases, source: 'manual-roster' };
    }
    delete result.hiddenCharacters[normalizeName(name)];
    result.imported += 1;
  }
  return result;
}

/** Message upstream throws when every entry collided. */
export function importConflictMessage(conflicts: number): string {
  return `Every import entry conflicted with an existing registry color. Resolve ${conflicts} collision${
    conflicts === 1 ? '' : 's'
  } first.`;
}

/** Canonical-then-alias lookup, matching `findBinding` without importing it. */
function findByName(
  bindings: Record<string, PrismBinding>,
  kind: 'character' | 'persona',
  name: string,
  aliases: readonly string[],
): PrismBinding | null {
  const sameKind = Object.values(bindings).filter((binding) => binding.kind === kind);
  const canonical = sameKind.filter((binding) => normalizeName(binding.name) === normalizeName(name));
  if (canonical.length) return canonical.length === 1 ? (canonical[0] as PrismBinding) : null;
  const candidates = new Set([name, ...aliases].map(normalizeName).filter(Boolean));
  const matches = sameKind.filter((binding) =>
    [binding.name, ...(binding.aliases || [])].map(normalizeName).some((value) => candidates.has(value)),
  );
  return matches.length === 1 ? (matches[0] as PrismBinding) : null;
}

/** Convenience wrapper returning export text straight from config. */
export function exportRegistryFromConfig(
  config: PrismConfig,
  registry: CompiledRegistry,
  exportedAt?: string,
): string {
  return exportRegistryJson(config, registry, exportedAt);
}

export type { Channels };
