/**
 * LumiversePrismCore — host-independent Prism dialogue-coloring core.
 *
 * A deterministic, model-free port of the Prism extension's ownership, identity,
 * registry, segmentation, and rendering rules. It has no DOM, no React, no
 * Lumiverse runtime, no Spindle host, and performs no network or model calls.
 *
 * Typical host loop:
 *
 * ```ts
 * const global = safeGlobalState(await readGlobal());
 * const config = safeConfig(await readChat(), { preferredEngine: global.preferences.preferredEngine });
 * const registry = compileRegistry(config, activePersona, pendingReviewGroups(config).length);
 * const instruction = registryInstruction(config, registry);   // inject as a system prompt
 * // ... host generates a reply ...
 * const tags = extractPortableColorTags(reply);
 * const plan = buildRenderPlan({ ... });                        // apply spans, or render to HTML
 * ```
 *
 * Compatibility guarantees are listed in README.md; the storage keys in
 * `constants.ts` are frozen.
 */

export * from './constants';
export * from './types';
export * from './hash';
export * from './color';
export * from './text';
export * from './schema';
export * from './bindings';
export * from './registry';
export * from './markup';
export * from './segments';
export * from './render';
export * from './cortex';
export * from './export';
export * from './prompt';
export * from './bake';
export * from './recovery';
export * from './hydrate';
export * from './library';
