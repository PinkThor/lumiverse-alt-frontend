/**
 * Color normalization, paint validation, and deterministic color generation.
 *
 * Ported from Prism `src/backend.ts` (normalizeHex/safePaint/paintSignature/
 * safeChannels/generatedColor*) and `src/frontend.ts` (paintBackground/
 * harmonicColor/rgbHex). Behaviour, including its permissive edge cases, is
 * preserved: e.g. `safePaint` silently clamps angles and downgrades gradients
 * with fewer than two stops to solid instead of throwing.
 */

import { DEFAULT_ANCHOR, DEFAULT_SURFACE } from './constants';

export type PaintMode = 'solid' | 'gradient';

/** A validated paint. `stops[0]` is always present. */
export interface Paint {
  mode: PaintMode;
  stops: [string, ...string[]];
  angle: number;
  anchor: string;
  type?: 'radial';
}

export interface RawPaint {
  mode?: unknown;
  type?: unknown;
  /** Untrusted: every entry is re-normalized, invalid entries dropped. */
  stops?: readonly unknown[] | null;
  angle?: unknown;
  anchor?: unknown;
}

export interface ChannelState {
  enabled: boolean;
  paint: Paint;
}

export interface ThoughtChannelState extends ChannelState {
  linkedToDialogue: boolean;
}

export interface Channels {
  dialogue: ChannelState;
  thought: ThoughtChannelState;
}

export interface RawChannels {
  dialogue?: { enabled?: unknown; paint?: RawPaint | null } | null;
  thought?: { enabled?: unknown; linkedToDialogue?: unknown; paint?: RawPaint | null } | null;
}

/**
 * Accepts `#RGB`, `RGB`, `#RRGGBB`, `RRGGBB` in any case and returns the
 * canonical uppercase 6-digit form. Returns `null` for anything else.
 */
export function normalizeHex(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  const short = raw.match(/^#?([0-9a-f]{3})$/i);
  if (short) {
    const digits = short[1] ?? '';
    return `#${digits.split('').map((c) => c + c).join('').toUpperCase()}`;
  }
  const full = raw.match(/^#?([0-9a-f]{6})$/i);
  return full ? `#${(full[1] ?? '').toUpperCase()}` : null;
}

/** Parses `rgb()`/`rgba()` computed styles. Returns `null` when unparseable. */
export function rgbHex(value: unknown): string | null {
  const direct = normalizeHex(value);
  if (direct) return direct;
  const match = String(value ?? '').match(/^rgba?\(\s*(\d+)\D+(\d+)\D+(\d+)/i);
  if (!match) return null;
  const parts = [match[1], match[2], match[3]] as const;
  return `#${parts
    .map((part) => Math.max(0, Math.min(255, Number(part))).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

/** The solid paint a speaker falls back to when nothing is configured. */
export function defaultPaint(anchor: unknown): Paint {
  const color = normalizeHex(anchor) ?? DEFAULT_ANCHOR;
  return { mode: 'solid', stops: [color], angle: 90, anchor: color };
}

/**
 * Coerces arbitrary stored paint into a valid {@link Paint}.
 *
 * Rules (upstream-identical):
 * - anchor = first valid of `raw.anchor`, `fallbackColor`, `#B58CFF`
 * - stops are normalized, invalid entries dropped, capped at 4
 * - `mode: 'gradient'` is honoured only with >= 2 valid stops, else solid
 * - angle is clamped to 0..360, defaulting to 90
 */
export function safePaint(raw: RawPaint | null | undefined, fallbackColor?: unknown): Paint {
  const anchor =
    normalizeHex(raw?.anchor) ?? normalizeHex(fallbackColor) ?? DEFAULT_ANCHOR;
  const stops = (Array.isArray(raw?.stops) ? raw.stops : [])
    .map((stop) => normalizeHex(stop))
    .filter((stop): stop is string => Boolean(stop))
    .slice(0, 4);
  if (raw?.mode === 'gradient' && stops.length >= 2) {
    const angleValue = Number(raw.angle);
    const angle = Math.max(0, Math.min(360, Number.isFinite(angleValue) ? angleValue : 90));
    const gradientStops = [stops[0] as string, ...stops.slice(1)] as [string, ...string[]];
    return {
      mode: 'gradient',
      stops: gradientStops,
      ...(raw.type === 'radial' ? { type: 'radial' as const } : {}),
      angle,
      anchor,
    };
  }
  const first = stops[0] ?? anchor;
  return { mode: 'solid', stops: [first], angle: 90, anchor };
}

/**
 * Stable signature used to decide whether two paints are "the same" for the
 * legacy thought-link heuristic. Missing `type` normalizes to `'linear'` so a
 * stored linear paint and an untyped paint compare equal.
 */
export function paintSignature(raw: RawPaint | null | undefined, fallbackColor?: unknown): string {
  const paint = safePaint(raw, fallbackColor);
  return JSON.stringify({
    mode: paint.mode,
    stops: paint.stops,
    type: paint.type ?? 'linear',
    angle: paint.angle,
    anchor: paint.anchor,
  });
}

/**
 * Normalizes a channel pair and re-derives the thought link.
 *
 * The dialogue paint anchor is forced to the canonical speaker color, so a
 * drifted anchor can never change a speaker's identity color.
 *
 * @param assumeLegacyThoughtLink migration flag for global schema < 3
 *   (`safeGlobalState`) — old records stored a default-paint thought channel
 *   that was meant to follow dialogue without recording the link.
 */
export function safeChannels(
  raw: RawChannels | null | undefined,
  fallbackColor: unknown,
  assumeLegacyThoughtLink = false,
): Channels {
  const canonical =
    normalizeHex(fallbackColor) ??
    normalizeHex(raw?.dialogue?.paint?.stops?.[0]) ??
    DEFAULT_ANCHOR;

  const dialoguePaint = safePaint(raw?.dialogue?.paint ?? null, canonical);
  dialoguePaint.stops[0] = canonical;
  dialoguePaint.anchor = canonical;
  const dialogue: ChannelState = {
    enabled: raw?.dialogue?.enabled !== false,
    paint: dialoguePaint,
  };

  const storedThoughtPaint = safePaint(raw?.thought?.paint ?? null, canonical);
  storedThoughtPaint.anchor = canonical;
  const rawLink = raw?.thought?.linkedToDialogue;
  const explicitlyLinked = typeof rawLink === 'boolean' ? rawLink : null;
  const matchesDialogue =
    paintSignature(storedThoughtPaint, canonical) === paintSignature(dialogue.paint, canonical);
  const looksLikeLegacyDefault =
    assumeLegacyThoughtLink &&
    paintSignature(storedThoughtPaint, canonical) === paintSignature(defaultPaint(canonical), canonical);
  const linkedToDialogue =
    explicitlyLinked ?? (!raw?.thought?.paint || matchesDialogue || looksLikeLegacyDefault);
  const thoughtPaint = linkedToDialogue
    ? safePaint(dialogue.paint, canonical)
    : storedThoughtPaint;
  thoughtPaint.anchor = canonical;

  return {
    dialogue,
    thought: {
      enabled: raw?.thought?.enabled === true,
      linkedToDialogue,
      paint: thoughtPaint,
    },
  };
}

/** The authoritative color of a binding: dialogue stop 0, then `color`. */
export function bindingRegistryColor(
  binding: { channels?: RawChannels | null; color?: unknown } | null | undefined,
  fallbackColor: unknown = null,
): string | null {
  return (
    normalizeHex(binding?.channels?.dialogue?.paint?.stops?.[0]) ??
    normalizeHex(binding?.color) ??
    normalizeHex(fallbackColor)
  );
}

/**
 * Strict validation used by the Color Bank mutation path. Unlike
 * {@link safeChannels} this throws instead of silently repairing, because a
 * user-initiated edit must not be quietly rewritten.
 */
export function validateColorBankChannels(raw: RawChannels | null | undefined): Channels {
  for (const kind of ['dialogue', 'thought'] as const) {
    const paint = raw?.[kind]?.paint ?? null;
    const stops = paint?.stops;
    const angle = Number(paint?.angle);
    if (
      !paint ||
      !Array.isArray(stops) ||
      stops.length < 1 ||
      stops.length > 3 ||
      stops.some((stop) => !normalizeHex(stop)) ||
      !Number.isFinite(angle) ||
      angle < 0 ||
      angle > 360
    ) {
      throw new Error('Use one to three valid hex colors and an angle from 0 to 360 for each channel.');
    }
  }
  const dialogueStop = raw?.dialogue?.paint?.stops?.[0];
  const anchor = normalizeHex(dialogueStop);
  if (!anchor) {
    throw new Error('Use one to three valid hex colors and an angle from 0 to 360 for each channel.');
  }
  return safeChannels(raw, anchor);
}

/**
 * CSS background value for a paint: a gradient string, or the first stop.
 * Matches upstream formatting exactly (`linear-gradient(90deg,#A,#B)` with no
 * spaces) so snapshots and host CSS agree.
 */
export function paintBackground(raw: RawPaint | null | undefined, fallback = '#777777'): string {
  const paint = safePaint(raw, fallback);
  if (paint.mode === 'gradient' && paint.stops.length >= 2) {
    return paint.type === 'radial'
      ? `radial-gradient(ellipse,${paint.stops.join(',')})`
      : `linear-gradient(${paint.angle}deg,${paint.stops.join(',')})`;
  }
  return paint.stops[0];
}

/** Hue-rotated companion color used for previews. Deterministic. */
export function harmonicColor(value: unknown): string {
  const hex = normalizeHex(value) ?? DEFAULT_ANCHOR;
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const h = d
    ? (max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60
    : 0;
  const hue = (h + 42 + 360) % 360;
  const light = Math.min(0.82, l + 0.07);
  const chroma = (1 - Math.abs(2 * light - 1)) * Math.max(0.48, s);
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - chroma / 2;
  const [rr, gg, bb] =
    hue < 60 ? [chroma, x, 0]
      : hue < 120 ? [x, chroma, 0]
        : hue < 180 ? [0, chroma, x]
          : hue < 240 ? [0, x, chroma]
            : hue < 300 ? [x, 0, chroma]
              : [chroma, 0, x];
  const channel = (n: number | undefined): string =>
    Math.round(((n ?? 0) + m) * 255).toString(16).padStart(2, '0');
  return `#${[channel(rr), channel(gg), channel(bb)].join('').toUpperCase()}`;
}

/** HSL -> uppercase hex. Hue wraps; saturation/lightness are percentages. */
export function hslToHex(hue: number, saturation: number, lightness: number): string {
  const h = ((Number(hue) % 360) + 360) % 360;
  const s = Math.max(0, Math.min(100, Number(saturation))) / 100;
  const l = Math.max(0, Math.min(100, Number(lightness))) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60 ? [c, x, 0]
      : h < 120 ? [x, c, 0]
        : h < 180 ? [0, c, x]
          : h < 240 ? [0, x, c]
            : h < 300 ? [x, 0, c]
              : [c, 0, x];
  const channel = (part: number | undefined): string =>
    Math.round(((part ?? 0) + m) * 255).toString(16).padStart(2, '0');
  return `#${[channel(r), channel(g), channel(b)].join('').toUpperCase()}`;
}

/** WCAG relative luminance of a hex color. */
export function relativeLuminance(hex: unknown): number {
  const value = normalizeHex(hex) ?? '#000000';
  const parts = [1, 3, 5]
    .map((index) => parseInt(value.slice(index, index + 2), 16) / 255)
    .map((part) => (part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return (parts[0] ?? 0) * 0.2126 + (parts[1] ?? 0) * 0.7152 + (parts[2] ?? 0) * 0.0722;
}

/** WCAG contrast ratio between two colors. */
export function contrastRatio(a: unknown, b: unknown): number {
  const bright = Math.max(relativeLuminance(a), relativeLuminance(b));
  const dark = Math.min(relativeLuminance(a), relativeLuminance(b));
  return (bright + 0.05) / (dark + 0.05);
}

/**
 * Picks a hue at fixed saturation, walking lightness away from 67% until the
 * color reaches 4.5:1 against the message surface. Deterministic search order
 * is part of the output: generated colors are stored and must not drift.
 */
export function readableGeneratedColor(hue: number, surfaceColor: unknown = DEFAULT_SURFACE): string {
  const surface = normalizeHex(surfaceColor) ?? DEFAULT_SURFACE;
  let best = hslToHex(hue, 68, 67);
  let bestContrast = contrastRatio(best, surface);
  if (bestContrast >= 4.5) return best;
  for (let distance = 2; distance <= 44; distance += 2) {
    for (const lightness of [67 - distance, 67 + distance]) {
      if (lightness < 24 || lightness > 86) continue;
      const candidate = hslToHex(hue, 68, lightness);
      const ratio = contrastRatio(candidate, surface);
      if (ratio > bestContrast) {
        best = candidate;
        bestContrast = ratio;
      }
      if (ratio >= 4.5) return candidate;
    }
  }
  return best;
}

/** Golden-angle spaced hue from a seed string. */
export function generatedColor(seed: unknown, index = 0, surfaceColor: unknown = DEFAULT_SURFACE): string {
  const hue = (hashStringLike(seed) + Number(index) * 137.508) % 360;
  return readableGeneratedColor(hue, surfaceColor);
}

/** Hue of a hex color in degrees, or `null` for an invalid color. */
export function hexHue(hex: unknown): number | null {
  const value = normalizeHex(hex);
  if (!value) return null;
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map(
    (index) => parseInt(value.slice(index, index + 2), 16) / 255,
  );
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (!delta) return 0;
  const sector =
    max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return (sector * 60 + 360) % 360;
}

/**
 * Generated color for a stable identity, nudged away from hues already in use
 * (>= 34 degrees separation, at most 12 attempts) so new speakers stay
 * distinguishable. Deterministic.
 */
export function generatedColorForIdentity(
  identity: unknown,
  usedColors: readonly unknown[] = [],
  surfaceColor: unknown = DEFAULT_SURFACE,
): string {
  let hue = hashStringLike(identity) % 360;
  const usedHues = usedColors
    .map((color) => hexHue(color))
    .filter((value): value is number => value != null);
  let attempts = 0;
  while (
    usedHues.some((used) => Math.min(Math.abs(used - hue), 360 - Math.abs(used - hue)) < 34) &&
    attempts < 12
  ) {
    hue = (hue + 137.508) % 360;
    attempts += 1;
  }
  return readableGeneratedColor(hue, surfaceColor);
}

/**
 * Local FNV-1a reference.
 *
 * `hash.ts` and `color.ts` are both leaves of the module graph; importing the
 * hash module here would be fine but keeping the arithmetic inline documents
 * that color generation depends on the same numeric contract.
 */
function hashStringLike(value: unknown): number {
  let hash = 2166136261;
  for (const char of String(value ?? '')) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Splits a `Channels` value back into the loosely typed shape `safeChannels` accepts. */
export function channelsToRaw(channels: Channels | null | undefined): RawChannels | null {
  if (!channels) return null;
  return {
    dialogue: { enabled: channels.dialogue.enabled, paint: channels.dialogue.paint },
    thought: {
      enabled: channels.thought.enabled,
      linkedToDialogue: channels.thought.linkedToDialogue,
      paint: channels.thought.paint,
    },
  };
}
