/**
 * Frontend protocol parsing and envelope construction.
 *
 * The wire contract is the extension's `wiring/protocol.ts`. These tests pin
 * the parts the browser relies on: correlation ids survive a round trip, a
 * malformed reply is rejected rather than guessed at, and the OpenKodo refusal
 * is recognised so the UI can show it as a blocked state.
 */

import { describe, expect, test } from 'bun:test'
import {
  PROTOCOL_VERSION,
  buildEnvelope,
  isActiveState,
  isOpenKodoError,
  parseEventFrame,
  parseHarnessEvent,
  parseReplyEnvelope,
  type TurnView,
} from '../../src/harness/protocol'

function view(overrides: Partial<TurnView> = {}): TurnView {
  return {
    turnId: 'turn_1',
    runId: 'run_1',
    chatId: 'chat_1',
    state: 'running',
    step: { index: 0, total: 4, kind: 'plan', state: 'running' },
    draft: null,
    approvalId: null,
    approval: null,
    reason: null,
    lastEventSequence: 0,
    committed: false,
    ...overrides,
  }
}

describe('buildEnvelope', () => {
  test('carries the protocol version, correlation, command and idempotency ids', () => {
    const envelope = buildEnvelope({
      command: 'start_turn',
      chatId: 'chat_1',
      body: { request: 'write a scene' },
    })
    expect(envelope.protocolVersion).toBe(PROTOCOL_VERSION)
    expect(envelope.command).toBe('start_turn')
    expect(envelope.chatId).toBe('chat_1')
    expect(envelope.correlationId.length).toBeGreaterThan(0)
    expect(envelope.commandId.length).toBeGreaterThan(0)
    expect(envelope.idempotencyKey.length).toBeGreaterThan(0)
    expect(envelope.body).toEqual({ request: 'write a scene' })
  })

  test('reuses supplied ids so a retry is the same logical command', () => {
    const envelope = buildEnvelope({
      command: 'start_turn',
      chatId: 'chat_1',
      body: null,
      correlationId: 'corr_1',
      commandId: 'cmd_1',
      idempotencyKey: 'idem_1',
    })
    expect(envelope.correlationId).toBe('corr_1')
    expect(envelope.commandId).toBe('cmd_1')
    expect(envelope.idempotencyKey).toBe('idem_1')
  })
})

describe('parseReplyEnvelope', () => {
  test('parses a correlated turn_started reply', () => {
    const parsed = parseReplyEnvelope({
      protocolVersion: 1,
      command: 'start_turn',
      correlationId: 'corr_1',
      commandId: 'cmd_1',
      reply: { ok: true, kind: 'turn_started', data: view() },
      replayed: false,
    })
    expect(parsed).not.toBeNull()
    expect(parsed?.correlationId).toBe('corr_1')
    expect(parsed?.commandId).toBe('cmd_1')
    expect(parsed?.reply.ok).toBe(true)
    if (parsed?.reply.ok && parsed.reply.kind === 'turn_started') {
      expect(parsed.reply.data.turnId).toBe('turn_1')
    }
  })

  test('parses a typed error reply', () => {
    const parsed = parseReplyEnvelope({
      protocolVersion: 1,
      command: 'start_turn',
      correlationId: 'corr_1',
      commandId: 'cmd_1',
      reply: {
        ok: false,
        error: {
          code: 'internal_error',
          message: 'connection "conn_1" rejected: route_provider_not_openkodo',
          detail: { harnessCode: 'route_provider_not_openkodo' },
        },
      },
      replayed: false,
    })
    expect(parsed?.reply.ok).toBe(false)
    if (parsed && !parsed.reply.ok) {
      expect(parsed.reply.error.code).toBe('internal_error')
      expect(parsed.reply.error.detail?.harnessCode).toBe('route_provider_not_openkodo')
    }
  })

  test('rejects a reply without a correlation id', () => {
    expect(
      parseReplyEnvelope({
        command: 'start_turn',
        commandId: 'cmd_1',
        reply: { ok: true, kind: 'turn_started', data: view() },
      }),
    ).toBeNull()
  })

  test('rejects a reply with an unknown kind', () => {
    expect(
      parseReplyEnvelope({
        command: 'start_turn',
        correlationId: 'corr_1',
        commandId: 'cmd_1',
        reply: { ok: true, kind: 'invented', data: view() },
      }),
    ).toBeNull()
  })

  test('keeps the backend approval title and detail on the turn view', () => {
    const parsed = parseReplyEnvelope({
      protocolVersion: 1,
      command: 'get_turn',
      correlationId: 'corr_1',
      commandId: 'cmd_1',
      reply: {
        ok: true,
        kind: 'turn_state',
        data: view({
          state: 'awaiting_approval',
          approvalId: 'approval_1',
          approval: {
            id: 'approval_1',
            title: 'Approve destructive change',
            detail: 'This will delete three files.',
            payload: { files: 3 },
            requestedAt: '2026-01-01T00:00:00.000Z',
          },
        }),
      },
      replayed: false,
    })
    expect(parsed?.reply.ok).toBe(true)
    if (parsed?.reply.ok && parsed.reply.kind === 'turn_state') {
      expect(parsed.reply.data.approval).toEqual({
        id: 'approval_1',
        title: 'Approve destructive change',
        detail: 'This will delete three files.',
        payload: { files: 3 },
        requestedAt: '2026-01-01T00:00:00.000Z',
      })
    }
  })
})

describe('isActiveState', () => {
  test('treats a blocked turn as active so it can be stopped', () => {
    expect(isActiveState('blocked')).toBe(true)
    expect(isActiveState('running')).toBe(true)
    expect(isActiveState('completed')).toBe(false)
    expect(isActiveState('failed')).toBe(false)
  })
})

describe('parseEventFrame', () => {
  test('parses a live event frame', () => {
    const frame = parseEventFrame({
      protocolVersion: 1,
      kind: 'event',
      turnId: 'turn_1',
      events: [{ sequence: 1, type: 'step.started', turnId: 'turn_1' }],
      nextSequence: 1,
    })
    expect(frame?.turnId).toBe('turn_1')
    expect(frame?.events).toHaveLength(1)
    expect(frame?.nextSequence).toBe(1)
  })

  test('rejects a non-event payload', () => {
    expect(parseEventFrame({ kind: 'reply', turnId: 'turn_1', events: [], nextSequence: 0 })).toBeNull()
  })
})

describe('parseHarnessEvent', () => {
  test('parses a durable event', () => {
    const event = parseHarnessEvent({
      kind: 'event',
      id: 'event_1',
      runId: 'run_1',
      turnId: 'turn_1',
      sequence: 3,
      type: 'step.completed',
      stepId: 'step_1',
      attempt: 1,
      at: '2026-01-01T00:00:00.000Z',
      data: { output: { plan: 'plan' } },
      commandKey: null,
    })
    expect(event?.sequence).toBe(3)
    expect(event?.type).toBe('step.completed')
    expect(event?.stepId).toBe('step_1')
  })

  test('rejects a sequence below one', () => {
    expect(parseHarnessEvent({ sequence: 0, type: 'step.started', turnId: 'turn_1' })).toBeNull()
  })
})

describe('isOpenKodoError', () => {
  test('detects the route policy refusal', () => {
    expect(
      isOpenKodoError({
        code: 'internal_error',
        message: 'connection "conn_1" rejected: route_provider_not_openkodo',
        detail: { harnessCode: 'route_provider_not_openkodo' },
      }),
    ).toBe(true)
    expect(isOpenKodoError('OpenKodo is not configured')).toBe(true)
  })

  test('does not flag an unrelated error', () => {
    expect(isOpenKodoError({ code: 'invalid_body', message: 'turnId is required' })).toBe(false)
    expect(isOpenKodoError(null)).toBe(false)
  })
})
