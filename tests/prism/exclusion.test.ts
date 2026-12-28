/**
 * Native/extension mutual exclusion, and override identity.
 *
 * Two properties are asserted here:
 *
 * 1. Only one painter can own the message body. When native mode is on, the
 *    Prism extension frontend is excluded from loading; when it is off, the
 *    extension loads exactly as before. There is no state in which both are
 *    active.
 * 2. An override recorded against a segment keeps applying only while the
 *    content it described is still there. A changed hash means the words moved,
 *    so the override is ignored rather than applied to different text.
 */

import './dom-env'
import { beforeEach, describe, expect, test } from 'bun:test'
import { compileRegistry, safeConfig, safeGlobalState, type PrismConfig } from '../../src/prism/core/index'
import {
  clearPrismContext,
  prismNativeStore,
  publishContext,
  resetPlanCache,
} from '../../src/prism/native'
import { suppressedExtensionIdentifiers } from '../../src/prism/native'
import { renderBubble } from '../../src/prism/renderBubble'
import { buildPlanForMessage, visibleText } from '../../src/prism/plan'

function adaConfig(extra: Record<string, unknown> = {}): PrismConfig {
  return safeConfig({
    engine: 'dom',
    bindings: {
      'character:ada': {
        kind: 'character',
        targetId: 'ada',
        name: 'Ada',
        color: '#FF0000',
        source: 'manual',
        speakerUid: 'uid-ada',
      },
      'character:bo': {
        kind: 'character',
        targetId: 'bo',
        name: 'Bo',
        color: '#00FF00',
        source: 'manual',
        speakerUid: 'uid-bo',
      },
    },
    ...extra,
  })
}

function activate(cfg: PrismConfig = adaConfig()) {
  const global = safeGlobalState({ preferences: { prismEnabled: true } })
  resetPlanCache()
  prismNativeStore.set({ enabled: true, ready: false, revision: 1 })
  publishContext({
    chatId: 'chat-1',
    config: cfg,
    global,
    registry: compileRegistry(cfg, null),
    sceneNames: ['Ada', 'Bo'],
    personaId: null,
    personaName: null,
    revision: 1,
  })
}

beforeEach(() => {
  clearPrismContext()
  prismNativeStore.set({ enabled: false, ready: false, revision: 0 })
})

describe('extension suppression', () => {
  test('nothing is suppressed while native mode is off', () => {
    prismNativeStore.set({ enabled: false })
    expect(suppressedExtensionIdentifiers()).toEqual([])
  })

  test('the prism extension is suppressed while native mode is on', () => {
    prismNativeStore.set({ enabled: true })
    expect(suppressedExtensionIdentifiers()).toEqual(['prism'])
  })

  test('suppression still applies before the context has loaded', () => {
    // The window matters: an enabled flag must suppress from the first
    // reconcile, even if the chat's config has not arrived yet.
    prismNativeStore.set({ enabled: true, ready: false })
    expect(suppressedExtensionIdentifiers()).toEqual(['prism'])
  })

  test('turning native mode off restores the extension', () => {
    prismNativeStore.set({ enabled: true })
    prismNativeStore.set({ enabled: false })
    expect(suppressedExtensionIdentifiers()).toEqual([])
  })

  test('native rendering never runs while the flag is off, even with a context', () => {
    activate()
    // Simulate a stale context with the flag turned off.
    prismNativeStore.set({ enabled: false })
    const result = renderBubble({
      messageId: 'm1',
      swipeId: 0,
      revision: 0,
      content: 'Ada said, "Hello."',
      isUser: false,
      messageAuthorName: 'Ada',
      streaming: false,
    })
    expect(result.native).toBe(false)
    expect(result.html).not.toContain('ldc-prism')
  })
})

describe('override identity', () => {
  const content = 'Ada said, "Hello."\n\nBo said, "Hi."'

  /** Builds the override key PrismCore would store for the first quote. */
  function overrideFor(cfg: PrismConfig, speakerKey: string | null, kind: 'dialogue' | 'ignored') {
    const registry = compileRegistry(cfg, null)
    const preferences = safeGlobalState(null).preferences
    const plan = buildPlanForMessage({
      messageId: 'm1',
      swipeId: 0,
      isUser: false,
      content,
      config: cfg,
      registry,
      preferences,
      sceneNames: ['Ada', 'Bo'],
      persona: null,
      messageAuthorName: 'Ada',
    })
    const target = plan.spans[0]!
    return {
      key: `m1:0:${target.segmentKey}`,
      record: {
        messageId: 'm1',
        swipeId: 0,
        contentHash: plan.contentHash,
        segmentKey: target.segmentKey,
        quote: target.text,
        speakerKey,
        kind,
        updatedAt: 1,
      },
    }
  }

  test('a manual override reassigns the segment it was recorded against', () => {
    const base = adaConfig()
    const { key, record } = overrideFor(base, 'character:uid-bo', 'dialogue')
    const withOverride = adaConfig({ overrides: { [key]: record } })
    const plan = buildPlanForMessage({
      messageId: 'm1',
      swipeId: 0,
      isUser: false,
      content,
      config: withOverride,
      registry: compileRegistry(withOverride, null),
      preferences: safeGlobalState(null).preferences,
      sceneNames: ['Ada', 'Bo'],
      persona: null,
      messageAuthorName: 'Ada',
    })
    const first = plan.spans.find((span) => span.text.includes('Hello'))
    expect(first?.attributes['data-prism-speaker']).toBe('Bo')
    expect(first?.attributes['data-prism-source']).toBe('manual')
  })

  test('an override with a stale content hash is ignored', () => {
    const base = adaConfig()
    const { key, record } = overrideFor(base, 'character:uid-bo', 'dialogue')
    const stale = adaConfig({
      overrides: { [key]: { ...record, contentHash: 'not-the-current-hash' } },
    })
    const plan = buildPlanForMessage({
      messageId: 'm1',
      swipeId: 0,
      isUser: false,
      content,
      config: stale,
      registry: compileRegistry(stale, null),
      preferences: safeGlobalState(null).preferences,
      sceneNames: ['Ada', 'Bo'],
      persona: null,
      messageAuthorName: 'Ada',
    })
    const first = plan.spans.find((span) => span.text.includes('Hello'))
    // The heuristic result stands: Ada, not the stale override's Bo.
    expect(first?.attributes['data-prism-speaker']).toBe('Ada')
    expect(first?.attributes['data-prism-source']).not.toBe('manual')
  })

  test('an ignored override clears the paint for its segment', () => {
    const base = adaConfig()
    const { key, record } = overrideFor(base, null, 'ignored')
    const ignored = adaConfig({ overrides: { [key]: record } })
    const plan = buildPlanForMessage({
      messageId: 'm1',
      swipeId: 0,
      isUser: false,
      content,
      config: ignored,
      registry: compileRegistry(ignored, null),
      preferences: safeGlobalState(null).preferences,
      sceneNames: ['Ada', 'Bo'],
      persona: null,
      messageAuthorName: 'Ada',
    })
    expect(plan.spans.some((span) => span.kind === 'ignored')).toBe(true)
  })

  test('an override recorded for swipe 0 does not apply to swipe 1', () => {
    const base = adaConfig()
    const { key, record } = overrideFor(base, 'character:uid-bo', 'dialogue')
    const withOverride = adaConfig({ overrides: { [key]: record } })
    const plan = buildPlanForMessage({
      messageId: 'm1',
      swipeId: 1,
      isUser: false,
      content,
      config: withOverride,
      registry: compileRegistry(withOverride, null),
      preferences: safeGlobalState(null).preferences,
      sceneNames: ['Ada', 'Bo'],
      persona: null,
      messageAuthorName: 'Ada',
    })
    const first = plan.spans.find((span) => span.text.includes('Hello'))
    expect(first?.attributes['data-prism-speaker']).toBe('Ada')
  })
})

describe('segment identity is content-derived', () => {
  test('the same words in the same place produce the same segment key', () => {
    const cfg = adaConfig()
    const registry = compileRegistry(cfg, null)
    const preferences = safeGlobalState(null).preferences
    const input = {
      messageId: 'm1',
      swipeId: 0,
      isUser: false,
      content: 'Ada said, "Hello."',
      config: cfg,
      registry,
      preferences,
      sceneNames: ['Ada', 'Bo'],
      persona: null,
      messageAuthorName: 'Ada',
    }
    const first = buildPlanForMessage(input)
    const second = buildPlanForMessage(input)
    expect(first.spans.map((span) => span.segmentKey)).toEqual(second.spans.map((span) => span.segmentKey))
  })

  test('different content produces different segment keys', () => {
    const cfg = adaConfig()
    const registry = compileRegistry(cfg, null)
    const preferences = safeGlobalState(null).preferences
    const base = {
      messageId: 'm1',
      swipeId: 0,
      isUser: false,
      config: cfg,
      registry,
      preferences,
      sceneNames: ['Ada', 'Bo'],
      persona: null,
      messageAuthorName: 'Ada',
    }
    const first = buildPlanForMessage({ ...base, content: 'Ada said, "Hello."' })
    const second = buildPlanForMessage({ ...base, content: 'Ada said, "Goodbye."' })
    expect(first.contentHash).not.toBe(second.contentHash)
    expect(first.spans[0]!.segmentKey).not.toBe(second.spans[0]!.segmentKey)
  })
})

describe('active-chat scoping', () => {
  test('a plan built for one chat id does not leak into another', () => {
    activate()
    expect(prismNativeStore.get().chatId).toBe('chat-1')
    clearPrismContext()
    const result = renderBubble({
      messageId: 'm1',
      swipeId: 0,
      revision: 0,
      content: 'Ada said, "Hello."',
      isUser: false,
      messageAuthorName: 'Ada',
      streaming: false,
    })
    // With no context there is no chat to scope to, so rendering is plain.
    expect(result.native).toBe(false)
  })

  test('publishing a new chat replaces the previous context', () => {
    activate()
    const cfg = adaConfig()
    const global = safeGlobalState({ preferences: { prismEnabled: true } })
    publishContext({
      chatId: 'chat-2',
      config: cfg,
      global,
      registry: compileRegistry(cfg, null),
      sceneNames: ['Ada'],
      personaId: null,
      personaName: null,
      revision: 1,
    })
    expect(prismNativeStore.get().chatId).toBe('chat-2')
    expect(prismNativeStore.get().sceneNames).toEqual(['Ada'])
  })
})

describe('visible projection compatibility', () => {
  test('markup and emphasis markers are stripped, entities decoded', () => {
    expect(visibleText('a **b** <em>c</em> &amp; d')).toBe('a b c & d')
  })

  test('a color tag is stripped from the words the attributor sees', () => {
    expect(visibleText('<font color="#AABBCC">"Hi."</font>')).toBe('"Hi."')
  })

  test('escaped legacy tags are stripped too', () => {
    expect(visibleText('&lt;font color="#AABBCC"&gt;x&lt;/font&gt;')).toBe('x')
  })
})
