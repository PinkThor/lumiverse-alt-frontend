/**
 * Pure projection of a harness turn into the timeline the UI renders.
 *
 * The backend's `TurnView` is deliberately flat: it carries the current state
 * and the current step, not the whole history. The ordered steps, artifacts,
 * tool calls, approvals and commit status come from the durable event log. This
 * module turns those two inputs into one renderable model so the component and
 * the tests share exactly the same interpretation.
 */

import {
  isTerminalState,
  type HarnessEvent,
  type JsonValue,
  type TurnState,
  type TurnView,
} from './protocol'

export type StepStatus =
  | 'pending'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'retrying'
  | 'skipped'
  | 'cancelled'

export interface TimelineStep {
  stepId: string
  order: number
  label: string
  status: StepStatus
  attempt: number | null
  detail: string | null
  events: HarnessEvent[]
}

export interface TimelineArtifact {
  artifactId: string
  integrity: string | null
  stepId: string | null
  sequence: number
}

export interface TimelineToolCall {
  key: string
  toolName: string
  status: 'started' | 'completed' | 'failed'
  stepId: string | null
  sequence: number
  detail: string | null
}

export interface TimelineApproval {
  approvalId: string
  status: 'requested' | 'granted' | 'denied' | 'expired'
  stepId: string | null
  sequence: number
}

export interface TimelineCommit {
  status: 'none' | 'finished' | 'failed'
  hostRef: string | null
  idempotencyKey: string | null
  detail: string | null
}

export interface HarnessTimeline {
  status: TurnState | 'unknown'
  statusLabel: string
  steps: TimelineStep[]
  artifacts: TimelineArtifact[]
  toolCalls: TimelineToolCall[]
  approvals: TimelineApproval[]
  commit: TimelineCommit
  blockedReason: string | null
  errorMessage: string | null
  /**
   * The harness brief the host final writer is instructed with. It is planning
   * material, never the final assistant message, so the panel can show it
   * without duplicating the committed reply in the chat.
   */
  brief: string | null
  deliverable: string | null
  currentStep: TurnView['step']
  lastSequence: number
  terminal: boolean
}

function asRecord(value: JsonValue | null | undefined): Record<string, JsonValue> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null
}

function asString(value: JsonValue | undefined): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asNumber(value: JsonValue | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function capitalize(value: string): string {
  if (!value) return value
  return value.charAt(0).toUpperCase() + value.slice(1)
}

/**
 * Human labels for the creative pipeline's step kinds. The extension sends the
 * step kind (its `kindName`) on the turn view; the event log does not carry it,
 * so this mapping is applied to the current step before the output-shape
 * fallback below. Unknown kinds keep the existing fallback labels.
 */
const STEP_KIND_LABELS: Readonly<Record<string, string>> = {
  intake: 'Intake',
  canon_ledger: 'Canon ledger',
  scene_capsule: 'Scene capsule',
  style_contract: 'Style contract',
  beat_plan: 'Beat plan',
  brief: 'Brief',
  invention_gate: 'Invention gate',
  repair: 'Repair',
  finalise: 'Finalise',
  commit: 'Commit',
}

/** Human label for a step kind, or null when the kind is unknown. */
export function stepKindLabel(kind: string): string | null {
  return STEP_KIND_LABELS[kind] ?? null
}

function stepStatusFromEvent(type: string): StepStatus | null {
  switch (type) {
    case 'step.prepared':
      return 'pending'
    case 'step.started':
      return 'running'
    case 'step.awaiting_approval':
      return 'awaiting_approval'
    case 'step.resumed':
      return 'running'
    case 'step.completed':
      return 'completed'
    case 'step.failed':
      return 'failed'
    case 'step.blocked':
      return 'blocked'
    case 'step.retried':
      return 'retrying'
    case 'step.skipped':
      return 'skipped'
    case 'step.cancelled':
      return 'cancelled'
    case 'approval.requested':
      return 'awaiting_approval'
    case 'approval.granted':
      return 'running'
    case 'approval.denied':
    case 'approval.expired':
      return 'failed'
    default:
      return null
  }
}

function inferStepLabel(events: HarnessEvent[], view: TurnView | null, isCurrent: boolean): string {
  if (isCurrent && view?.step) {
    const kindLabel = stepKindLabel(view.step.kind)
    if (kindLabel !== null) return kindLabel
  }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.type !== 'step.completed') continue
    const data = asRecord(event.data)
    const output = data === null ? null : asRecord(data.output)
    if (output === null) continue
    if ('request' in output) return 'Intake'
    if ('plan' in output) return 'Plan'
    if ('findings' in output) return 'Research'
    if ('draft' in output) return 'Draft'
    if ('verdict' in output) return 'Review'
    if ('revised' in output) return 'Revise'
    if ('characters' in output) return 'Finalise'
    if ('skipped' in output) return 'Revise (skipped)'
  }
  if (isCurrent && view?.step) return capitalize(view.step.kind)
  return 'Step'
}

function stepDetail(events: HarnessEvent[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    const data = asRecord(event.data)
    if (data === null) continue
    if (event.type === 'step.blocked' || event.type === 'step.failed') {
      const message = asString(data.message)
      if (message !== null) return message
    }
    if (event.type === 'step.completed') {
      const output = asRecord(data.output)
      if (output !== null) {
        const characters = asNumber(output.characters)
        if (characters !== null) return `${characters} characters`
        const findings = asNumber(output.findings)
        if (findings !== null) return `${findings} finding${findings === 1 ? '' : 's'}`
        const verdict = asString(output.verdict)
        if (verdict !== null) return `verdict: ${verdict}`
        const revised = asNumber(output.revised)
        if (revised !== null) return `${revised} characters revised`
        if (asString(output.plan) !== null) return 'plan ready'
        if (asString(output.draft) !== null) return 'draft ready'
        if (asString(output.request) !== null) return 'request captured'
        if (output.skipped === true) return 'skipped'
      }
    }
    if (event.type === 'step.retried') {
      const previousAttempt = asNumber(data.previousAttempt)
      if (previousAttempt !== null) return `retrying after attempt ${previousAttempt}`
    }
  }
  return null
}

function deriveStatus(view: TurnView | null, events: HarnessEvent[]): TurnState | 'unknown' {
  if (view !== null) return view.state
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const type = events[index].type
    switch (type) {
      case 'turn.started':
      case 'run.started':
      case 'turn.resumed':
      case 'run.resumed':
      case 'step.started':
      case 'step.completed':
      case 'step.resumed':
      case 'step.retried':
      case 'approval.granted':
        return 'running'
      case 'turn.paused':
      case 'run.paused':
      case 'step.awaiting_approval':
      case 'approval.requested':
        return 'awaiting_approval'
      case 'turn.completed':
      case 'run.completed':
        return 'completed'
      case 'turn.failed':
      case 'run.failed':
      case 'step.failed':
      case 'approval.denied':
      case 'approval.expired':
        return 'failed'
      case 'turn.blocked':
      case 'run.blocked':
      case 'step.blocked':
        return 'blocked'
      case 'turn.cancelled':
      case 'run.cancelled':
      case 'step.cancelled':
        return 'cancelled'
      case 'turn.accepted':
        // Step events may have advanced the state past acceptance; keep
        // looking and only fall back to queued when nothing else applies.
        break
      default:
        break
    }
  }
  if (events.some((event) => event.type === 'turn.accepted')) return 'queued'
  if (events.length > 0) return 'queued'
  return 'unknown'
}

function statusLabel(status: TurnState | 'unknown'): string {
  switch (status) {
    case 'queued':
      return 'Queued'
    case 'running':
      return 'Running'
    case 'awaiting_approval':
      return 'Awaiting approval'
    case 'blocked':
      return 'Blocked'
    case 'completed':
      return 'Completed'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Cancelled'
    default:
      return 'No turn'
  }
}

function latestMessage(events: HarnessEvent[], types: readonly string[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!types.includes(event.type)) continue
    const data = asRecord(event.data)
    if (data === null) continue
    const message = asString(data.message) ?? asString(data.reason)
    if (message !== null) return message
  }
  return null
}

function deliverableFromDraft(draft: JsonValue): string | null {
  const record = asRecord(draft)
  if (record === null) return null
  for (const key of ['final', 'revised', 'draft']) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return null
}

/**
 * The brief the final writer follows. New workflows use `brief` /
 * `revisedBrief` (default) or `brief` / `repairedBrief` (pipeline); older
 * checkpoints used `draft` / `revised` or `prose` / `repaired`.
 */
function briefFromDraft(draft: JsonValue): string | null {
  const record = asRecord(draft)
  if (record === null) return null
  for (const key of ['revisedBrief', 'repairedBrief', 'brief', 'revised', 'repaired', 'draft', 'prose']) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return null
}

function deriveCommit(view: TurnView | null, events: HarnessEvent[]): TimelineCommit {
  let latest: HarnessEvent | null = null
  for (const event of events) {
    if (event.type !== 'commit.finished' && event.type !== 'commit.failed') continue
    if (latest === null || event.sequence > latest.sequence) latest = event
  }
  if (latest?.type === 'commit.failed') {
    const data = asRecord(latest.data)
    return {
      status: 'failed',
      hostRef: null,
      idempotencyKey: data === null ? null : asString(data.idempotencyKey),
      detail: data === null ? null : asString(data.message) ?? asString(data.reason),
    }
  }
  if (latest?.type === 'commit.finished') {
    const data = asRecord(latest.data)
    return {
      status: 'finished',
      hostRef: data === null ? null : asString(data.hostRef),
      idempotencyKey: data === null ? null : asString(data.idempotencyKey),
      detail: null,
    }
  }
  if (view?.committed === true) {
    return { status: 'finished', hostRef: null, idempotencyKey: null, detail: null }
  }
  if (view?.state === 'completed') {
    return {
      status: 'none',
      hostRef: null,
      idempotencyKey: null,
      detail: 'Completed without a commit receipt.',
    }
  }
  return { status: 'none', hostRef: null, idempotencyKey: null, detail: null }
}

/** Build the renderable timeline for one turn. */
export function deriveTimeline(view: TurnView | null, rawEvents: readonly HarnessEvent[]): HarnessTimeline {
  const events = [...rawEvents].sort((a, b) => a.sequence - b.sequence)
  const status = deriveStatus(view, events)

  const stepMap = new Map<string, TimelineStep>()
  for (const event of events) {
    if (event.stepId === null) continue
    const nextStatus = stepStatusFromEvent(event.type)
    if (nextStatus === null) continue
    const existing = stepMap.get(event.stepId)
    if (existing === undefined) {
      stepMap.set(event.stepId, {
        stepId: event.stepId,
        order: event.sequence,
        label: 'Step',
        status: nextStatus,
        attempt: event.attempt,
        detail: null,
        events: [event],
      })
    } else {
      existing.status = nextStatus
      existing.attempt = event.attempt ?? existing.attempt
      existing.events.push(event)
    }
  }
  const steps = [...stepMap.values()].sort((a, b) => a.order - b.order)
  const lastStep = steps[steps.length - 1]
  for (const step of steps) {
    step.label = inferStepLabel(step.events, view, step === lastStep)
    step.detail = stepDetail(step.events)
  }

  const artifacts: TimelineArtifact[] = []
  for (const event of events) {
    if (event.type !== 'artifact.produced') continue
    const data = asRecord(event.data)
    artifacts.push({
      artifactId: data === null ? event.id : asString(data.artifactId) ?? event.id,
      integrity: data === null ? null : asString(data.integrity),
      stepId: event.stepId,
      sequence: event.sequence,
    })
  }

  const toolMap = new Map<string, TimelineToolCall>()
  for (const event of events) {
    if (event.type !== 'tool.started' && event.type !== 'tool.completed' && event.type !== 'tool.failed') continue
    const data = asRecord(event.data)
    const toolName = data === null ? null : asString(data.toolName)
    const toolCallId = data === null ? null : asString(data.toolCallId)
    const key = toolCallId ?? `${event.stepId ?? ''}:${toolName ?? 'tool'}`
    const statusValue = event.type === 'tool.started' ? 'started' : event.type === 'tool.completed' ? 'completed' : 'failed'
    const detail = data === null ? null : asString(data.message) ?? asString(data.error)
    const existing = toolMap.get(key)
    if (existing === undefined) {
      toolMap.set(key, {
        key,
        toolName: toolName ?? 'tool',
        status: statusValue,
        stepId: event.stepId,
        sequence: event.sequence,
        detail,
      })
    } else {
      existing.status = statusValue
      existing.detail = detail ?? existing.detail
    }
  }
  const toolCalls = [...toolMap.values()].sort((a, b) => a.sequence - b.sequence)

  const approvalMap = new Map<string, TimelineApproval>()
  for (const event of events) {
    if (
      event.type !== 'approval.requested' &&
      event.type !== 'approval.granted' &&
      event.type !== 'approval.denied' &&
      event.type !== 'approval.expired'
    ) {
      continue
    }
    const data = asRecord(event.data)
    const approvalId = data === null ? null : asString(data.approvalId)
    if (approvalId === null) continue
    const statusValue =
      event.type === 'approval.requested'
        ? 'requested'
        : event.type === 'approval.granted'
          ? 'granted'
          : event.type === 'approval.denied'
            ? 'denied'
            : 'expired'
    const existing = approvalMap.get(approvalId)
    if (existing === undefined) {
      approvalMap.set(approvalId, {
        approvalId,
        status: statusValue,
        stepId: event.stepId,
        sequence: event.sequence,
      })
    } else {
      existing.status = statusValue
    }
  }
  const approvals = [...approvalMap.values()].sort((a, b) => a.sequence - b.sequence)

  const blockedReason =
    (view?.state === 'blocked' ? view.reason : null) ??
    latestMessage(events, ['step.blocked', 'run.blocked', 'turn.blocked'])
  const errorMessage =
    (view?.state === 'failed' ? view.reason : null) ??
    latestMessage(events, ['step.failed', 'run.failed', 'turn.failed'])

  const lastSequence = events.length > 0 ? events[events.length - 1].sequence : view?.lastEventSequence ?? 0
  const terminal = view !== null ? isTerminalState(view.state) : status === 'completed' || status === 'failed' || status === 'cancelled'

  return {
    status,
    statusLabel: statusLabel(status),
    steps,
    artifacts,
    toolCalls,
    approvals,
    commit: deriveCommit(view, events),
    blockedReason,
    errorMessage,
    brief: view === null ? null : briefFromDraft(view.draft),
    deliverable: view === null ? null : deliverableFromDraft(view.draft),
    currentStep: view?.step ?? null,
    lastSequence,
    terminal,
  }
}
