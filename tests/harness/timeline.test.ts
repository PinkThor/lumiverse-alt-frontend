/**
 * Timeline projection: ordered steps, artifacts, tool calls, approvals,
 * blocked/error states and the final commit status.
 */

import { describe, expect, test } from 'bun:test'
import { deriveTimeline } from '../../src/harness/timeline'
import type { HarnessEvent, JsonValue, TurnView } from '../../src/harness/protocol'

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

function event(
  sequence: number,
  type: string,
  stepId: string | null = null,
  data: JsonValue = null,
  attempt: number | null = 1,
): HarnessEvent {
  return {
    kind: 'event',
    id: `event_${sequence}`,
    runId: 'run_1',
    turnId: 'turn_1',
    sequence,
    type,
    stepId,
    attempt,
    at: '2026-01-01T00:00:00.000Z',
    data,
    commandKey: null,
  }
}

describe('steps', () => {
  test('orders steps by first event and maps statuses', () => {
    const events = [
      event(1, 'step.prepared', 'step_1'),
      event(2, 'step.started', 'step_1'),
      event(3, 'step.completed', 'step_1', { output: { request: 'x' } }),
      event(4, 'step.prepared', 'step_2'),
      event(5, 'step.started', 'step_2'),
      event(6, 'step.completed', 'step_2', { output: { plan: 'plan' } }),
      event(7, 'step.started', 'step_3'),
      event(8, 'step.blocked', 'step_3', { message: 'route_provider_not_openkodo' }),
    ]
    const timeline = deriveTimeline(null, events)
    expect(timeline.steps.map((step) => step.label)).toEqual(['Intake', 'Plan', 'Step'])
    expect(timeline.steps.map((step) => step.status)).toEqual(['completed', 'completed', 'blocked'])
    expect(timeline.status).toBe('blocked')
    expect(timeline.blockedReason).toBe('route_provider_not_openkodo')
  })

  test('a retried step reports its attempt and retrying status', () => {
    const events = [
      event(1, 'step.started', 'step_1', null, 1),
      event(2, 'step.failed', 'step_1', { code: 'x', message: 'boom' }, 1),
      event(3, 'step.retried', 'step_1', { previousAttempt: 1, previousCode: 'x' }, 2),
    ]
    const timeline = deriveTimeline(null, events)
    expect(timeline.steps[0].status).toBe('retrying')
    expect(timeline.steps[0].attempt).toBe(2)
    expect(timeline.steps[0].detail).toContain('retrying after attempt 1')
  })
})

describe('creative pipeline step labels', () => {
  const creativeKinds: ReadonlyArray<readonly [string, string]> = [
    ['intake', 'Intake'],
    ['canon_ledger', 'Canon ledger'],
    ['scene_capsule', 'Scene capsule'],
    ['style_contract', 'Style contract'],
    ['beat_plan', 'Beat plan'],
    ['brief', 'Brief'],
    ['invention_gate', 'Invention gate'],
    ['repair', 'Repair'],
    ['finalise', 'Finalise'],
    ['commit', 'Commit'],
  ]

  test('maps every creative kind to its human label', () => {
    for (const [kind, label] of creativeKinds) {
      const timeline = deriveTimeline(
        view({ step: { index: 0, total: 1, kind, state: 'running' } }),
        [event(1, 'step.started', 'step_1')],
      )
      expect(timeline.steps[0].label).toBe(label)
    }
  })

  test('the brief step is labeled Brief, not Finalise, when its output has characters', () => {
    const timeline = deriveTimeline(
      view({ step: { index: 5, total: 9, kind: 'brief', state: 'running' } }),
      [
        event(1, 'step.started', 'step_1'),
        event(2, 'step.completed', 'step_1', { output: { characters: 120 } }),
      ],
    )
    expect(timeline.steps[0].label).toBe('Brief')
  })

  test('the invention gate is labeled Invention gate, not Research, when its output has findings', () => {
    const timeline = deriveTimeline(
      view({ step: { index: 6, total: 9, kind: 'invention_gate', state: 'running' } }),
      [
        event(1, 'step.started', 'step_1'),
        event(2, 'step.completed', 'step_1', { output: { pass: true, findings: 2 } }),
      ],
    )
    expect(timeline.steps[0].label).toBe('Invention gate')
  })

  test('unknown kinds keep the output-shape fallback labels', () => {
    const timeline = deriveTimeline(
      view({ step: { index: 0, total: 1, kind: 'draft', state: 'running' } }),
      [
        event(1, 'step.started', 'step_1'),
        event(2, 'step.completed', 'step_1', { output: { characters: 10 } }),
      ],
    )
    expect(timeline.steps[0].label).toBe('Finalise')
  })

  test('an unknown kind with no output falls back to its capitalized kind', () => {
    const timeline = deriveTimeline(
      view({ step: { index: 0, total: 1, kind: 'mystery_step', state: 'running' } }),
      [event(1, 'step.started', 'step_1')],
    )
    expect(timeline.steps[0].label).toBe('Mystery_step')
  })

  test('a completed step without a current kind still uses the output fallback', () => {
    const timeline = deriveTimeline(
      view({ step: { index: 1, total: 2, kind: 'brief', state: 'running' } }),
      [
        event(1, 'step.started', 'step_1'),
        event(2, 'step.completed', 'step_1', { output: { characters: 10 } }),
        event(3, 'step.started', 'step_2'),
      ],
    )
    expect(timeline.steps.map((step) => step.label)).toEqual(['Finalise', 'Brief'])
  })
})

describe('artifacts, tools, approvals and commit', () => {
  test('projects artifacts, tool calls, approvals and commit status', () => {
    const events = [
      event(1, 'artifact.produced', 'step_1', { artifactId: 'artifact_1', integrity: 'verified' }),
      event(2, 'tool.started', 'step_1', { toolCallId: 'tool_1', toolName: 'harness_lookup' }),
      event(3, 'tool.completed', 'step_1', { toolCallId: 'tool_1', toolName: 'harness_lookup' }),
      event(4, 'approval.requested', 'step_2', { approvalId: 'approval_1' }),
      event(5, 'approval.granted', 'step_2', { approvalId: 'approval_1' }),
      event(6, 'commit.finished', null, { idempotencyKey: 'commit_1', hostRef: 'message_1' }),
    ]
    const timeline = deriveTimeline(view({ state: 'completed', committed: true }), events)
    expect(timeline.artifacts).toEqual([
      { artifactId: 'artifact_1', integrity: 'verified', stepId: 'step_1', sequence: 1 },
    ])
    expect(timeline.toolCalls).toHaveLength(1)
    expect(timeline.toolCalls[0].toolName).toBe('harness_lookup')
    expect(timeline.toolCalls[0].status).toBe('completed')
    expect(timeline.approvals).toEqual([
      { approvalId: 'approval_1', status: 'granted', stepId: 'step_2', sequence: 4 },
    ])
    expect(timeline.commit).toEqual({
      status: 'finished',
      hostRef: 'message_1',
      idempotencyKey: 'commit_1',
      detail: null,
    })
  })

  test('a completed turn without a receipt reports no commit', () => {
    const timeline = deriveTimeline(view({ state: 'completed', committed: false }), [])
    expect(timeline.commit.status).toBe('none')
    expect(timeline.commit.detail).toContain('without a commit receipt')
  })

  test('a failed commit is surfaced', () => {
    const timeline = deriveTimeline(view({ state: 'failed', reason: 'commit failed' }), [
      event(1, 'commit.failed', null, { idempotencyKey: 'commit_1', message: 'host refused' }),
    ])
    expect(timeline.commit.status).toBe('failed')
    expect(timeline.commit.detail).toBe('host refused')
  })

  test('the later commit event wins when a failed commit is followed by a finished one', () => {
    const timeline = deriveTimeline(view({ state: 'completed', committed: true }), [
      event(1, 'commit.failed', null, { idempotencyKey: 'commit_1', message: 'host refused' }),
      event(2, 'commit.finished', null, { idempotencyKey: 'commit_1', hostRef: 'message_1' }),
    ])
    expect(timeline.commit.status).toBe('finished')
    expect(timeline.commit.hostRef).toBe('message_1')
  })

  test('a later failed commit overrides an earlier finished one', () => {
    const timeline = deriveTimeline(view({ state: 'failed', reason: 'commit failed' }), [
      event(1, 'commit.finished', null, { idempotencyKey: 'commit_1', hostRef: 'message_1' }),
      event(2, 'commit.failed', null, { idempotencyKey: 'commit_1', message: 'host refused' }),
    ])
    expect(timeline.commit.status).toBe('failed')
    expect(timeline.commit.detail).toBe('host refused')
  })
})

describe('approval and error states', () => {
  test('an awaiting_approval view exposes the approval id and current step', () => {
    const timeline = deriveTimeline(
      view({
        state: 'awaiting_approval',
        approvalId: 'approval_1',
        step: { index: 1, total: 4, kind: 'draft', state: 'awaiting_approval' },
      }),
      [event(1, 'approval.requested', 'step_2', { approvalId: 'approval_1' })],
    )
    expect(timeline.status).toBe('awaiting_approval')
    expect(timeline.approvals[0].status).toBe('requested')
    expect(timeline.currentStep?.kind).toBe('draft')
  })

  test('a failed turn exposes the error message', () => {
    const timeline = deriveTimeline(view({ state: 'failed', reason: 'step failed' }), [
      event(1, 'step.failed', 'step_1', { code: 'x', message: 'step failed' }),
    ])
    expect(timeline.status).toBe('failed')
    expect(timeline.errorMessage).toBe('step failed')
  })

  test('a blocked view keeps its reason even without a matching event', () => {
    const timeline = deriveTimeline(view({ state: 'blocked', reason: 'route_provider_not_openkodo' }), [])
    expect(timeline.status).toBe('blocked')
    expect(timeline.blockedReason).toBe('route_provider_not_openkodo')
  })
})

describe('deliverable', () => {
  test('extracts the final text from the turn draft', () => {
    const timeline = deriveTimeline(
      view({ state: 'completed', draft: { final: 'the final text', draft: 'earlier' } }),
      [],
    )
    expect(timeline.deliverable).toBe('the final text')
  })

  test('falls back to the revised or draft text', () => {
    expect(deriveTimeline(view({ draft: { revised: 'revised text' } }), []).deliverable).toBe('revised text')
    expect(deriveTimeline(view({ draft: { draft: 'draft text' } }), []).deliverable).toBe('draft text')
    expect(deriveTimeline(view({ draft: null }), []).deliverable).toBeNull()
  })
})

describe('brief', () => {
  test('extracts the brief the final writer is instructed with', () => {
    const timeline = deriveTimeline(
      view({ state: 'completed', draft: { brief: 'write a tense scene', prose: 'old prose' } }),
      [],
    )
    expect(timeline.brief).toBe('write a tense scene')
  })

  test('prefers the repaired or revised brief', () => {
    expect(
      deriveTimeline(view({ draft: { brief: 'original', revisedBrief: 'revised' } }), []).brief,
    ).toBe('revised')
    expect(
      deriveTimeline(view({ draft: { brief: 'original', repairedBrief: 'repaired' } }), []).brief,
    ).toBe('repaired')
  })

  test('reads legacy draft and prose fields as the brief', () => {
    expect(deriveTimeline(view({ draft: { draft: 'legacy draft' } }), []).brief).toBe('legacy draft')
    expect(deriveTimeline(view({ draft: { prose: 'legacy prose' } }), []).brief).toBe('legacy prose')
  })

  test('a brief-only draft has no deliverable, so the panel cannot duplicate the final message', () => {
    const timeline = deriveTimeline(
      view({ state: 'completed', committed: true, draft: { brief: 'the brief' } }),
      [event(1, 'commit.finished', null, { idempotencyKey: 'commit_1', hostRef: 'message_1' })],
    )
    expect(timeline.brief).toBe('the brief')
    expect(timeline.deliverable).toBeNull()
    expect(timeline.commit.status).toBe('finished')
    expect(timeline.commit.hostRef).toBe('message_1')
  })
})

describe('status derivation', () => {
  test('step events win over an earlier turn.accepted fallback', () => {
    const timeline = deriveTimeline(null, [
      event(1, 'turn.accepted'),
      event(2, 'step.started', 'step_1'),
    ])
    expect(timeline.status).toBe('running')
  })

  test('a step event before turn.accepted still advances the status', () => {
    const timeline = deriveTimeline(null, [
      event(1, 'step.started', 'step_1'),
      event(2, 'turn.accepted'),
    ])
    expect(timeline.status).toBe('running')
  })

  test('a retried step is running, not failed', () => {
    const timeline = deriveTimeline(null, [
      event(1, 'step.started', 'step_1', null, 1),
      event(2, 'step.failed', 'step_1', { code: 'x', message: 'boom' }, 1),
      event(3, 'step.retried', 'step_1', { previousAttempt: 1, previousCode: 'x' }, 2),
    ])
    expect(timeline.status).toBe('running')
    expect(timeline.statusLabel).toBe('Running')
  })
})
