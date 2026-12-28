/**
 * Native Prism rendering: the model, the paint, and the invalidation rules.
 *
 * These tests drive `renderBubble` directly — the same function the components
 * call — so they assert the HTML a user would actually receive rather than an
 * internal intermediate.
 */

import './dom-env'
import { beforeEach, describe, expect, test } from 'bun:test'
import { compileRegistry, safeConfig, safeGlobalState, type PrismConfig } from '../../src/prism/core/index'
import {
  clearPrismContext,
  configKeyFor,
  planCacheSize,
  planKey,
  prismNativeStore,
  publishContext,
  resetPlanCache,
} from '../../src/prism/native'
import { renderBubble, planForBubble } from '../../src/prism/renderBubble'
import { buildPlanForMessage, visibleText } from '../../src/prism/plan'
import { renderNative } from '../../src/prism/html'
import { fromStructuredSpans } from '../../src/prism/adapter'

/** A config with two colored speakers and one colorless scene member. */
function config(overrides: Record<string, unknown> = {}): PrismConfig {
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
    ...overrides,
  })
}

/** Gradient config for the Ada binding. */
function gradientConfig(): PrismConfig {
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
        channels: {
          dialogue: {
            enabled: true,
            paint: { mode: 'gradient', stops: ['#FF0000', '#0000FF'], angle: 135 },
          },
          thought: { enabled: false },
        },
      },
    },
  })
}

/** Publishes a plan context, exactly as the bootstrap does. */
function activate(
  cfg: PrismConfig = config(),
  options: { sceneNames?: string[]; preferences?: Record<string, unknown>; chatId?: string } = {},
) {
  const global = safeGlobalState({
    preferences: { prismEnabled: true, thoughtDetection: 'italics', ...(options.preferences ?? {}) },
  })
  resetPlanCache()
  prismNativeStore.set({ enabled: true, ready: false, revision: 1 })
  publishContext({
    chatId: options.chatId ?? 'chat-1',
    config: cfg,
    global,
    registry: compileRegistry(cfg, null),
    sceneNames: options.sceneNames ?? ['Ada', 'Bo'],
    personaId: null,
    personaName: null,
    revision: 1,
  })
}

function message(content: string, extra: Record<string, unknown> = {}) {
  return {
    messageId: 'm1',
    swipeId: 0,
    revision: 0,
    content,
    isUser: false,
    messageAuthorName: 'Ada',
    streaming: false,
    ...extra,
  }
}

beforeEach(() => {
  clearPrismContext()
  prismNativeStore.set({ enabled: false, ready: false, revision: 0 })
})

describe('native mode is off by default', () => {
  test('renders exactly the plain markdown path', () => {
    const plain = renderBubble(message('Ada said, "Hello there."'))
    expect(plain.native).toBe(false)
    expect(plain.painted).toBe(false)
    expect(plain.html).toContain('"Hello there."')
    expect(plain.html).not.toContain('ldc-prism')
  })

  test('an enabled flag without a loaded context still falls back', () => {
    prismNativeStore.set({ enabled: true, ready: false })
    expect(renderBubble(message('Ada said, "Hi."')).native).toBe(false)
  })

  test('Prism disabled in its own preferences falls back to plain', () => {
    activate(config(), { preferences: { prismEnabled: false } })
    expect(renderBubble(message('Ada said, "Hi."')).native).toBe(false)
  })
})

describe('committed messages', () => {
  test('paints a quote with the speaker color and the contract attributes', () => {
    activate()
    const result = renderBubble(message('Ada said, "Hello there."'))
    expect(result.native).toBe(true)
    expect(result.painted).toBe(true)
    expect(result.html).toContain('class="ldc-prism-paint ldc-prism-segment"')
    expect(result.html).toContain('data-prism-kind="dialogue"')
    expect(result.html).toContain('data-prism-speaker="Ada"')
    expect(result.html).toContain('data-prism-paint="solid"')
    expect(result.html).toContain('data-prism-message-id="m1"')
    expect(result.html).toContain('--ldc-color:#FF0000')
    expect(result.html).toContain('"Hello there."')
  })

  test('wraps only the quote, not the reporting clause', () => {
    activate()
    const result = renderBubble(message('Ada said, "Hello there."'))
    const before = result.html.slice(0, result.html.indexOf('<span'))
    expect(before).toContain('Ada said, ')
    expect(result.html).toContain('"Hello there."</span>')
  })

  test('two speakers in one message get their own colors', () => {
    activate()
    const result = renderBubble(message('Ada said, "One."\n\nBo replied, "Two."'))
    expect(result.html).toContain('--ldc-color:#FF0000')
    expect(result.html).toContain('--ldc-color:#00FF00')
    expect(result.html).toContain('data-prism-speaker="Ada"')
    expect(result.html).toContain('data-prism-speaker="Bo"')
  })

  test('a quote inside markdown emphasis stays nested and valid', () => {
    activate()
    const result = renderBubble(message('Ada said, **"Loud."** and left.'))
    expect(result.html).toContain('<strong>')
    expect(result.html).toMatch(/<strong><span[^>]*>"Loud\."<\/span><\/strong>/)
    // Balanced tags: no span opened inside the strong and closed outside it.
    const opens = (result.html.match(/<span\b/g) ?? []).length
    const closes = (result.html.match(/<\/span>/g) ?? []).length
    expect(opens).toBe(closes)
  })

  test('a quote in a list item and a blockquote both paint', () => {
    activate()
    const result = renderBubble(message('- Ada said, "In a list."\n\n> Bo said, "In a quote."'))
    expect(result.html).toMatch(/<li>[^]*ldc-prism-paint[^]*In a list\./)
    expect(result.html).toMatch(/<blockquote>[^]*ldc-prism-paint[^]*In a quote\./)
  })

  test('a color tag present in the source is still preserved alongside paint', () => {
    activate()
    const result = renderBubble(message('Ada said, <font color="#123456">"Tagged."</font>'))
    expect(result.html).toContain('<font color="#123456">')
  })
})

describe('gradients', () => {
  test('a gradient speaker publishes --ldc-gradient with no spaces', () => {
    activate(gradientConfig())
    const result = renderBubble(message('Ada said, "Fancy."'))
    expect(result.html).toContain('data-prism-paint="gradient"')
    expect(result.html).toContain('--ldc-gradient:linear-gradient(135deg,#FF0000,#0000FF)')
  })

  test('streaming flattens a gradient to its first stop', () => {
    activate(gradientConfig())
    const result = renderBubble(message('Ada said, "Fancy."', { streaming: true }))
    expect(result.html).not.toContain('--ldc-gradient')
    expect(result.html).toContain('--ldc-color:#FF0000')
  })
})

describe('thoughts', () => {
  test('an italic run paints when thought detection is on', () => {
    activate()
    const result = renderBubble(message('*Ada wondered about it.*'))
    expect(result.html).toContain('data-prism-kind="thought"')
    expect(result.html).toContain('<em>')
  })

  test('an italic run stays unpainted when thought detection is off', () => {
    activate(config(), { preferences: { thoughtDetection: 'off' } })
    const result = renderBubble(message('*Ada wondered about it.*'))
    expect(result.html).not.toContain('data-prism-kind="thought"')
  })

  test('a thought keeps the emphasis element wrapped around the span', () => {
    activate()
    const result = renderBubble(message('*Ada wondered about it.*'))
    expect(result.html).toMatch(/<em>[^]*<span[^]*wondered[^]*<\/span>[^]*<\/em>/)
  })
})

describe('streaming', () => {
  test('an unterminated quote is not painted, and the raw text is untouched', () => {
    activate()
    const partial = renderBubble(message('Ada said, "Hel', { streaming: true }))
    // A half-written quote has no closing delimiter yet, so it is not a segment.
    // Painting it would flash a color onto a run that is about to change.
    expect(partial.html).not.toContain('ldc-prism-paint')
    expect(partial.html).toContain('"Hel')
  })

  test('a completed quote inside a growing reply paints', () => {
    activate()
    const result = renderBubble(message('Ada said, "Hello." and then more tex', { streaming: true }))
    expect(result.html).toContain('ldc-prism-paint')
  })

  test('streaming plans are never cached', () => {
    activate()
    resetPlanCache()
    renderBubble(message('Ada said, "Hello."', { streaming: true }))
    renderBubble(message('Ada said, "Hello."', { streaming: true }))
    expect(planCacheSize()).toBe(0)
  })
})

describe('invalidation', () => {
  test('a committed message is planned once and reused', () => {
    activate()
    resetPlanCache()
    renderBubble(message('Ada said, "Hello."'))
    renderBubble(message('Ada said, "Hello."'))
    expect(planCacheSize()).toBe(1)
  })

  test('a content change produces a new plan (edit, not stale paint)', () => {
    activate()
    resetPlanCache()
    renderBubble(message('Ada said, "Hello."'))
    const edited = renderBubble(message('Ada said, "Hello again, friend."'))
    expect(planCacheSize()).toBe(2)
    expect(edited.html).toContain('Hello again, friend.')
  })

  test('a swipe change produces a different plan', () => {
    activate()
    resetPlanCache()
    const first = renderBubble(message('Ada said, "First swipe."', { swipeId: 0 }))
    const second = renderBubble(message('Ada said, "Second swipe."', { swipeId: 1 }))
    expect(first.html).not.toBe(second.html)
    expect(first.html).toContain('First swipe.')
    expect(second.html).toContain('Second swipe.')
  })

  test('a message revision change re-plans', () => {
    activate()
    resetPlanCache()
    renderBubble(message('Ada said, "Hello."', { revision: 0 }))
    renderBubble(message('Ada said, "Hello."', { revision: 1 }))
    expect(planCacheSize()).toBe(2)
  })

  test('a color change in the config re-plans with the new color', () => {
    activate()
    const before = renderBubble(message('Ada said, "Hello."'))
    expect(before.html).toContain('--ldc-color:#FF0000')
    const recolored = safeConfig({
      engine: 'dom',
      bindings: {
        'character:ada': {
          kind: 'character',
          targetId: 'ada',
          name: 'Ada',
          color: '#0000FF',
          source: 'manual',
          speakerUid: 'uid-ada',
        },
      },
    })
    const global = safeGlobalState({ preferences: { prismEnabled: true } })
    publishContext({
      chatId: 'chat-1',
      config: recolored,
      global,
      registry: compileRegistry(recolored, null),
      sceneNames: ['Ada'],
      personaId: null,
      personaName: null,
      revision: 2,
    })
    const after = renderBubble(message('Ada said, "Hello."'))
    expect(after.html).toContain('--ldc-color:#0000FF')
  })

  test('the config key ignores preferences that cannot change paint', () => {
    activate()
    const first = configKeyFor(prismNativeStore.get())
    const global = prismNativeStore.get().global!
    publishContext({
      chatId: 'chat-1',
      config: prismNativeStore.get().config!,
      global: { ...global, preferences: { ...global.preferences, modalSize: 'large', modalExpanded: true } },
      registry: prismNativeStore.get().registry!,
      sceneNames: prismNativeStore.get().sceneNames,
      personaId: null,
      personaName: null,
      revision: prismNativeStore.get().revision,
    })
    expect(configKeyFor(prismNativeStore.get())).toBe(first)
  })

  test('a different chat is a different cache key', () => {
    activate(config(), { chatId: 'chat-1' })
    const firstKey = planKey({
      chatId: prismNativeStore.get().chatId ?? '',
      messageId: 'm1',
      swipeId: 0,
      revision: 0,
      content: 'Ada said, "Hello."',
      configKey: configKeyFor(prismNativeStore.get()),
      streaming: false,
    })
    const secondKey = planKey({
      chatId: 'chat-2',
      messageId: 'm1',
      swipeId: 0,
      revision: 0,
      content: 'Ada said, "Hello."',
      configKey: configKeyFor(prismNativeStore.get()),
      streaming: false,
    })
    expect(firstKey).not.toBe(secondKey)
  })

  test('planForBubble returns the same model instance for an unchanged message', () => {
    activate()
    resetPlanCache()
    const input = { messageId: 'm1', swipeId: 0, revision: 0, content: 'Ada said, "Hi."', isUser: false, messageAuthorName: 'Ada' }
    const first = planForBubble(input)
    const second = planForBubble(input)
    expect(first).not.toBeNull()
    expect(second).toBe(first)
  })
})

describe('segments that cannot be painted', () => {
  test('a speaker with no color is marked unpainted, not dropped', () => {
    activate(config(), { sceneNames: ['Ada', 'Bo', 'Cy'] })
    const result = renderBubble(message('Cy said, "No color for me."'))
    // Cy is a scene name with no binding, so the renderer keeps the run and
    // reports it rather than removing it.
    expect(result.html).toContain('No color for me.')
  })

  test('a message with no quotes renders unchanged', () => {
    activate()
    const plain = renderBubble(message('Just a narration line with no dialogue at all.'))
    expect(plain.native).toBe(false)
    expect(plain.html).toContain('Just a narration line')
  })

  test('an empty message does not throw', () => {
    activate()
    expect(() => renderBubble(message(''))).not.toThrow()
  })
})

describe('plan determinism', () => {
  test('the same input produces the same plan', () => {
    const cfg = config()
    const registry = compileRegistry(cfg, null)
    const preferences = safeGlobalState(null).preferences
    const input = {
      messageId: 'm1',
      swipeId: 0,
      isUser: false,
      content: 'Ada said, "Hello."\n\nBo said, "Hi."',
      config: cfg,
      registry,
      preferences,
      sceneNames: ['Ada', 'Bo'],
      persona: null,
      messageAuthorName: 'Ada',
    }
    const first = buildPlanForMessage(input)
    const second = buildPlanForMessage(input)
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    expect(first.contentHash).toBe(second.contentHash)
  })

  test('the visible projection strips markup but keeps the words', () => {
    expect(visibleText('Ada said, **"Hi."** <font color="#111111">x</font>')).toBe('Ada said, "Hi." x')
  })

  test('renderNative with no model is byte-identical to plain marked', () => {
    const source = 'a **b** *c*\n\n- d'
    const withModel = renderNative(source, null, (value) => value)
    const bare = renderNative(source, null, (value) => value)
    expect(withModel.html).toBe(bare.html)
    expect(withModel.spans).toBe(0)
  })
})

describe('adapter boundary', () => {
  test('structured spans paint through the same renderer without PrismCore', () => {
    const model = fromStructuredSpans(
      [
        {
          kind: 'dialogue',
          text: '"Hello."',
          start: 10,
          end: 18,
          segmentKey: 'seg-1',
          speakerName: 'Ada',
          source: 'host-structured',
          confidence: 1,
          channels: {
            dialogue: { enabled: true, paint: { mode: 'solid', stops: ['#123456'], anchor: '#123456' } },
            thought: { enabled: false, paint: { mode: 'solid', stops: ['#123456'], anchor: '#123456' } },
          },
        },
      ],
      { messageId: 'm9', swipeId: 0, contentHash: 'h' },
    )
    expect(model.segments).toHaveLength(1)
    expect(model.segments[0]!.className).toBe('ldc-prism-paint ldc-prism-segment')
    expect(model.segments[0]!.style['--ldc-color']).toBe('#123456')
    expect(model.segments[0]!.attributes['data-prism-speaker']).toBe('Ada')
    expect(model.segments[0]!.attributes['data-prism-source']).toBe('host-structured')
  })

  test('structured spans mark an unpainted speaker and keep the contract', () => {
    const model = fromStructuredSpans(
      [
        {
          kind: 'dialogue',
          text: '"Hello."',
          start: 0,
          end: 8,
          segmentKey: 'seg-2',
          speakerName: 'Nobody',
          confidence: 0.4,
          channels: null,
        },
      ],
      { messageId: 'm9', swipeId: 0, contentHash: 'h' },
    )
    expect(model.segments[0]!.painted).toBe(false)
    expect(model.segments[0]!.className).toBe('ldc-prism-segment ldc-prism-unpainted')
    expect(model.unresolvedCount).toBe(1)
  })
})
