/**
 * Harness store: draft preservation, approval state, blocked/error handling and
 * the explicit normal-send fallback.
 *
 * The client is a fake so each test can decide the exact reply. The store is
 * the same module the composer and timeline use, so these assertions cover the
 * rules a user actually experiences.
 */

import { beforeEach, describe, expect, test } from 'bun:test'
import type {
  HarnessClientLike,
  HarnessClientListener,
  RequestResult,
} from '../../src/harness/client'
import {
  HARNESS_WORKFLOW_IDS,
  PROTOCOL_VERSION,
  type CommandEnvelope,
  type CommandReply,
  type HarnessEvent,
  type ReplyEnvelope,
  type TurnSummary,
  type TurnView,
} from '../../src/harness/protocol'
import {
  approve,
  harnessStore,
  initialHarnessState,
  refreshTurns,
  reject,
  resetHarnessStore,
  retryBlocked,
  selectTurn,
  setHarnessClient,
  setHarnessChat,
  setHarnessCommitListener,
  setHarnessDraft,
  setHarnessMode,
  setHarnessWorkflow,
  stopTurn,
  submissionRoute,
  submitHarnessTurn,
} from '../../src/harness/store'

class FakeClient implements HarnessClientLike {
  requests: CommandEnvelope[] = []
  warmCalls: string[] = []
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

  async warmSpindleMap(chatId: string): Promise<void> {
    this.warmCalls.push(chatId)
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
    for (const listener of [...this.listeners]) listener.onEvents?.(turnId, 'chat_1', events, nextSequence)
  }

  emitReply(envelope: ReplyEnvelope): void {
    for (const listener of [...this.listeners]) listener.onReply?.(envelope)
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

function turnState(overrides: Partial<TurnView> = {}) {
  return {
    turnId: 'turn_1',
    chatId: 'chat_1',
    view: view(overrides),
    events: [] as HarnessEvent[],
    lastSequence: 0,
    terminal: false,
    loading: false,
    error: null,
    pendingAction: null,
  }
}

function ready(overrides: Partial<ReturnType<typeof initialHarnessState>> = {}) {
  harnessStore.replace({
    ...initialHarnessState(),
    enabled: true,
    mode: 'harness',
    extensionId: 'ext_1',
    extensionAvailable: true,
    extensionName: 'Lumiverse Harness',
    chatId: 'chat_1',
    ...overrides,
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

let fake: FakeClient

beforeEach(() => {
  resetHarnessStore()
  fake = new FakeClient()
  setHarnessClient(fake)
  ready()
})

describe('draft preservation', () => {
  test('warms the Spindle Map cache before sending start_turn', async () => {
    const order: string[] = []
    fake.warmSpindleMap = async (chatId) => {
      order.push(`warm:${chatId}`)
    }
    fake.responder = (envelope) => {
      order.push(`request:${envelope.command}`)
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      return reply(envelope, { ok: true, kind: 'turn_started', data: view({ state: 'running' }) })
    }
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(true)
    expect(order).toContain('warm:chat_1')
    expect(order.indexOf('warm:chat_1')).toBeLessThan(order.indexOf('request:start_turn'))
  })

  test('a failing Spindle Map warm-up does not block the turn', async () => {
    fake.warmSpindleMap = async () => {
      throw new Error('Spindle Map is unavailable')
    }
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'turn_started', data: view({ state: 'running' }) })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(true)
    expect(fake.requests.some((item) => item.command === 'start_turn')).toBe(true)
  })

  test('clears the draft only after a durable turn_started reply', async () => {
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'turn_started', data: view({ state: 'running' }) })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(true)
    expect(harnessStore.get().draft).toBe('')
    expect(harnessStore.get().draftStatus).toBe('accepted')
    const start = fake.requests.find((item) => item.command === 'start_turn')
    expect(start).toBeDefined()
    expect(start?.body).toEqual({
      request: 'write a scene',
      connectionId: 'conn_1',
      workflowId: HARNESS_WORKFLOW_IDS.pipeline,
      modelAllowlist: ['kodo-prose-1'],
      draft: null,
    })
    expect(fake.tracked).toEqual([{ turnId: 'turn_1', chatId: 'chat_1' }])
    expect(fake.replayed).toContain('turn_1')
  })

  test('keeps the draft and reports OpenKodo unavailability without switching mode', async () => {
    fake.responder = (envelope) =>
      reply(envelope, {
        ok: false,
        error: {
          code: 'internal_error',
          message: 'connection "conn_1" rejected: route_provider_not_openkodo',
          detail: { harnessCode: 'route_provider_not_openkodo' },
        },
      })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(false)
    expect(harnessStore.get().draft).toBe('write a scene')
    expect(harnessStore.get().draftStatus).toBe('blocked')
    expect(harnessStore.get().error).toContain('OpenKodo route blocked')
    expect(harnessStore.get().mode).toBe('harness')
  })

  test('keeps the draft when the extension is unavailable', async () => {
    harnessStore.set({
      extensionAvailable: false,
      extensionId: null,
      draft: 'keep me',
      draftChatId: 'chat_1',
    })
    const result = await submitHarnessTurn({
      request: 'keep me',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(false)
    expect(fake.requests).toHaveLength(0)
    expect(harnessStore.get().draft).toBe('keep me')
    expect(harnessStore.get().error).toContain('not available')
  })

  test('accepts a RouterPlus custom connection by its allowlisted endpoint', async () => {
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'turn_started', data: view({ state: 'running' }) })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_routerplus',
      modelAllowlist: ['deepseek/deepseek-v4.1-flash-1214'],
      provider: 'custom',
      apiUrl: 'https://api.routerplus.com/v1',
    })
    expect(result.accepted).toBe(true)
    expect(harnessStore.get().draft).toBe('')
    expect(harnessStore.get().draftStatus).toBe('accepted')
    const start = fake.requests.find((item) => item.command === 'start_turn')
    expect(start?.body).toMatchObject({
      connectionId: 'conn_routerplus',
      modelAllowlist: ['deepseek/deepseek-v4.1-flash-1214'],
    })
  })

  test('accepts an OpenKodo custom connection by its allowlisted endpoint', async () => {
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'turn_started', data: view({ state: 'running' }) })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_openkodo',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'custom',
      apiUrl: 'https://api.openkodo.ai/v1',
    })
    expect(result.accepted).toBe(true)
    expect(harnessStore.get().draft).toBe('')
    expect(harnessStore.get().draftStatus).toBe('accepted')
  })

  test('rejects a custom connection whose endpoint is not allowlisted', async () => {
    harnessStore.set({ draft: 'keep me', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'keep me',
      chatId: 'chat_1',
      connectionId: 'conn_custom',
      modelAllowlist: ['gpt-4o'],
      provider: 'custom',
      apiUrl: 'https://api.example.com/v1',
    })
    expect(result.accepted).toBe(false)
    expect(fake.requests).toHaveLength(0)
    expect(harnessStore.get().draft).toBe('keep me')
    expect(harnessStore.get().draftStatus).toBe('blocked')
    expect(harnessStore.get().error).toContain('allowlisted connection endpoint')
    expect(harnessStore.get().error).toContain('https://api.example.com/v1')
  })

  test('keeps the draft when the active connection has no allowlisted endpoint', async () => {
    harnessStore.set({ draft: 'keep me', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'keep me',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['gpt-4o'],
      provider: 'openai',
    })
    expect(result.accepted).toBe(false)
    expect(fake.requests).toHaveLength(0)
    expect(harnessStore.get().draft).toBe('keep me')
    expect(harnessStore.get().draftStatus).toBe('blocked')
    expect(harnessStore.get().error).toContain('allowlisted connection endpoint')
  })

  test('keeps the draft and reports a backend route rejection for RouterPlus', async () => {
    fake.responder = (envelope) =>
      reply(envelope, {
        ok: false,
        error: {
          code: 'internal_error',
          message: 'connection "conn_routerplus" rejected: route_endpoint_mismatch',
          detail: { harnessCode: 'route_endpoint_mismatch' },
        },
      })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_routerplus',
      modelAllowlist: ['deepseek/deepseek-v4.1-flash-1214'],
      provider: 'custom',
      apiUrl: 'https://api.routerplus.com/v1',
    })
    expect(result.accepted).toBe(false)
    expect(harnessStore.get().draft).toBe('write a scene')
    expect(harnessStore.get().draftStatus).toBe('blocked')
    expect(harnessStore.get().error).toContain('Harness route blocked')
    expect(harnessStore.get().error).toContain('route_endpoint_mismatch')
    expect(harnessStore.get().mode).toBe('harness')
  })

  test('events that arrive before the start reply are kept and merged with the view', async () => {
    fake.emitEvents('turn_1', [event(1), event(2)], 2)
    expect(harnessStore.get().turns.turn_1.events.map((item) => item.sequence)).toEqual([1, 2])
    expect(harnessStore.get().activeTurnId).toBe('turn_1')
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'turn_started', data: view({ state: 'running' }) })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(true)
    expect(harnessStore.get().turns.turn_1.events.map((item) => item.sequence)).toEqual([1, 2])
    expect(harnessStore.get().turns.turn_1.view?.state).toBe('running')
  })

  test('a late start_turn reply after a timeout still clears the draft', async () => {
    fake.responder = () => ({
      reply: null,
      timedOut: true,
      error: 'The harness did not reply in time. Your draft is preserved; retry to resend the same request.',
    })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(false)
    expect(harnessStore.get().draft).toBe('write a scene')
    const envelope = fake.requests.find((item) => item.command === 'start_turn')
    expect(envelope).toBeDefined()
    fake.emitReply({
      protocolVersion: PROTOCOL_VERSION,
      command: 'start_turn',
      correlationId: envelope!.correlationId,
      commandId: envelope!.commandId,
      reply: { ok: true, kind: 'turn_started', data: view({ state: 'running' }) },
      replayed: false,
    })
    expect(harnessStore.get().draft).toBe('')
    expect(harnessStore.get().draftStatus).toBe('accepted')
  })

  test('a late start_turn reply preserves a newer draft', async () => {
    fake.responder = () => ({
      reply: null,
      timedOut: true,
      error: 'The harness did not reply in time. Your draft is preserved; retry to resend the same request.',
    })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(false)
    const envelope = fake.requests.find((item) => item.command === 'start_turn')
    expect(envelope).toBeDefined()
    harnessStore.set({ draft: 'a newer draft', draftChatId: 'chat_1' })
    fake.emitReply({
      protocolVersion: PROTOCOL_VERSION,
      command: 'start_turn',
      correlationId: envelope!.correlationId,
      commandId: envelope!.commandId,
      reply: { ok: true, kind: 'turn_started', data: view({ state: 'running' }) },
      replayed: false,
    })
    expect(harnessStore.get().draft).toBe('a newer draft')
    expect(harnessStore.get().draftChatId).toBe('chat_1')
  })
})

describe('normal-send fallback', () => {
  test('the feature flag off routes to normal even if the mode preference is harness', () => {
    expect(submissionRoute({ enabled: false, mode: 'harness' })).toBe('normal')
    expect(submissionRoute({ enabled: true, mode: 'normal' })).toBe('normal')
    expect(submissionRoute({ enabled: true, mode: 'harness' })).toBe('harness')
  })

  test('normal mode does not call the harness client', async () => {
    harnessStore.set({ mode: 'normal', draft: 'normal draft', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'normal draft',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(false)
    expect(fake.requests).toHaveLength(0)
    expect(harnessStore.get().draft).toBe('normal draft')
    expect(harnessStore.get().mode).toBe('normal')
  })
})

describe('approval state', () => {
  test('approve sends the approval id and updates the turn view', async () => {
    fake.responder = (envelope) =>
      reply(envelope, {
        ok: true,
        kind: 'decision_recorded',
        data: view({ state: 'running', approvalId: null }),
      })
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: { turn_1: turnState({ state: 'awaiting_approval', approvalId: 'approval_1' }) },
    })
    await approve('turn_1', 'approval_1', 'looks good')
    expect(fake.warmCalls).toContain('chat_1')
    const request = fake.requests.find((item) => item.command === 'approve')
    expect(request?.body).toEqual({ turnId: 'turn_1', approvalId: 'approval_1', note: 'looks good' })
    expect(harnessStore.get().turns.turn_1.view?.state).toBe('running')
    expect(harnessStore.get().turns.turn_1.pendingAction).toBeNull()
  })

  test('reject sends the rejection and keeps the turn state', async () => {
    fake.responder = (envelope) =>
      reply(envelope, {
        ok: true,
        kind: 'decision_recorded',
        data: view({ state: 'failed', reason: 'approval denied' }),
      })
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: { turn_1: turnState({ state: 'awaiting_approval', approvalId: 'approval_1' }) },
    })
    await reject('turn_1', 'approval_1', null)
    const request = fake.requests.find((item) => item.command === 'reject')
    expect(request?.body).toEqual({ turnId: 'turn_1', approvalId: 'approval_1', note: null })
    expect(harnessStore.get().turns.turn_1.view?.state).toBe('failed')
  })
})

describe('turn controls', () => {
  test('stopTurn sends stop_turn and updates the view', async () => {
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'stopped', data: view({ state: 'cancelled' }) })
    harnessStore.set({ activeTurnId: 'turn_1', turns: { turn_1: turnState() } })
    await stopTurn('turn_1')
    const request = fake.requests.find((item) => item.command === 'stop_turn')
    expect(request?.body).toEqual({ turnId: 'turn_1', reason: 'stopped by user' })
    expect(harnessStore.get().turns.turn_1.view?.state).toBe('cancelled')
  })

  test('retryBlocked sends retry_blocked and updates the view', async () => {
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'retried', data: view({ state: 'running' }) })
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: { turn_1: turnState({ state: 'blocked', reason: 'route_provider_not_openkodo' }) },
    })
    await retryBlocked('turn_1')
    expect(fake.warmCalls).toContain('chat_1')
    const request = fake.requests.find((item) => item.command === 'retry_blocked')
    expect(request?.body).toEqual({ turnId: 'turn_1', stepId: null })
    expect(harnessStore.get().turns.turn_1.view?.state).toBe('running')
  })
})

describe('replay merging', () => {
  test('merges replayed events by sequence and advances the cursor', () => {
    harnessStore.set({ activeTurnId: 'turn_1', turns: { turn_1: turnState() } })
    fake.emitEvents('turn_1', [event(2), event(1)], 2)
    expect(harnessStore.get().turns.turn_1.events.map((item) => item.sequence)).toEqual([1, 2])
    expect(harnessStore.get().turns.turn_1.lastSequence).toBe(2)
    fake.emitEvents('turn_1', [event(2), event(3)], 3)
    expect(harnessStore.get().turns.turn_1.events.map((item) => item.sequence)).toEqual([1, 2, 3])
    expect(harnessStore.get().turns.turn_1.lastSequence).toBe(3)
  })

  test('refreshTurns selects a running turn and replays it', async () => {
    const summaries: TurnSummary[] = [
      { turnId: 'turn_1', state: 'running', createdAt: '', committed: false, request: 'write a scene' },
    ]
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: summaries })
      }
      if (envelope.command === 'get_turn') {
        return reply(envelope, { ok: true, kind: 'turn_state', data: view({ state: 'running' }) })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    await refreshTurns('chat_1')
    expect(harnessStore.get().recentTurns).toHaveLength(1)
    expect(harnessStore.get().activeTurnId).toBe('turn_1')
    expect(fake.replayed).toContain('turn_1')
  })
})

describe('live events', () => {
  test('a live approval event refreshes the turn view', async () => {
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: { turn_1: turnState({ state: 'running' }) },
    })
    fake.responder = (envelope) => {
      if (envelope.command === 'get_turn') {
        return reply(envelope, {
          ok: true,
          kind: 'turn_state',
          data: view({ state: 'awaiting_approval', approvalId: 'approval_1' }),
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    fake.emitEvents('turn_1', [event(1, 'approval.requested')], 1)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(harnessStore.get().turns.turn_1.view?.state).toBe('awaiting_approval')
    expect(harnessStore.get().turns.turn_1.view?.approvalId).toBe('approval_1')
  })

  test('a live terminal event refreshes the turn view to completed', async () => {
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: { turn_1: turnState({ state: 'running' }) },
    })
    fake.responder = (envelope) => {
      if (envelope.command === 'get_turn') {
        return reply(envelope, {
          ok: true,
          kind: 'turn_state',
          data: view({ state: 'completed', committed: true }),
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    fake.emitEvents('turn_1', [event(1, 'turn.completed')], 1)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(harnessStore.get().turns.turn_1.view?.state).toBe('completed')
    expect(harnessStore.get().turns.turn_1.terminal).toBe(true)
  })
})

describe('active turn switching', () => {
  test('a new turn becomes active after the previous turn is terminal', async () => {
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: {
        turn_1: { ...turnState({ state: 'completed' }), terminal: true },
      },
    })
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      if (envelope.command === 'start_turn') {
        return reply(envelope, {
          ok: true,
          kind: 'turn_started',
          data: view({ turnId: 'turn_2', state: 'running' }),
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    const result = await submitHarnessTurn({
      request: 'second turn',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(true)
    expect(harnessStore.get().activeTurnId).toBe('turn_2')
  })

  test('refreshTurns does not early-return when the active turn is terminal', async () => {
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: {
        turn_1: { ...turnState({ state: 'completed' }), terminal: true },
      },
    })
    const summaries: TurnSummary[] = [
      { turnId: 'turn_2', state: 'running', createdAt: '', committed: false, request: 'next' },
    ]
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: summaries })
      }
      if (envelope.command === 'get_turn') {
        return reply(envelope, {
          ok: true,
          kind: 'turn_state',
          data: view({ turnId: 'turn_2', state: 'running' }),
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    await refreshTurns('chat_1')
    expect(harnessStore.get().activeTurnId).toBe('turn_2')
  })
})

describe('pending starts', () => {
  test('an in-progress start error keeps the same envelope for a retry', async () => {
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      if (envelope.command === 'start_turn') {
        return reply(envelope, {
          ok: false,
          error: { code: 'internal_error', message: 'the original command is still in progress; retry shortly' },
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const input = {
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    }
    const first = await submitHarnessTurn(input)
    expect(first.accepted).toBe(false)
    const second = await submitHarnessTurn(input)
    expect(second.accepted).toBe(false)
    const starts = fake.requests.filter((item) => item.command === 'start_turn')
    expect(starts).toHaveLength(2)
    expect(starts[0].correlationId).toBe(starts[1].correlationId)
    expect(starts[0].commandId).toBe(starts[1].commandId)
    expect(starts[0].idempotencyKey).toBe(starts[1].idempotencyKey)
  })

  test('a late reply for a replaced start is still handled', async () => {
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      return {
        reply: null,
        timedOut: true,
        error: 'The harness did not reply in time. Your draft is preserved; retry to resend the same request.',
      }
    }
    harnessStore.set({ draft: 'first request', draftChatId: 'chat_1' })
    await submitHarnessTurn({
      request: 'first request',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    const firstStart = fake.requests.find((item) => item.command === 'start_turn')
    expect(firstStart).toBeDefined()
    harnessStore.set({ draft: 'second request', draftChatId: 'chat_1' })
    await submitHarnessTurn({
      request: 'second request',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    fake.emitReply({
      protocolVersion: PROTOCOL_VERSION,
      command: 'start_turn',
      correlationId: firstStart!.correlationId,
      commandId: firstStart!.commandId,
      reply: { ok: true, kind: 'turn_started', data: view({ turnId: 'turn_1', state: 'running' }) },
      replayed: false,
    })
    expect(harnessStore.get().turns.turn_1?.view?.state).toBe('running')
  })

  test('a reply with the right correlation id but wrong command id is ignored', async () => {
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      return {
        reply: null,
        timedOut: true,
        error: 'The harness did not reply in time. Your draft is preserved; retry to resend the same request.',
      }
    }
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    const envelope = fake.requests.find((item) => item.command === 'start_turn')
    expect(envelope).toBeDefined()
    fake.emitReply({
      protocolVersion: PROTOCOL_VERSION,
      command: 'start_turn',
      correlationId: envelope!.correlationId,
      commandId: 'wrong_command',
      reply: { ok: true, kind: 'turn_started', data: view({ state: 'running' }) },
      replayed: false,
    })
    expect(harnessStore.get().draft).toBe('write a scene')
    expect(harnessStore.get().turns.turn_1).toBeUndefined()
    fake.emitReply({
      protocolVersion: PROTOCOL_VERSION,
      command: 'start_turn',
      correlationId: envelope!.correlationId,
      commandId: envelope!.commandId,
      reply: { ok: true, kind: 'turn_started', data: view({ state: 'running' }) },
      replayed: false,
    })
    expect(harnessStore.get().draft).toBe('')
  })

  test('a backend already-running rejection is surfaced and reconciled', async () => {
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      if (envelope.command === 'start_turn') {
        return reply(envelope, {
          ok: false,
          error: { code: 'internal_error', message: 'a harness turn is already running in this chat' },
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(false)
    expect(result.error).toContain('already running')
    expect(harnessStore.get().draft).toBe('write a scene')
    expect(harnessStore.get().draftStatus).toBe('error')
    await new Promise((resolve) => setTimeout(resolve, 0))
    const lists = fake.requests.filter((item) => item.command === 'list_turns')
    expect(lists.length).toBeGreaterThanOrEqual(2)
  })
})

describe('chat switching', () => {
  test('a chat switch during submit preserves the new chat draft', async () => {
    const list = deferred<RequestResult>()
    const start = deferred<RequestResult>()
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') return list.promise
      if (envelope.command === 'start_turn') return start.promise
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    harnessStore.set({ draft: 'first chat draft', draftChatId: 'chat_1' })
    const pending = submitHarnessTurn({
      request: 'first chat draft',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    const listEnvelope = fake.requests.find((item) => item.command === 'list_turns')
    expect(listEnvelope).toBeDefined()
    setHarnessChat('chat_2')
    setHarnessDraft('second chat draft', 'chat_2')
    list.resolve(reply(listEnvelope!, { ok: true, kind: 'turn_list', data: [] }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const startEnvelope = fake.requests.find((item) => item.command === 'start_turn')
    expect(startEnvelope).toBeDefined()
    start.resolve(
      reply(startEnvelope!, {
        ok: true,
        kind: 'turn_started',
        data: view({ state: 'running' }),
      }),
    )
    const result = await pending
    expect(result.accepted).toBe(true)
    expect(harnessStore.get().draft).toBe('second chat draft')
    expect(harnessStore.get().draftChatId).toBe('chat_2')
  })

  test('a stale refreshTurns response after a chat switch is ignored', async () => {
    const list = deferred<RequestResult>()
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') return list.promise
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    const pending = refreshTurns('chat_1')
    const listEnvelope = fake.requests.find((item) => item.command === 'list_turns')
    expect(listEnvelope).toBeDefined()
    setHarnessChat('chat_2')
    list.resolve(
      reply(listEnvelope!, {
        ok: true,
        kind: 'turn_list',
        data: [{ turnId: 'turn_1', state: 'running', createdAt: '', committed: false, request: 'old' }],
      }),
    )
    await pending
    expect(harnessStore.get().recentTurns).toEqual([])
    expect(harnessStore.get().activeTurnId).toBeNull()
  })

  test('selectTurn ignores a turn from another chat', () => {
    setHarnessChat('chat_2')
    selectTurn('turn_1', 'chat_1')
    expect(harnessStore.get().activeTurnId).toBeNull()
  })
})

describe('per-chat mode', () => {
  test('switching mode and chat sends set_chat_mode to the extension', () => {
    setHarnessMode('normal')
    const normal = fake.requests.find((item) => item.command === 'set_chat_mode')
    expect(normal?.body).toEqual({ chatId: 'chat_1', enabled: false })
    setHarnessChat('chat_2')
    const chatSwitch = fake.requests.filter((item) => item.command === 'set_chat_mode').at(-1)
    expect(chatSwitch?.body).toEqual({ chatId: 'chat_2', enabled: false })
    setHarnessMode('harness')
    const harness = fake.requests.filter((item) => item.command === 'set_chat_mode').at(-1)
    expect(harness?.body).toEqual({ chatId: 'chat_2', enabled: true })
  })
})

describe('workflow selection', () => {
  test('defaults to the creative pipeline and sends it in start_turn', async () => {
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'turn_started', data: view({ state: 'running' }) })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    expect(harnessStore.get().workflowId).toBe(HARNESS_WORKFLOW_IDS.pipeline)
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(true)
    const start = fake.requests.find((item) => item.command === 'start_turn')
    expect(start?.body).toMatchObject({ workflowId: HARNESS_WORKFLOW_IDS.pipeline })
  })

  test('selecting Default sends the fallback workflow id', async () => {
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'turn_started', data: view({ state: 'running' }) })
    setHarnessWorkflow(HARNESS_WORKFLOW_IDS.default)
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    const result = await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    expect(result.accepted).toBe(true)
    const start = fake.requests.find((item) => item.command === 'start_turn')
    expect(start?.body).toMatchObject({ workflowId: HARNESS_WORKFLOW_IDS.default })
  })

  test('an explicit workflow override wins for that turn only', async () => {
    fake.responder = (envelope) =>
      reply(envelope, { ok: true, kind: 'turn_started', data: view({ state: 'running' }) })
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
      workflowId: HARNESS_WORKFLOW_IDS.default,
    })
    const start = fake.requests.find((item) => item.command === 'start_turn')
    expect(start?.body).toMatchObject({ workflowId: HARNESS_WORKFLOW_IDS.default })
    expect(harnessStore.get().workflowId).toBe(HARNESS_WORKFLOW_IDS.pipeline)
  })

  test('a retry with a different workflow does not reuse the old envelope', async () => {
    fake.responder = (envelope) => {
      if (envelope.command === 'list_turns') {
        return reply(envelope, { ok: true, kind: 'turn_list', data: [] })
      }
      return {
        reply: null,
        timedOut: true,
        error: 'The harness did not reply in time. Your draft is preserved; retry to resend the same request.',
      }
    }
    harnessStore.set({ draft: 'write a scene', draftChatId: 'chat_1' })
    await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    setHarnessWorkflow(HARNESS_WORKFLOW_IDS.default)
    await submitHarnessTurn({
      request: 'write a scene',
      chatId: 'chat_1',
      connectionId: 'conn_1',
      modelAllowlist: ['kodo-prose-1'],
      provider: 'openkodo',
    })
    const starts = fake.requests.filter((item) => item.command === 'start_turn')
    expect(starts).toHaveLength(2)
    expect(starts[0].body).toMatchObject({ workflowId: HARNESS_WORKFLOW_IDS.pipeline })
    expect(starts[1].body).toMatchObject({ workflowId: HARNESS_WORKFLOW_IDS.default })
    expect(starts[0].correlationId).not.toBe(starts[1].correlationId)
  })
})

describe('commit notification', () => {
  test('a commit.finished event notifies the commit listener once', () => {
    const commits: Array<{ chatId: string; turnId: string }> = []
    setHarnessCommitListener((chatId, turnId) => commits.push({ chatId, turnId }))
    harnessStore.set({ activeTurnId: 'turn_1', turns: { turn_1: turnState() } })
    fake.emitEvents('turn_1', [event(1, 'commit.finished')], 1)
    fake.emitEvents('turn_1', [event(2, 'commit.finished')], 2)
    expect(commits).toEqual([{ chatId: 'chat_1', turnId: 'turn_1' }])
  })

  test('a committed turn view notifies the commit listener', async () => {
    const commits: Array<{ chatId: string; turnId: string }> = []
    setHarnessCommitListener((chatId, turnId) => commits.push({ chatId, turnId }))
    harnessStore.set({ activeTurnId: 'turn_1', turns: { turn_1: turnState() } })
    fake.responder = (envelope) => {
      if (envelope.command === 'get_turn') {
        return reply(envelope, {
          ok: true,
          kind: 'turn_state',
          data: view({ state: 'completed', committed: true }),
        })
      }
      return { reply: null, timedOut: false, error: 'unexpected' }
    }
    fake.emitEvents('turn_1', [event(1, 'turn.completed')], 1)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(commits).toEqual([{ chatId: 'chat_1', turnId: 'turn_1' }])
  })
})
