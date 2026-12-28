/**
 * Message content -> PrismCore render plan -> adapter model.
 *
 * This is the only module that talks to the vendored PrismCore, and it does so
 * as a pure function: content, config, registry and preferences in; a
 * {@link DialogueRenderModel} out. No clock, no storage, no DOM, no network.
 *
 * Offsets are expressed in *visible* text — the message as the reader sees it,
 * with markdown emphasis markers and markup stripped. `visibleSourceProjection`
 * is the same projection PrismCore's locator uses, so a stored override that
 * was recorded against the extension's DOM text finds the same characters here.
 */

import {
  buildRenderPlan,
  channelsForCandidate,
  contentHashOf,
  joinBlocks,
  normalizeHex,
  safeChannels,
  segmentMessage,
  visibleSourceProjection,
  type Attribution,
  type AttributionCandidate,
  type CompiledRegistry,
  type PrismConfig,
  type PrismGlobalState,
  type PrismRenderPlan,
  type QuoteSegment,
  type TextBlock,
} from './core/index'
import { fromPrismPlan, type DialogueRenderModel } from './adapter'

/** A `<font>`/span/bbcode color carrier found in the raw content. */
export interface ColorCarrier {
  start: number
  end: number
  color: string
  source: 'font' | 'inline-style' | 'bbcode'
}

/**
 * Splits visible text into paragraph blocks.
 *
 * Blocks matter twice: `paragraph-continuity` attribution is scoped to a block,
 * and PrismCore reports offsets into the block list it was given, so the block
 * boundaries here must be the ones the renderer's paragraphs use.
 */
export function blocksFromVisible(visible: string): TextBlock[] {
  const blocks: TextBlock[] = []
  const parts = String(visible ?? '').split(/\n{2,}/)
  let blockId = 0
  for (const part of parts) {
    if (!part.trim()) continue
    blocks.push({ blockId, text: part })
    blockId += 1
  }
  if (!blocks.length) blocks.push({ blockId: 0, text: '' })
  return blocks
}

/**
 * Maps a visible-text offset back to the source offset it came from.
 *
 * This is the piece a post-render painter cannot have: `visibleSourceProjection`
 * already recorded, for every visible character, the span of raw source that
 * produced it. Markdown emphasis markers and markup are simply absent from the
 * map, which is exactly right — a marker inserted before the source offset of
 * the visible character it annotates lands in the rendered output beside that
 * character, inside or across whatever tags the markdown produced.
 */
export interface VisibleIndex {
  text: string
  /** Source range per visible character. */
  map: Array<{ start: number; end: number }>
}

/** Projects a message to visible text plus the source index it maps onto. */
export function visibleIndex(content: string): VisibleIndex {
  const projection = visibleSourceProjection(content, true)
  return { text: projection.text, map: projection.map }
}

/**
 * Source offset for a visible boundary.
 *
 * Offset 0 is *not* simply source 0: the first visible character may begin
 * after markdown markers (`*italic*`, `**bold**`). Using the map for every
 * position keeps a marker from being inserted between a delimiter and its text,
 * which would break the emphasis it was supposed to paint inside of.
 */
export function sourceOffsetFor(index: VisibleIndex, visibleOffset: number, sourceLength: number): number {
  if (visibleOffset >= index.map.length) return sourceLength
  const first = index.map[Math.max(0, visibleOffset)]
  return first ? first.start : sourceLength
}

/**
 * Source offset where a *closing* marker for a visible range belongs.
 *
 * The end of the last covered character, not the start of the next one. The
 * difference matters at a markdown boundary: a quote ending at the last word of
 * `*text*` must close before the trailing `*`, or the delimiter ends up inside
 * the span and the emphasis stops rendering.
 */
export function sourceEndOffsetFor(index: VisibleIndex, visibleOffset: number, sourceLength: number): number {
  if (visibleOffset <= 0) return 0
  if (visibleOffset >= index.map.length) {
    const last = index.map[index.map.length - 1]
    return last ? last.end : sourceLength
  }
  const previous = index.map[visibleOffset - 1]
  return previous ? previous.end : sourceLength
}

/**
 * Translates a quote offset reported by PrismCore into visible text space.
 *
 * PrismCore joins its blocks with blank lines, so its offsets are relative to
 * that joined string. Walking the blocks in order recovers the offset into the
 * original visible text without assuming the separators were identical.
 */
export function joinedToVisibleOffset(
  blocks: readonly TextBlock[],
  visible: string,
  joinedOffset: number,
): number {
  const joined = joinBlocks(blocks)
  let cursor = 0
  for (const span of joined.spans) {
    const block = blocks.find((entry) => entry.blockId === span.blockId)
    if (!block) continue
    if (joinedOffset >= span.start && joinedOffset <= span.end) {
      const visibleStart = visible.indexOf(block.text, cursor)
      const base = visibleStart >= 0 ? visibleStart : cursor
      return base + (joinedOffset - span.start)
    }
    const found = visible.indexOf(block.text, cursor)
    cursor = (found >= 0 ? found : cursor) + block.text.length
  }
  return joinedOffset
}

/** Carriers found in raw content, used as tooltips and existing-color evidence. */
export function colorCarriers(content: string): ColorCarrier[] {
  const found: ColorCarrier[] = []
  const text = String(content ?? '')
  const patterns: Array<{ source: ColorCarrier['source']; pattern: RegExp }> = [
    {
      source: 'font',
      pattern: /<font\b[^>]*\bcolor\s*=\s*["']?(#[0-9a-f]{3,6})["']?[^>]*>([\s\S]*?)<\/font>/gi,
    },
    {
      source: 'inline-style',
      pattern: /<span\b[^>]*\bstyle\s*=\s*["'][^"']*\bcolor\s*:\s*(#[0-9a-f]{3,6})[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi,
    },
    { source: 'bbcode', pattern: /\[color\s*=\s*["']?(#[0-9a-f]{3,6})["']?\]/gi },
  ]
  for (const { source, pattern } of patterns) {
    for (const match of text.matchAll(pattern)) {
      const color = normalizeHex(match[1])
      if (!color) continue
      const start = match.index ?? 0
      found.push({ start, end: start + match[0].length, color, source })
    }
  }
  return found.sort((left, right) => left.start - right.start)
}

function candidateList(
  config: PrismConfig,
  registry: CompiledRegistry,
  sceneNames: readonly string[],
  persona: { id?: string; name?: string } | null,
): AttributionCandidate[] {
  const byKey = new Map<string, AttributionCandidate>()
  for (const entry of registry.entries) {
    const key = `${entry.kind}:${entry.speakerUid}`
    byKey.set(key, {
      key,
      name: entry.name,
      names: [entry.name, ...entry.aliases].map((name) => name.toLowerCase()),
      paintable: true,
      primary: entry.kind === 'persona',
      color: entry.color,
    })
  }
  // Scene characters with no color still take part so the renderer can report
  // them as "identified, no color" instead of silently dropping the segment.
  for (const name of sceneNames) {
    const trimmed = String(name ?? '').trim()
    if (!trimmed) continue
    const lower = trimmed.toLowerCase()
    if ([...byKey.values()].some((candidate) => candidate.name.toLowerCase() === lower)) continue
    byKey.set(`scene:${lower}`, {
      key: `scene:${lower}`,
      name: trimmed,
      names: [lower],
      paintable: false,
    })
  }
  if (persona?.name && config.personaInCast === true) {
    const key = `persona:${persona.id ?? persona.name}`
    if (!byKey.has(key)) {
      byKey.set(key, { key, name: persona.name, names: [persona.name.toLowerCase()], paintable: false, primary: true })
    }
  }
  return [...byKey.values()]
}

/** Channels for a resolved candidate key, or null when the speaker has none. */
export function channelsForKey(config: PrismConfig, key: string | null) {
  if (!key) return null
  const separator = key.indexOf(':')
  const kind = separator < 0 ? key : key.slice(0, separator)
  const target = separator < 0 ? '' : key.slice(separator + 1)
  if (kind === 'scene') return null
  if (kind === 'persona') {
    const binding = Object.values(config.bindings).find(
      (entry) => entry.kind === 'persona' && (entry.speakerUid === target || entry.targetId === target || entry.name === target),
    )
    return binding ? safeChannels(binding.channels, binding.color) : null
  }
  const binding = Object.values(config.bindings).find(
    (entry) => entry.kind === 'character' && entry.speakerUid === target,
  )
  return binding ? channelsForCandidate(binding) : null
}

/** Everything the host must resolve before planning; all data, no callbacks. */
export interface PrismPlanInput {
  messageId: string
  swipeId: number
  isUser: boolean
  content: string
  config: PrismConfig
  registry: CompiledRegistry
  preferences: PrismGlobalState['preferences']
  sceneNames: readonly string[]
  persona: { id?: string; name?: string } | null
  messageAuthorName?: string | null
}

/** Override map keyed the way PrismCore looks it up. */
function overrideMap(config: PrismConfig, messageId: string, swipeId: number) {
  const out: Record<
    string,
    { contentHash: string; segmentKey: string; speakerKey: string | null; kind: 'dialogue' | 'thought' | 'ignored' }
  > = {}
  for (const override of Object.values(config.overrides)) {
    if (override.messageId !== messageId || override.swipeId !== swipeId) continue
    out[`${override.messageId}:${override.swipeId}:${override.segmentKey}`] = {
      contentHash: override.contentHash,
      segmentKey: override.segmentKey,
      speakerKey: override.speakerKey,
      kind: override.kind,
    }
  }
  return out
}

/** Italic and single-quoted runs, when the preference asks for thoughts. */
function thoughtCandidates(content: string, mode: string): Array<{ text: string; index: number }> {
  const out: Array<{ text: string; index: number }> = []
  if (mode === 'italics' || mode === 'italics-and-single-quotes') {
    let index = 0
    for (const match of content.matchAll(/(?:^|[^*_\\])\*([^*\n]+)\*(?!\*)/g)) {
      const body = visibleSourceProjection(match[1] ?? '', true).text
      if (body.trim() && !/[\u201c\u201d"]/.test(body)) out.push({ text: body, index })
      index += 1
    }
  }
  if (mode === 'single-quotes' || mode === 'italics-and-single-quotes') {
    const visible = visibleSourceProjection(content, true).text
    let index = 0
    for (const match of visible.matchAll(/\u2018[^\u2019\n]+\u2019|(?<![\p{L}\p{N}])'[^'\n]{2,}'(?![\p{L}\p{N}])/gu)) {
      out.push({ text: match[0], index })
      index += 1
    }
  }
  return out
}

/** Finds the carrier whose visible text contains this quote, when there is one. */
function matchingCarrier(
  quote: string,
  carriers: readonly ColorCarrier[],
  content: string,
): ColorCarrier | null {
  if (!carriers.length) return null
  const needle = quote.replace(/[\u201c\u201d"]/g, ' ').trim().toLowerCase()
  if (!needle) return null
  for (const carrier of carriers) {
    const visible = visibleSourceProjection(content.slice(carrier.start, carrier.end), true).text
    if (visible.toLowerCase().includes(needle)) return carrier
  }
  return null
}

/** Builds the plan. Pure: identical input yields identical output. */
export function buildPlanForMessage(input: PrismPlanInput): PrismRenderPlan {
  const { config, registry, preferences } = input
  const raw = String(input.content ?? '')
  const index = visibleIndex(raw)
  const visible = index.text
  // Compatibility: upstream hashes the rendered block text, which is the
  // visible projection with markup and emphasis markers gone. Overrides carry
  // this hash and are ignored when it no longer matches, so it must be the same
  // string the extension hashed.
  const contentHash = contentHashOf(visible)
  const blocks = blocksFromVisible(visible)
  const candidates = candidateList(config, registry, input.sceneNames, input.persona)
  const carriers = colorCarriers(raw)

  const bubbleKey =
    config.autoUserMode === 'off'
      ? null
      : (candidates.find(
          (candidate) => candidate.name.toLowerCase() === String(input.messageAuthorName ?? '').toLowerCase(),
        )?.key ?? null)

  const segmented = segmentMessage({
    blocks,
    messageId: input.messageId,
    swipeId: input.swipeId,
    candidates,
    overrides: overrideMap(config, input.messageId, input.swipeId),
    attributionMode: preferences.domAttributionMode,
    bubbleKey,
    useExistingAsEvidence: preferences.useExistingAsEvidence,
    thoughts: thoughtCandidates(raw, preferences.thoughtDetection),
  })

  const seen = new Set<string>()
  const spans: Parameters<typeof buildRenderPlan>[0]['spans'] = []
  for (const quote of [...segmented.quotes, ...segmented.thoughts] as QuoteSegment[]) {
    if (seen.has(quote.segmentKey)) continue
    seen.add(quote.segmentKey)
    // PrismCore offsets -> visible text -> source text, so a marker inserted at
    // `start` in the markdown lands beside the character this quote begins on.
    const visibleStart = joinedToVisibleOffset(blocks, visible, quote.start)
    const visibleEnd = joinedToVisibleOffset(blocks, visible, quote.end)
    if (visibleEnd <= visibleStart) continue
    const start = sourceOffsetFor(index, visibleStart, raw.length)
    const end = sourceEndOffsetFor(index, visibleEnd, raw.length)
    if (end <= start) continue
    const existing = matchingCarrier(quote.quote, carriers, raw)
    const attribution: Attribution = quote.attribution
    spans.push({
      kind: quote.kind,
      quote: quote.quote,
      segmentKey: quote.segmentKey,
      contentHash,
      messageId: input.messageId,
      swipeId: input.swipeId,
      start,
      end,
      attribution,
      channels: channelsForKey(config, attribution.speakerKey),
      existingColor: existing?.color ?? null,
      existingColorOwners: existing ? 1 : 0,
    })
  }

  return buildRenderPlan({
    messageId: input.messageId,
    swipeId: input.swipeId,
    contentHash,
    engine: config.engine,
    spans,
    markUncertain: preferences.markUncertain,
  })
}

/** Current visible text, exported so the renderer and tests share one projection. */
export function visibleText(content: string): string {
  return visibleSourceProjection(content, true).text
}

/** Adapts a plan to the model the component tree consumes. */
export function modelFromPlan(plan: PrismRenderPlan, streaming: boolean): DialogueRenderModel {
  return fromPrismPlan(plan, { streaming })
}

/** One call the host uses: content in, render-ready model out. */
export function buildModel(input: PrismPlanInput & { streaming?: boolean }): DialogueRenderModel {
  return modelFromPlan(buildPlanForMessage(input), input.streaming === true)
}
