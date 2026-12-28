/**
 * Combined Prism + harness wiring.
 *
 * These tests render the real components and drive the real stores, runtime
 * and bootstrap modules. Only the network (`fetch`) and the harness transport
 * are faked, so the assertions cover the order and state a user actually sees
 * rather than a pure helper in isolation.
 */

import '../harness/dom-env'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { render } from 'preact'
import { appStore, type AppState } from '../../src/state/app'
import {
  clearPrismContext,
  prismNativeStore,
  resetPlanCache,
} from '../../src/prism/native'
import {
  bootNativePrism,
  refreshPrismContext,
  startNativePrism,
  stopNativePrism,
  toggleNativePrism,
} from '../../src/prism/bootstrap'
import { reconcileSpindleHost } from '../../src/spindle/runtime'
import { spindleUi } from '../../src/spindle/state'
import { SpindleLayer } from '../../src/spindle/SpindleLayer'
import {
  HarnessClient,
  type HarnessClientLike,
  type HarnessClientListener,
  type HarnessTransport,
  type RequestResult,
} from '../../src/harness/client'
import {
  HARNESS_WORKFLOW_IDS,
  PROTOCOL_VERSION,
  type CommandEnvelope,
  type CommandReply,
  type HarnessEvent,
  type ReplyEnvelope,
  type TurnView,
} from '../../src/harness/protocol'
import {
  harnessStore,
  initialHarnessState,
  resetHarnessStore,
  setHarnessClient,
  setHarnessMode,
  setHarnessWorkflow,
  type HarnessTurnState,
} from '../../src/harness/store'
import { bootHarness, stopHarness, toggleHarnessEnabled } from '../../src/harness/bootstrap'
import { Composer } from '../../src/components/Composer'
import { SettingsModal } from '../../src/components/SettingsModal'
import { MessageRow } from '../../src/components/MessageRow'
import { ChatView } from '../../src/components/ChatView'
import { GroupMemberBar } from '../../src/components/GroupMemberBar'
import { HarnessTurnPanel } from '../../src/components/HarnessTurnPanel'
import type { WsStatus } from '../../src/ws/client'

const originalFetch = globalThis.fetch

/**
 * The Prism test files install their own jsdom without `matchMedia`, and Bun
 * shares the global window across test files. Make sure the runtime's reduced
 * motion emulation always has the API it expects.
 */
function ensureWindowPolyfills(): void {
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
  }
  if (typeof globalThis.matchMedia !== 'function') {
    globalThis.matchMedia = window.matchMedia.bind(window)
  }
}

ensureWindowPolyfills()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

interface FetchCall {
  url: string
  method: string
  body: unknown
}

class FetchStub {
  calls: FetchCall[] = []
  handler: (call: FetchCall) => Response | Promise<Response> = () => jsonResponse({})

  install(): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      let body: unknown = init?.body
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body)
        } catch {
          /* keep the raw string */
        }
      }
      const call = { url, method, body }
      this.calls.push(call)
      return this.handler(call)
    }) as typeof fetch
  }

  restore(): void {
    globalThis.fetch = originalFetch
  }
}

class FakeClient implements HarnessClientLike {
  requests: CommandEnvelope[] = []
  tracked: Array<{ turnId: string; chatId: string }> = []
  untracked: string[] = []
  replayed: string[] = []
  listeners = new Set<HarnessClientListener>()
  responder: (envelope: CommandEnvelope) => RequestResult | Promise<RequestResult> = () => ({
    reply: null,
    timedOut: false,
    error: 'no responder',
  })

  request(envelope: CommandEnvelope): Promise<RequestResult> {
    this.requests.push(envelope)
    return Promise.resolve(this.responder(envelope))
  }

  send(envelope: CommandEnvelope): boolean {
    this.requests.push(envelope)
    return true
  }

  trackTurn(turnId: string, chatId: string): void {
    this.tracked.push({ turnId, chatId })
  }

  untrackTurn(turnId: string): void {
    this.untracked.push(turnId)
  }

  async replayTurn(turnId: string): Promise<void> {
    this.replayed.push(turnId)
  }

  getCursor(): number {
    return 0
  }

  subscribe(listener: HarnessClientListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emitEvents(turnId: string, events: HarnessEvent[], nextSequence: number): void {
    for (const listener of [...this.listeners]) {
      listener.onEvents?.(turnId, 'chat_1', events, nextSequence)
    }
  }

  emitReply(envelope: ReplyEnvelope): void {
    for (const listener of [...this.listeners]) listener.onReply?.(envelope)
  }
}

class FakeTransport implements HarnessTransport {
  sent: Array<Record<string, unknown>> = []
  handlers = new Map<string, Set<(payload: any) => void>>()
  statusHandlers = new Set<(status: WsStatus) => void>()
  status: WsStatus = 'open'

  send(message: Record<string, unknown>): boolean {
    if (this.status !== 'open') return false
    this.sent.push(message)
    return true
  }

  on(event: string, handler: (payload: any) => void): () => void {
    let set = this.handlers.get(event)
    if (!set) {
      set = new Set()
      this.handlers.set(event, set)
    }
    set.add(handler)
    return () => set!.delete(handler)
  }

  onStatus(handler: (status: WsStatus) => void): () => void {
    this.statusHandlers.add(handler)
    return () => this.statusHandlers.delete(handler)
  }

  getStatus(): WsStatus {
    return this.status
  }

  emit(event: string, payload: unknown): void {
    for (const handler of [...(this.handlers.get(event) ?? [])]) handler(payload)
  }

  emitStatus(status: WsStatus): void {
    this.status = status
    for (const handler of [...this.statusHandlers]) handler(status)
  }
}

function view(overrides: Partial<TurnView> = {}): TurnView {
  return {
    turnId: 'turn_1',
    runId: 'run_1',
    chatId: 'chat_1',
    state: 'running',
    step: null,
    draft: null,
    approvalId: null,
    approval: null,
    reason: null,
    lastEventSequence: 0,
    committed: false,
    ...overrides,
  }
}

function event(sequence: number, type = 'step.started'): HarnessEvent {
  return {
    kind: 'event',
    id: `event_${sequence}`,
    runId: 'run_1',
    turnId: 'turn_1',
    sequence,
    type,
    stepId: 'step_1',
    attempt: 1,
    at: '2026-01-01T00:00:00.000Z',
    data: null,
    commandKey: null,
  }
}

function reply(envelope: CommandEnvelope, body: CommandReply): RequestResult {
  return { reply: body, timedOut: false, error: body.ok ? null : body.error.message }
}

function turnState(overrides: Partial<TurnView> = {}, events: HarnessEvent[] = []): HarnessTurnState {
  return {
    turnId: 'turn_1',
    chatId: 'chat_1',
    view: view(overrides),
    events,
    lastSequence: events.length > 0 ? events[events.length - 1].sequence : 0,
    terminal: false,
    loading: false,
    error: null,
    pendingAction: null,
  }
}

function resetApp(overrides: Partial<AppState> = {}): void {
  appStore.replace({
    ...appStore.get(),
    phase: 'ready',
    activeChatId: null,
    activeChat: null,
    activeCharacters: [],
    messages: [],
    streaming: null,
    connections: [],
    activeProfileId: null,
    personas: [],
    activePersonaId: null,
    extensions: [],
    settingsOpen: false,
    ...overrides,
  })
}

function resetPrism(): void {
  stopNativePrism()
  prismNativeStore.set({
    enabled: false,
    ready: false,
    loading: false,
    chatId: null,
    config: null,
    global: null,
    registry: null,
    sceneNames: [],
    personaId: null,
    personaName: null,
    revision: 0,
    error: null,
  })
  clearPrismContext()
  resetPlanCache()
}

async function flush(ms = 0): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, timeout = 1500): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('waitFor timed out')
    await flush(5)
  }
}

let stub: FetchStub
let containers: HTMLElement[] = []

function mount(element: preact.ComponentChild): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  containers.push(container)
  render(element, container)
  return container
}

beforeEach(() => {
  ensureWindowPolyfills()
  stub = new FetchStub()
  stub.install()
  localStorage.clear()
  stopHarness()
  resetHarnessStore()
  resetPrism()
  resetApp()
  spindleUi.set({ statuses: {} })
})

afterEach(() => {
  for (const container of containers) {
    render(null, container)
    container.remove()
  }
  containers = []
  stopHarness()
  resetHarnessStore()
  resetPrism()
  stub.restore()
})

describe('native Prism and Spindle Prism mutual exclusion', () => {
  test('toggleNativePrism suppresses the extension before publishing the context', async () => {
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
    })
    const prismExt = {
      id: 'ext_prism',
      identifier: 'prism',
      name: 'Prism',
      version: '1',
      enabled: true,
      has_frontend: true,
      has_backend: false,
    }
    stub.handler = (call) => {
      if (call.url.endsWith('/settings/prismNativeRender') && call.method === 'PUT') {
        return jsonResponse({ ok: true })
      }
      if (call.url.endsWith('/spindle')) {
        return jsonResponse({ extensions: [prismExt], isPrivileged: false })
      }
      if (call.url.endsWith('/settings/macro_variables_global')) {
        return jsonResponse({ key: 'macro_variables_global', value: {} })
      }
      return jsonResponse({})
    }

    await toggleNativePrism(true)

    const urls = stub.calls.map((call) => `${call.method} ${call.url}`)
    const reconcileIndex = urls.findIndex((entry) => entry.endsWith('/spindle'))
    const contextIndex = urls.findIndex((entry) => entry.endsWith('/settings/macro_variables_global'))
    expect(reconcileIndex).toBeGreaterThanOrEqual(0)
    expect(contextIndex).toBeGreaterThan(reconcileIndex)
    expect(urls.some((entry) => entry.includes('/spindle/ext_prism/manifest'))).toBe(false)
    expect(prismNativeStore.get().enabled).toBe(true)
    expect(prismNativeStore.get().ready).toBe(true)
    expect(prismNativeStore.get().chatId).toBe('chat_1')
    expect(spindleUi.get().statuses.prism?.state).toBe('suppressed')
  })

  test('reconcileSpindleHost targets the Prism extension when native mode is off', async () => {
    const prismExt = {
      id: 'ext_prism',
      identifier: 'prism',
      name: 'Prism',
      version: '1',
      enabled: true,
      has_frontend: true,
      has_backend: false,
    }
    stub.handler = (call) => {
      if (call.url.endsWith('/spindle')) {
        return jsonResponse({ extensions: [prismExt], isPrivileged: false })
      }
      if (call.url.endsWith('/spindle/ext_prism/manifest')) {
        return jsonResponse({ identifier: 'prism', name: 'Prism', version: '1' })
      }
      return jsonResponse({})
    }
    const originalError = console.error
    console.error = () => undefined
    try {
      await reconcileSpindleHost()
    } finally {
      console.error = originalError
    }
    expect(stub.calls.some((call) => call.url.endsWith('/spindle/ext_prism/manifest'))).toBe(true)
  })

  test('refreshPrismContext discards a stale chat context after the active chat changes', async () => {
    prismNativeStore.set({ enabled: true })
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
    })
    let releaseFirst: (() => void) | null = null
    let firstStarted: (() => void) | null = null
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    let macroCalls = 0
    stub.handler = (call) => {
      if (call.url.endsWith('/settings/macro_variables_global')) {
        macroCalls += 1
        if (macroCalls === 1) {
          firstStarted?.()
          return new Promise<Response>((resolve) => {
            releaseFirst = () => resolve(jsonResponse({ key: 'macro_variables_global', value: {} }))
          })
        }
        return jsonResponse({ key: 'macro_variables_global', value: {} })
      }
      return jsonResponse({})
    }

    const first = refreshPrismContext()
    await firstStartedPromise
    resetApp({
      activeChatId: 'chat_2',
      activeChat: { id: 'chat_2', metadata: {} } as any,
    })
    await refreshPrismContext()
    expect(prismNativeStore.get().chatId).toBe('chat_2')
    releaseFirst?.()
    await first
    expect(prismNativeStore.get().chatId).toBe('chat_2')
    expect(prismNativeStore.get().ready).toBe(true)
  })

  test('startNativePrism catches up when the chat changes during boot', async () => {
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
    })
    let releaseFirst: (() => void) | null = null
    let firstStarted: (() => void) | null = null
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    let macroCalls = 0
    stub.handler = (call) => {
      if (call.url.endsWith('/settings/prismNativeRender')) {
        return jsonResponse({ key: 'prismNativeRender', value: true })
      }
      if (call.url.endsWith('/settings/macro_variables_global')) {
        macroCalls += 1
        if (macroCalls === 1) {
          firstStarted?.()
          return new Promise<Response>((resolve) => {
            releaseFirst = () => resolve(jsonResponse({ key: 'macro_variables_global', value: {} }))
          })
        }
        return jsonResponse({ key: 'macro_variables_global', value: {} })
      }
      return jsonResponse({})
    }

    const boot = bootNativePrism()
    await firstStartedPromise
    resetApp({
      activeChatId: 'chat_2',
      activeChat: { id: 'chat_2', metadata: {} } as any,
    })
    releaseFirst?.()
    await boot
    expect(prismNativeStore.get().chatId).toBe('chat_1')
    expect(prismNativeStore.get().ready).toBe(false)

    startNativePrism()
    await waitFor(
      () => prismNativeStore.get().chatId === 'chat_2' && prismNativeStore.get().ready,
    )
    expect(prismNativeStore.get().chatId).toBe('chat_2')
  })
})

describe('SpindleLayer boot order', () => {
  test('boots native Prism before the extension host reconciles', async () => {
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
    })
    const prismExt = {
      id: 'ext_prism',
      identifier: 'prism',
      name: 'Prism',
      version: '1',
      enabled: true,
      has_frontend: true,
      has_backend: false,
    }
    stub.handler = (call) => {
      if (call.url.endsWith('/settings/prismNativeRender')) {
        return jsonResponse({ key: 'prismNativeRender', value: true })
      }
      if (call.url.endsWith('/settings/macro_variables_global')) {
        return jsonResponse({ key: 'macro_variables_global', value: {} })
      }
      if (call.url.endsWith('/spindle')) {
        return jsonResponse({ extensions: [prismExt], isPrivileged: false })
      }
      if (call.url.endsWith('/settings/harnessModeEnabled')) {
        return jsonResponse({ key: 'harnessModeEnabled', value: false })
      }
      return jsonResponse({})
    }

    mount(<SpindleLayer />)
    await waitFor(() => stub.calls.some((call) => call.url.endsWith('/settings/harnessModeEnabled')))

    const urls = stub.calls.map((call) => call.url)
    const prismFlag = urls.findIndex((url) => url.endsWith('/settings/prismNativeRender'))
    const context = urls.findIndex((url) => url.endsWith('/settings/macro_variables_global'))
    const reconcile = urls.findIndex((url) => url.endsWith('/spindle'))
    const harness = urls.findIndex((url) => url.endsWith('/settings/harnessModeEnabled'))
    expect(prismFlag).toBeGreaterThanOrEqual(0)
    expect(context).toBeGreaterThan(prismFlag)
    expect(reconcile).toBeGreaterThan(context)
    expect(harness).toBeGreaterThan(reconcile)
    expect(urls.some((url) => url.includes('/spindle/ext_prism/manifest'))).toBe(false)
    expect(prismNativeStore.get().enabled).toBe(true)
    expect(prismNativeStore.get().ready).toBe(true)
    expect(spindleUi.get().statuses.prism?.state).toBe('suppressed')
  })
})

describe('harness turn controls', () => {
  test('a blocked turn exposes Stop and Retry in the panel', async () => {
    const fake = new FakeClient()
    setHarnessClient(fake)
    harnessStore.replace({
      ...initialHarnessState(),
      enabled: true,
      mode: 'harness',
      extensionId: 'ext_1',
      extensionAvailable: true,
      chatId: 'chat_1',
      activeTurnId: 'turn_1',
      turns: {
        turn_1: turnState({ state: 'blocked', reason: 'route_provider_not_openkodo' }),
      },
    })
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'stopped', data: view({ state: 'cancelled' }) })

    const container = mount(<HarnessTurnPanel />)
    const buttons = Array.from(container.querySelectorAll('button'))
    const stop = buttons.find((button) => button.textContent?.trim() === 'Stop turn')
    const retry = buttons.find((button) => button.textContent?.trim() === 'Retry blocked step')
    expect(stop).toBeDefined()
    expect(retry).toBeDefined()
    stop?.click()
    await flush()
    expect(fake.requests.some((request) => request.command === 'stop_turn')).toBe(true)
  })

  test('a turn discovered from events is tracked so a reconnect replays it', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({
      transport,
      getExtensionId: () => 'ext_1',
      timeoutMs: 20,
      maxAttempts: 1,
    })
    harnessStore.replace({
      ...initialHarnessState(),
      enabled: true,
      mode: 'harness',
      extensionId: 'ext_1',
      extensionAvailable: true,
      chatId: 'chat_1',
    })
    setHarnessClient(client)
    client.start()

    transport.emit('SPINDLE_FRONTEND_MSG', {
      identifier: 'lumiverse_harness',
      data: {
        protocolVersion: PROTOCOL_VERSION,
        kind: 'event',
        turnId: 'turn_1',
        events: [event(1)],
        nextSequence: 1,
      },
    })
    expect(harnessStore.get().turns.turn_1).toBeDefined()

    transport.emitStatus('open')
    await flush()
    const payloads = transport.sent.map(
      (message) => (message as { payload: CommandEnvelope }).payload,
    )
    expect(
      payloads.some((payload) => payload.command === 'replay_events' && payload.chatId === 'chat_1'),
    ).toBe(true)
    client.stop()
  })

  test('the approval prompt renders the backend title and detail', () => {
    const fake = new FakeClient()
    setHarnessClient(fake)
    harnessStore.replace({
      ...initialHarnessState(),
      enabled: true,
      mode: 'harness',
      extensionId: 'ext_1',
      extensionAvailable: true,
      chatId: 'chat_1',
      activeTurnId: 'turn_1',
      turns: {
        turn_1: turnState({
          state: 'awaiting_approval',
          approvalId: 'approval_1',
          approval: {
            id: 'approval_1',
            title: 'Approve destructive change',
            detail: 'This will delete three files.',
            payload: null,
            requestedAt: '2026-01-01T00:00:00.000Z',
          },
        }),
      },
    })

    const container = mount(<HarnessTurnPanel />)
    expect(container.textContent).toContain('Approve destructive change')
    expect(container.textContent).toContain('This will delete three files.')
  })
})

describe('composer harness and normal paths', () => {
  function setupHarnessComposer(fake: FakeClient): void {
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
      connections: [
        { id: 'conn_1', provider: 'openkodo', model: 'kodo-prose-1', is_default: true } as any,
      ],
      activeProfileId: 'conn_1',
      messages: [],
      streaming: null,
    })
    harnessStore.replace({
      ...initialHarnessState(),
      enabled: true,
      mode: 'harness',
      extensionId: 'ext_1',
      extensionAvailable: true,
      extensionName: 'Lumiverse Harness',
      chatId: 'chat_1',
    })
    setHarnessClient(fake)
  }

  test('sends a harness turn and clears the submitted draft', async () => {
    const fake = new FakeClient()
    setupHarnessComposer(fake)
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      if (envelope.command === 'start_turn') {
        return reply(envelope, {
          ok: true,
          kind: 'turn_started',
          data: view({ state: 'running' }),
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }

    const container = mount(<Composer />)
    const textarea = container.querySelector('textarea.composer-input') as HTMLTextAreaElement
    textarea.value = 'write a scene'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(container.querySelector('.sendBtnAction') as HTMLButtonElement).click()
    await waitFor(() => fake.requests.some((request) => request.command === 'start_turn'))
    await flush(10)

    expect(
      fake.requests.find((request) => request.command === 'start_turn')?.body,
    ).toMatchObject({ request: 'write a scene' })
    expect(textarea.value).toBe('')
    expect(harnessStore.get().draft).toBe('')
  })

  test('sends the selected workflow id in the start_turn body', async () => {
    const fake = new FakeClient()
    setupHarnessComposer(fake)
    setHarnessWorkflow(HARNESS_WORKFLOW_IDS.default)
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      if (envelope.command === 'start_turn') {
        return reply(envelope, {
          ok: true,
          kind: 'turn_started',
          data: view({ state: 'running' }),
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }

    const container = mount(<Composer />)
    const textarea = container.querySelector('textarea.composer-input') as HTMLTextAreaElement
    textarea.value = 'write a scene'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(container.querySelector('.sendBtnAction') as HTMLButtonElement).click()
    await waitFor(() => fake.requests.some((request) => request.command === 'start_turn'))
    await flush(10)

    expect(
      fake.requests.find((request) => request.command === 'start_turn')?.body,
    ).toMatchObject({ workflowId: HARNESS_WORKFLOW_IDS.default })
  })

  test('accepts a RouterPlus custom connection without the OpenKodo warning', async () => {
    const fake = new FakeClient()
    setupHarnessComposer(fake)
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
      connections: [
        {
          id: 'conn_routerplus',
          provider: 'custom',
          api_url: 'https://api.routerplus.com/v1',
          model: 'deepseek/deepseek-v4.1-flash-1214',
          is_default: true,
        } as any,
      ],
      activeProfileId: 'conn_routerplus',
      messages: [],
      streaming: null,
    })
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      if (envelope.command === 'start_turn') {
        return reply(envelope, {
          ok: true,
          kind: 'turn_started',
          data: view({ state: 'running' }),
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }

    const container = mount(<Composer />)
    expect(container.querySelector('.harness-composer-note')).toBeNull()
    const textarea = container.querySelector('textarea.composer-input') as HTMLTextAreaElement
    textarea.value = 'write a scene'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(container.querySelector('.sendBtnAction') as HTMLButtonElement).click()
    await waitFor(() => fake.requests.some((request) => request.command === 'start_turn'))
    await flush(10)

    expect(
      fake.requests.find((request) => request.command === 'start_turn')?.body,
    ).toMatchObject({
      connectionId: 'conn_routerplus',
      modelAllowlist: ['deepseek/deepseek-v4.1-flash-1214'],
    })
  })

  test('a late accepted reply preserves a newer composer draft', async () => {
    const fake = new FakeClient()
    setupHarnessComposer(fake)
    let startEnvelope: CommandEnvelope | null = null
    let resolveStart: ((result: RequestResult) => void) | null = null
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      if (envelope.command === 'start_turn') {
        startEnvelope = envelope
        return new Promise<RequestResult>((resolve) => {
          resolveStart = resolve
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }

    const container = mount(<Composer />)
    const textarea = container.querySelector('textarea.composer-input') as HTMLTextAreaElement
    textarea.value = 'first request'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(container.querySelector('.sendBtnAction') as HTMLButtonElement).click()
    await waitFor(() => resolveStart !== null && startEnvelope !== null)

    textarea.value = 'newer draft'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    resolveStart!(
      reply(startEnvelope!, {
        ok: true,
        kind: 'turn_started',
        data: view({ state: 'running' }),
      }),
    )
    await flush(10)

    expect(textarea.value).toBe('newer draft')
    expect(harnessStore.get().draft).toBe('newer draft')
  })

  test('the normal path clears immediately and never calls the harness', async () => {
    const fake = new FakeClient()
    setupHarnessComposer(fake)
    setHarnessMode('normal')
    stub.handler = () => jsonResponse({ error: 'offline' }, 500)

    const container = mount(<Composer />)
    const textarea = container.querySelector('textarea.composer-input') as HTMLTextAreaElement
    textarea.value = 'normal text'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    ;(container.querySelector('.sendBtnAction') as HTMLButtonElement).click()
    await flush(10)

    expect(textarea.value).toBe('')
    expect(fake.requests.some((request) => request.command === 'start_turn')).toBe(false)
  })
})

describe('settings modal sections', () => {
  test('renders the Prism and Harness sections and persists toggles', async () => {
    resetApp({ settingsOpen: true, extensions: [] })
    harnessStore.replace({
      ...initialHarnessState(),
      enabled: false,
      chatId: null,
      extensionAvailable: false,
    })
    prismNativeStore.set({ enabled: false, ready: false })
    stub.handler = (call) => {
      if (call.url.endsWith('/settings/harnessModeEnabled') && call.method === 'PUT') {
        return jsonResponse({ ok: true })
      }
      if (call.url.endsWith('/settings/prismNativeRender') && call.method === 'PUT') {
        return jsonResponse({ ok: true })
      }
      if (call.url.endsWith('/spindle')) {
        return jsonResponse({ extensions: [], isPrivileged: false })
      }
      if (call.url.endsWith('/settings/macro_variables_global')) {
        return jsonResponse({ key: 'macro_variables_global', value: {} })
      }
      return jsonResponse({})
    }

    const container = mount(<SettingsModal />)
    expect(container.textContent).toContain('Dialogue coloring')
    expect(container.textContent).toContain('Native Prism renderer')
    expect(container.textContent).toContain('Harness mode')

    const sections = Array.from(container.querySelectorAll('section.settings-block'))
    const harnessSection = sections.find((section) => section.textContent?.includes('Harness mode'))
    expect(harnessSection).toBeDefined()
    const harnessOn = Array.from(harnessSection!.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'On',
    )
    expect(harnessOn).toBeDefined()
    harnessOn!.click()
    await waitFor(() =>
      stub.calls.some(
        (call) => call.method === 'PUT' && call.url.endsWith('/settings/harnessModeEnabled'),
      ),
    )
    expect(harnessStore.get().enabled).toBe(true)

    const prismSection = sections.find((section) =>
      section.textContent?.includes('Native Prism renderer'),
    )
    expect(prismSection).toBeDefined()
    const nativeButton = Array.from(prismSection!.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Native',
    )
    expect(nativeButton).toBeDefined()
    nativeButton!.click()
    await waitFor(() =>
      stub.calls.some(
        (call) => call.method === 'PUT' && call.url.endsWith('/settings/prismNativeRender'),
      ),
    )
    expect(prismNativeStore.get().enabled).toBe(true)
  })

  test('persists the harness workflow selection from the settings UI', async () => {
    resetApp({ settingsOpen: true, extensions: [] })
    harnessStore.replace({
      ...initialHarnessState(),
      enabled: true,
      chatId: null,
      extensionAvailable: false,
    })
    stub.handler = (call) => {
      if (call.url.endsWith('/settings/harnessWorkflowId') && call.method === 'PUT') {
        return jsonResponse({ ok: true })
      }
      if (call.url.endsWith('/spindle')) {
        return jsonResponse({ extensions: [], isPrivileged: false })
      }
      return jsonResponse({})
    }

    const container = mount(<SettingsModal />)
    const sections = Array.from(container.querySelectorAll('section.settings-block'))
    const harnessSection = sections.find((section) => section.textContent?.includes('Harness mode'))
    expect(harnessSection).toBeDefined()
    expect(harnessSection!.textContent).toContain('Creative pipeline')
    const defaultButton = Array.from(harnessSection!.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Default',
    )
    expect(defaultButton).toBeDefined()
    defaultButton!.click()
    await waitFor(() =>
      stub.calls.some(
        (call) => call.method === 'PUT' && call.url.endsWith('/settings/harnessWorkflowId'),
      ),
    )
    expect(harnessStore.get().workflowId).toBe(HARNESS_WORKFLOW_IDS.default)
    expect(localStorage.getItem('lv.harnessWorkflow')).toBe(HARNESS_WORKFLOW_IDS.default)
  })
})

describe('harness bootstrap', () => {
  test('resolves the extension and chat from the host', async () => {
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
      extensions: [
        {
          id: 'ext_1',
          identifier: 'lumiverse_harness',
          name: 'Lumiverse Harness',
          version: '1',
          enabled: true,
          has_backend: true,
          status: 'running',
        } as any,
      ],
    })
    stub.handler = (call) => {
      if (call.url.endsWith('/settings/harnessModeEnabled')) {
        return jsonResponse({ key: 'harnessModeEnabled', value: true })
      }
      return jsonResponse({})
    }

    await bootHarness()
    expect(harnessStore.get().enabled).toBe(true)
    expect(harnessStore.get().extensionAvailable).toBe(true)
    expect(harnessStore.get().extensionId).toBe('ext_1')
    expect(harnessStore.get().chatId).toBe('chat_1')

    await toggleHarnessEnabled(false)
    expect(
      stub.calls.some(
        (call) => call.method === 'PUT' && call.url.endsWith('/settings/harnessModeEnabled'),
      ),
    ).toBe(true)
  })

  test('a committed turn refreshes the normal chat with the final assistant message', async () => {
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
      extensions: [],
    })
    const finalMessage = {
      id: 'message_1',
      chat_id: 'chat_1',
      index_in_chat: 1,
      is_user: false,
      name: 'Ada',
      content: 'The final assistant message.',
      send_date: 0,
      swipe_id: 0,
      swipes: ['The final assistant message.'],
      extra: {},
      parent_message_id: null,
      branch_id: null,
      created_at: 0,
    }
    stub.handler = (call) => {
      if (call.url.endsWith('/settings/harnessModeEnabled')) {
        return jsonResponse({ key: 'harnessModeEnabled', value: false })
      }
      if (call.url.endsWith('/settings/harnessWorkflowId')) {
        return jsonResponse({ key: 'harnessWorkflowId', value: HARNESS_WORKFLOW_IDS.pipeline })
      }
      if (call.url.includes('/chats/chat_1/messages')) {
        return jsonResponse({ data: [finalMessage], total: 1, limit: 80, offset: 0 })
      }
      return jsonResponse({})
    }

    await bootHarness()
    // Replace the real client with a fake so the test can emit the commit
    // event; the commit listener installed by bootHarness stays in place.
    const fake = new FakeClient()
    setHarnessClient(fake)
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: { turn_1: turnState({ state: 'running' }) },
    })
    fake.emitEvents('turn_1', [event(1, 'commit.finished')], 1)
    await waitFor(() => appStore.get().messages.some((message) => message.id === 'message_1'))
    expect(appStore.get().messages.map((message) => message.content)).toContain(
      'The final assistant message.',
    )
  })

  test('restores the persisted workflow choice on boot', async () => {
    resetApp({ activeChatId: null, activeChat: null, extensions: [] })
    stub.handler = (call) => {
      if (call.url.endsWith('/settings/harnessModeEnabled')) {
        return jsonResponse({ key: 'harnessModeEnabled', value: false })
      }
      if (call.url.endsWith('/settings/harnessWorkflowId')) {
        return jsonResponse({ key: 'harnessWorkflowId', value: HARNESS_WORKFLOW_IDS.default })
      }
      return jsonResponse({})
    }

    await bootHarness()
    expect(harnessStore.get().workflowId).toBe(HARNESS_WORKFLOW_IDS.default)
  })
})

describe('normal-generation guards in harness mode', () => {
  test('MessageRow disables edit-and-send and new swipes', async () => {
    const userMessage = {
      id: 'm1',
      chat_id: 'chat_1',
      index_in_chat: 0,
      is_user: true,
      name: 'User',
      content: 'hello',
      send_date: 0,
      swipe_id: 0,
      swipes: ['hello'],
      extra: {},
      parent_message_id: null,
      branch_id: null,
      created_at: 0,
    } as any
    const assistantMessage = {
      ...userMessage,
      id: 'm2',
      is_user: false,
      name: 'Ada',
      content: 'Hello.',
      swipes: ['Hello.'],
    }
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
      activeCharacters: [],
      messages: [userMessage, assistantMessage],
      streaming: null,
      unseenSwipes: {},
      regexScripts: [],
      activeLoomPresetId: null,
    })
    harnessStore.replace({
      ...initialHarnessState(),
      enabled: true,
      mode: 'harness',
      chatId: 'chat_1',
    })
    prismNativeStore.set({ enabled: false, ready: false })

    const container = mount(
      <div>
        <MessageRow message={userMessage} isLast={false} />
        <MessageRow message={assistantMessage} isLast={true} />
      </div>,
    )
    const editButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.getAttribute('aria-label') === 'Edit message',
    )
    expect(editButton).toBeDefined()
    editButton!.click()
    await flush()
    const editAndSend = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Edit and Send',
    )
    expect(editAndSend).toBeDefined()
    expect(editAndSend!.disabled).toBe(true)
    const nextSwipe = Array.from(container.querySelectorAll('button')).find((button) =>
      button.getAttribute('aria-label')?.startsWith('Generating a new swipe is disabled'),
    )
    expect(nextSwipe).toBeDefined()
    expect(nextSwipe!.disabled).toBe(true)
  })

  test('ChatView Escape stops a blocked harness turn and the composer treats it as running', async () => {
    const fake = new FakeClient()
    setHarnessClient(fake)
    resetApp({
      activeChatId: 'chat_1',
      activeChat: { id: 'chat_1', metadata: {} } as any,
      activeCharacters: [],
      messages: [],
      streaming: null,
      connections: [],
      activeProfileId: null,
    })
    harnessStore.replace({
      ...initialHarnessState(),
      enabled: true,
      mode: 'harness',
      extensionId: 'ext_1',
      extensionAvailable: true,
      chatId: 'chat_1',
      activeTurnId: 'turn_1',
      turns: {
        turn_1: turnState({ state: 'blocked', reason: 'route_provider_not_openkodo' }),
      },
    })
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'stopped', data: view({ state: 'cancelled' }) })

    const container = mount(<ChatView />)
    await flush(10)
    const send = container.querySelector('.sendBtnAction') as HTMLButtonElement
    expect(send.title).toContain('A harness turn is running')
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitFor(() => fake.requests.some((request) => request.command === 'stop_turn'))
    expect(
      fake.requests.find((request) => request.command === 'stop_turn')?.body,
    ).toEqual({ turnId: 'turn_1', reason: 'stopped by user' })
  })

  test('GroupMemberBar disables member generation', () => {
    resetApp({
      activeChatId: 'chat_1',
      activeChat: {
        id: 'chat_1',
        metadata: { group: true, character_ids: ['c1', 'c2'] },
      } as any,
      activeCharacters: [
        { id: 'c1', name: 'Ada' },
        { id: 'c2', name: 'Bo' },
      ] as any,
      streaming: null,
    })
    harnessStore.replace({
      ...initialHarnessState(),
      enabled: true,
      mode: 'harness',
      chatId: 'chat_1',
    })

    const container = mount(<GroupMemberBar />)
    const button = container.querySelector(
      'button[aria-label="Generate a reply as Ada"]',
    ) as HTMLButtonElement
    expect(button).toBeDefined()
    expect(button.disabled).toBe(true)
    expect(button.title).toContain('disabled in Harness mode')
  })
})
