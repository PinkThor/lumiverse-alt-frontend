/**
 * Harness client: correlation, idempotent retries, replay cursor and reconnect.
 *
 * The transport is a fake socket so the tests can decide exactly when a reply
 * or a live frame arrives. The client must never resolve a request from an
 * uncorrelated frame, and it must replay from its cursor after a reconnect
 * instead of trusting that live frames arrived.
 */

import { describe, expect, test } from 'bun:test'
import { HarnessClient, type HarnessTransport } from '../../src/harness/client'
import {
  PROTOCOL_VERSION,
  buildEnvelope,
  type CommandEnvelope,
  type CommandReply,
  type EventFrame,
  type HarnessEvent,
  type ReplyEnvelope,
  type TurnView,
} from '../../src/harness/protocol'
import type { WsStatus } from '../../src/ws/client'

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

function replyEnvelope(envelope: CommandEnvelope, reply: CommandReply): ReplyEnvelope {
  return {
    protocolVersion: PROTOCOL_VERSION,
    command: envelope.command,
    correlationId: envelope.correlationId,
    commandId: envelope.commandId,
    reply,
    replayed: false,
  }
}

function frontendMessage(data: unknown, extensionId = 'ext_1') {
  return { extensionId, identifier: 'lumiverse_harness', data }
}

function frame(turnId: string, events: HarnessEvent[], nextSequence: number): EventFrame {
  return { protocolVersion: PROTOCOL_VERSION, kind: 'event', turnId, events, nextSequence }
}

function payloads(transport: FakeTransport): CommandEnvelope[] {
  return transport.sent.map((message) => (message as { payload: CommandEnvelope }).payload)
}

describe('correlation', () => {
  test('sends SPINDLE_BACKEND_MSG with the extension id and resolves only the matching reply', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({ transport, getExtensionId: () => 'ext_1', timeoutMs: 1000 })
    client.start()
    const envelope = buildEnvelope({ command: 'get_turn', chatId: 'chat_1', body: { turnId: 'turn_1' } })
    const promise = client.request(envelope)
    expect(transport.sent).toHaveLength(1)
    const sent = transport.sent[0] as { type: string; extensionId: string; payload: CommandEnvelope }
    expect(sent.type).toBe('SPINDLE_BACKEND_MSG')
    expect(sent.extensionId).toBe('ext_1')
    expect(sent.payload).toEqual(envelope)

    let settled = false
    void promise.then(() => {
      settled = true
    })
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage({
        ...replyEnvelope(envelope, { ok: true, kind: 'turn_state', data: view() }),
        correlationId: 'other_correlation',
      }),
    )
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage({
        ...replyEnvelope(envelope, { ok: true, kind: 'turn_state', data: view() }),
        commandId: 'other_command',
      }),
    )
    await Promise.resolve()
    expect(settled).toBe(false)

    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(replyEnvelope(envelope, { ok: true, kind: 'turn_state', data: view() })),
    )
    const result = await promise
    expect(result.reply?.ok).toBe(true)
    client.stop()
  })

  test('ignores frames addressed to another extension', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({ transport, getExtensionId: () => 'ext_1', timeoutMs: 1000 })
    client.start()
    const envelope = buildEnvelope({ command: 'get_turn', chatId: 'chat_1', body: { turnId: 'turn_1' } })
    const promise = client.request(envelope)
    let settled = false
    void promise.then(() => {
      settled = true
    })
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      {
        extensionId: 'other_ext',
        identifier: 'other_extension',
        data: replyEnvelope(envelope, { ok: true, kind: 'turn_state', data: view() }),
      },
    )
    await Promise.resolve()
    expect(settled).toBe(false)
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(replyEnvelope(envelope, { ok: true, kind: 'turn_state', data: view() })),
    )
    expect((await promise).reply?.ok).toBe(true)
    client.stop()
  })
})

describe('idempotency and retries', () => {
  test('retries the same envelope when the backend says the original is still in progress', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({ transport, getExtensionId: () => 'ext_1', timeoutMs: 1000, retryDelayMs: 0 })
    client.start()
    const envelope = buildEnvelope({ command: 'start_turn', chatId: 'chat_1', body: { request: 'x' } })
    const promise = client.request(envelope)
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(
        replyEnvelope(envelope, {
          ok: false,
          error: { code: 'internal_error', message: 'the original command is still in progress; retry shortly' },
        }),
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    const sent = payloads(transport)
    expect(sent.length).toBe(2)
    expect(sent[0].idempotencyKey).toBe(sent[1].idempotencyKey)
    expect(sent[0].correlationId).toBe(sent[1].correlationId)
    expect(sent[0].commandId).toBe(sent[1].commandId)

    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(replyEnvelope(envelope, { ok: true, kind: 'turn_started', data: view() })),
    )
    expect((await promise).reply?.ok).toBe(true)
    client.stop()
  })

  test('retries the same envelope after a timeout', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({
      transport,
      getExtensionId: () => 'ext_1',
      timeoutMs: 40,
      retryDelayMs: 0,
      maxAttempts: 2,
    })
    client.start()
    const envelope = buildEnvelope({ command: 'start_turn', chatId: 'chat_1', body: { request: 'x' } })
    const promise = client.request(envelope)
    await new Promise((resolve) => setTimeout(resolve, 60))
    const sent = payloads(transport)
    expect(sent.length).toBe(2)
    expect(sent[0].idempotencyKey).toBe(sent[1].idempotencyKey)
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(replyEnvelope(envelope, { ok: true, kind: 'turn_started', data: view() })),
    )
    expect((await promise).reply?.ok).toBe(true)
    client.stop()
  })

  test('queues a command while the socket is closed and flushes it on open', async () => {
    const transport = new FakeTransport()
    transport.status = 'disconnected'
    const client = new HarnessClient({ transport, getExtensionId: () => 'ext_1', timeoutMs: 1000 })
    client.start()
    const envelope = buildEnvelope({ command: 'list_turns', chatId: 'chat_1', body: { limit: 20 } })
    const promise = client.request(envelope)
    expect(transport.sent).toHaveLength(0)
    transport.emitStatus('open')
    expect(transport.sent).toHaveLength(1)
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(replyEnvelope(envelope, { ok: true, kind: 'turn_list', data: [] })),
    )
    expect((await promise).reply?.ok).toBe(true)
    client.stop()
  })
})

describe('replay cursor', () => {
  test('replays from the last contiguous cursor after a gap and after reconnect', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({ transport, getExtensionId: () => 'ext_1', timeoutMs: 1000 })
    const batches: Array<{ turnId: string; sequences: number[]; nextSequence: number }> = []
    client.subscribe({
      onEvents: (turnId, _chatId, events, nextSequence) => {
        batches.push({ turnId, sequences: events.map((item) => item.sequence), nextSequence })
      },
    })
    client.start()
    client.trackTurn('turn_1', 'chat_1')

    transport.emit('SPINDLE_FRONTEND_MSG', frontendMessage(frame('turn_1', [event(1), event(2)], 2)))
    expect(client.getCursor('turn_1')).toBe(2)

    // Sequence 4 arrives without 3: the client must replay from 2, not skip to 4.
    transport.emit('SPINDLE_FRONTEND_MSG', frontendMessage(frame('turn_1', [event(4)], 4)))
    const replay = payloads(transport).find((item) => item.command === 'replay_events')
    expect(replay).toBeDefined()
    expect(replay?.body).toEqual({ turnId: 'turn_1', afterSequence: 2 })
    expect(client.getCursor('turn_1')).toBe(2)

    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(
        replyEnvelope(replay as CommandEnvelope, {
          ok: true,
          kind: 'events',
          data: { turnId: 'turn_1', events: [event(3), event(4)], nextSequence: 4, terminal: false },
        }),
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(client.getCursor('turn_1')).toBe(4)
    expect(batches.some((batch) => batch.sequences.join(',') === '3,4')).toBe(true)

    // Reconnect: replay from the cursor instead of relying on live frames.
    transport.emitStatus('disconnected')
    transport.emitStatus('open')
    const replays = payloads(transport).filter((item) => item.command === 'replay_events')
    expect(replays.length).toBeGreaterThanOrEqual(2)
    expect(replays[replays.length - 1].body).toEqual({ turnId: 'turn_1', afterSequence: 4 })
    client.stop()
  })

  test('a terminal event stops reconnect replay for that turn', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({ transport, getExtensionId: () => 'ext_1', timeoutMs: 1000 })
    client.start()
    client.trackTurn('turn_1', 'chat_1')
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(frame('turn_1', [event(1, 'run.completed')], 1)),
    )
    const before = payloads(transport).filter((item) => item.command === 'replay_events').length
    transport.emitStatus('disconnected')
    transport.emitStatus('open')
    const after = payloads(transport).filter((item) => item.command === 'replay_events').length
    expect(after).toBe(before)
    client.stop()
  })

  test('emits only the contiguous prefix of a live frame with an internal gap', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({ transport, getExtensionId: () => 'ext_1', timeoutMs: 1000 })
    const batches: Array<{ sequences: number[]; nextSequence: number }> = []
    client.subscribe({
      onEvents: (_turnId, _chatId, events, nextSequence) => {
        batches.push({ sequences: events.map((item) => item.sequence), nextSequence })
      },
    })
    client.start()
    client.trackTurn('turn_1', 'chat_1')
    transport.emit('SPINDLE_FRONTEND_MSG', frontendMessage(frame('turn_1', [event(1), event(2)], 2)))
    expect(client.getCursor('turn_1')).toBe(2)
    batches.length = 0

    // 3 and 5 arrive together; 4 is missing. Only 3 is contiguous.
    transport.emit('SPINDLE_FRONTEND_MSG', frontendMessage(frame('turn_1', [event(3), event(5)], 5)))
    expect(batches).toEqual([{ sequences: [3], nextSequence: 3 }])
    expect(client.getCursor('turn_1')).toBe(3)
    const replay = payloads(transport).find((item) => item.command === 'replay_events')
    expect(replay?.body).toEqual({ turnId: 'turn_1', afterSequence: 3 })

    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(
        replyEnvelope(replay as CommandEnvelope, {
          ok: true,
          kind: 'events',
          data: { turnId: 'turn_1', events: [event(4), event(5)], nextSequence: 5, terminal: false },
        }),
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(client.getCursor('turn_1')).toBe(5)
    expect(batches.some((batch) => batch.sequences.join(',') === '4,5')).toBe(true)
    client.stop()
  })

  test('emits only the contiguous prefix of a replay page with an internal gap', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({ transport, getExtensionId: () => 'ext_1', timeoutMs: 1000 })
    const batches: Array<{ sequences: number[]; nextSequence: number }> = []
    client.subscribe({
      onEvents: (_turnId, _chatId, events, nextSequence) => {
        batches.push({ sequences: events.map((item) => item.sequence), nextSequence })
      },
    })
    client.start()
    client.trackTurn('turn_1', 'chat_1')
    const replayPromise = client.replayTurn('turn_1')
    const firstReplay = payloads(transport).find((item) => item.command === 'replay_events')
    expect(firstReplay).toBeDefined()
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(
        replyEnvelope(firstReplay as CommandEnvelope, {
          ok: true,
          kind: 'events',
          data: { turnId: 'turn_1', events: [event(1), event(3)], nextSequence: 3, terminal: false },
        }),
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(batches).toEqual([{ sequences: [1], nextSequence: 1 }])
    expect(client.getCursor('turn_1')).toBe(1)
    const replays = payloads(transport).filter((item) => item.command === 'replay_events')
    expect(replays).toHaveLength(2)
    expect(replays[1].body).toEqual({ turnId: 'turn_1', afterSequence: 1 })
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      frontendMessage(
        replyEnvelope(replays[1], {
          ok: true,
          kind: 'events',
          data: { turnId: 'turn_1', events: [event(2), event(3)], nextSequence: 3, terminal: false },
        }),
      ),
    )
    await replayPromise
    expect(client.getCursor('turn_1')).toBe(3)
    expect(batches.some((batch) => batch.sequences.join(',') === '2,3')).toBe(true)
    client.stop()
  })
})
