/**
 * Deterministic hashing.
 *
 * This is the FNV-1a 32-bit variant Prism uses for speaker UIDs, registry
 * revisions, segment keys, and content hashes. It must not change: stored
 * configs contain UIDs and hashes produced by exactly this function, and a
 * different hash would orphan every saved override and speaker identity.
 */

/**
 * FNV-1a 32-bit over UTF-16 code points, returned as an unsigned integer.
 *
 * `hashString` upstream returns this number; `hashText` returns its base-36
 * form. Both names are kept so call sites stay recognisable.
 */
export function hashString(value: unknown): number {
  let hash = 2166136261;
  for (const char of String(value ?? '')) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Base-36 string form of {@link hashString}. Used for segment keys/hashes. */
export function hashText(value: unknown): string {
  return hashString(value).toString(36);
}

/**
 * Registry revision: 8 lowercase hex characters derived from the sorted
 * `speakerUid|kind|name|color|aliases...` rows.
 *
 * @param rows already rendered rows; sorting happens here so call order never
 *   affects the revision.
 */
export function revisionHash(rows: readonly string[]): string {
  const source = [...rows].sort().join('\n');
  return hashString(source).toString(16).padStart(8, '0');
}
