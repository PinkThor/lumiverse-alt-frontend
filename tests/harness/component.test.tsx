/**
 * Harness timeline component: approval prompt, blocked/error rendering and the
 * unavailable-extension warning.
 *
 * These tests render the real component into jsdom and click the real buttons,
 * so they cover the UI state a user sees rather than only the store.
 */

import './dom-env'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { render } from 'preact'
import { HarnessTurnPanel } from '../../src/components/HarnessTurnPanel'
import type {
  HarnessClientLike,
  HarnessClientListener,
  RequestResult,
} from '../../src/harness/client'
import type {
  CommandEnvelope,
  CommandReply,
  HarnessEvent,
  TurnView,
} from '../../src/harness/protocol'
import { HARNESS_WORKFLOW_IDS } from '../../src/harness/protocol'
import {
  harnessStore,
  initialHarnessState,
  resetHarnessStore,
  setHarnessClient,
} from '../../src/harness/store'

class FakeClient implements HarnessClientLike {
  requests: CommandEnvelope[] = []
  listeners = new Set<HarnessClientListener>()
  responder: (envelope: CommandEnvelope) => RequestResult = () => ({
    reply: null,
    timedOut: false,
    error: 'no responder',
  })

  request(envelope: CommandEnvelope): Promise<RequestResult> {
    this.requests.push(envelope)
    return Promise.resolve(this.responder(envelope))
  }

  trackTurn(): void {}

  untrackTurn(): void {}

  async replayTurn(): Promise<void> {}

  getCursor(): number {
    return 0
  }

  subscribe(listener: HarnessClientListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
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

function event(sequence: number, type: string, stepId: string | null = null, data: any = null): HarnessEvent {
  return {
    kind: 'event',
    id: `event_${sequence}`,
    runId: 'run_1',
    turnId: 'turn_1',
    sequence,
    type,
    stepId,
    attempt: 1,
    at: '2026-01-01T00:00:00.000Z',
    data,
    commandKey: null,
  }
}

function reply(envelope: CommandEnvelope, body: CommandReply): RequestResult {
  return { reply: body, timedOut: false, error: body.ok ? null : body.error.message }
}

function turnState(overrides: Partial<TurnView> = {}, events: HarnessEvent[] = []) {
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

let container: HTMLElement
let fake: FakeClient

beforeEach(() => {
  resetHarnessStore()
  fake = new FakeClient()
  setHarnessClient(fake)
  ready()
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  render(null, container)
  container.remove()
  resetHarnessStore()
})

describe('approval prompt', () => {
  test('renders approve and reject actions and sends the approval id', async () => {
    fake.responder = (envelope) =>
      reply(envelope, {
        ok: true,
        kind: 'decision_recorded',
        data: view({ state: 'running', approvalId: null }),
      })
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: {
        turn_1: turnState(
          {
            state: 'awaiting_approval',
            approvalId: 'approval_1',
            step: { index: 1, total: 4, kind: 'draft', state: 'awaiting_approval' },
          },
          [event(1, 'approval.requested', 'step_2', { approvalId: 'approval_1' })],
        ),
      },
    })
    render(<HarnessTurnPanel />, container)
    expect(container.textContent).toContain('Approval required')
    expect(container.textContent).toContain('Approve')
    expect(container.textContent).toContain('Reject')
    const approveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Approve',
    )
    expect(approveButton).toBeDefined()
    approveButton?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const request = fake.requests.find((item) => item.command === 'approve')
    expect(request?.body).toEqual({ turnId: 'turn_1', approvalId: 'approval_1', note: null })
  })
})

describe('blocked and error rendering', () => {
  test('renders a blocked turn and its OpenKodo reason', () => {
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: {
        turn_1: turnState(
          {
            state: 'blocked',
            reason: 'connection "conn_1" rejected: route_provider_not_openkodo',
          },
          [
            event(1, 'step.blocked', 'step_1', {
              message: 'connection "conn_1" rejected: route_provider_not_openkodo',
            }),
          ],
        ),
      },
    })
    render(<HarnessTurnPanel />, container)
    expect(container.textContent).toContain('Blocked')
    expect(container.textContent).toContain('route_provider_not_openkodo')
    expect(container.textContent).toContain('Retry blocked step')
  })

  test('labels an OpenKodo error clearly and says the draft is preserved', () => {
    harnessStore.set({
      draft: 'keep me',
      draftChatId: 'chat_1',
      draftStatus: 'blocked',
      error: 'OpenKodo route blocked: connection "conn_1" rejected: route_provider_not_openkodo',
    })
    render(<HarnessTurnPanel />, container)
    expect(container.textContent).toContain('OpenKodo unavailable')
    expect(container.textContent).toContain('Your draft is preserved')
  })

  test('renders the unavailable-extension warning', () => {
    harnessStore.set({
      extensionAvailable: false,
      extensionId: null,
      draft: 'keep me',
      draftChatId: 'chat_1',
      draftStatus: 'error',
      error:
        'Lumiverse Harness extension is not available. Your draft is preserved; switch to Normal mode to send without the harness.',
    })
    render(<HarnessTurnPanel />, container)
    expect(container.textContent).toContain('not available')
    expect(container.textContent).toContain('Your draft is preserved')
  })
})

describe('workflow selection', () => {
  test('renders the selector, shows the selected workflow and persists a change', async () => {
    render(<HarnessTurnPanel />, container)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(container.textContent).toContain('Creative pipeline')
    expect(container.textContent).toContain('Default')
    expect(container.textContent).toContain('Workflow: Creative pipeline')
    const defaultButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Default',
    )
    expect(defaultButton).toBeDefined()
    defaultButton?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(harnessStore.get().workflowId).toBe(HARNESS_WORKFLOW_IDS.default)
    expect(localStorage.getItem('lv.harnessWorkflow')).toBe(HARNESS_WORKFLOW_IDS.default)
    expect(container.textContent).toContain('Workflow: Default')
    expect(container.textContent).toContain('Selected: Default')
  })
})

describe('brief and committed final state', () => {
  test('shows the harness brief the final writer was instructed with', () => {
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: {
        turn_1: turnState(
          { state: 'running', draft: { brief: 'Write a tense scene with two characters.' } },
          [],
        ),
      },
    })
    render(<HarnessTurnPanel />, container)
    expect(container.textContent).toContain('Harness brief')
    expect(container.textContent).toContain('Write a tense scene with two characters.')
  })

  test('shows the committed state and does not duplicate the final message in the panel', () => {
    harnessStore.set({
      activeTurnId: 'turn_1',
      turns: {
        turn_1: turnState(
          {
            state: 'completed',
            committed: true,
            draft: { final: 'the final assistant message', brief: 'the brief for the writer' },
          },
          [
            event(1, 'commit.finished', null, {
              idempotencyKey: 'commit_1',
              hostRef: 'message_1',
            }),
          ],
        ),
      },
    })
    render(<HarnessTurnPanel />, container)
    expect(container.textContent).toContain('Committed')
    expect(container.textContent).toContain('message message_1')
    expect(container.textContent).toContain('the brief for the writer')
    expect(container.textContent).not.toContain('the final assistant message')
    expect(container.textContent).not.toContain('Harness deliverable')
  })
})
