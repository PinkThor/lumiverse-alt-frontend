/**
 * Frontend side of the Lumiverse Harness extension protocol.
 *
 * The wire contract lives in the extension at
 * `extension/src/wiring/protocol.ts`. This module mirrors only the parts the
 * browser needs: the command envelope, the reply envelope, the live event frame
 * and the flat turn view. It deliberately does not import the extension's
 * source, so the frontend can be built and tested on its own.
 *
 * The channel is fire-and-forget. Every command carries a correlation id, a
 * command id and an idempotency key; every reply echoes the first two. A
 * consumer must match replies by correlation and must treat replay as the
 * source of truth rather than assuming live frames arrive.
 */

/** Identifier of the installed extension this client talks to. */
export const HARNESS_EXTENSION_IDENTIFIER = 'lumiverse_harness'

/** Current wire protocol version. */
export const PROTOCOL_VERSION = 1

/**
 * Workflow ids the extension accepts in `start_turn.workflowId`.
 *
 * The creative pipeline is the extension's default; the fallback workflow is
 * the original intake → plan → research → brief → review → revise slice. The
 * frontend always sends an explicit id so a turn cannot silently change
 * workflow when the operator setting changes.
 */
export const HARNESS_WORKFLOW_IDS = {
  pipeline: 'lumiverse.harness.pipeline',
  default: 'lumiverse.harness.default',
} as const

export type HarnessWorkflowId = (typeof HARNESS_WORKFLOW_IDS)[keyof typeof HARNESS_WORKFLOW_IDS]

export interface HarnessWorkflowOption {
  readonly id: HarnessWorkflowId
  readonly label: string
  readonly description: string
}

export const HARNESS_WORKFLOWS: readonly HarnessWorkflowOption[] = Object.freeze([
  {
    id: HARNESS_WORKFLOW_IDS.pipeline,
    label: 'Creative pipeline',
    description:
      'Canon, scene and style planning, beat plan, brief, invention gate and bounded repair.',
  },
  {
    id: HARNESS_WORKFLOW_IDS.default,
    label: 'Default',
    description: 'The original intake, plan, research, brief, review and revise workflow.',
  },
])

/** The workflow the extension uses when no id is supplied. */
export const DEFAULT_HARNESS_WORKFLOW_ID: HarnessWorkflowId = HARNESS_WORKFLOW_IDS.pipeline

export function isHarnessWorkflowId(value: unknown): value is HarnessWorkflowId {
  return value === HARNESS_WORKFLOW_IDS.pipeline || value === HARNESS_WORKFLOW_IDS.default
}

/** Human label for a workflow id; unknown ids are shown verbatim. */
export function harnessWorkflowLabel(id: string | null | undefined): string {
  if (id === null || id === undefined || id === '') return 'Creative pipeline'
  return HARNESS_WORKFLOWS.find((workflow) => workflow.id === id)?.label ?? id
}

/** Every command the harness accepts. */
export const COMMANDS = [
  'start_turn',
  'get_turn',
  'replay_events',
  'stop_turn',
  'approve',
  'reject',
  'retry_blocked',
  'list_turns',
  'set_chat_mode',
] as const

export type CommandName = (typeof COMMANDS)[number]

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

/** A request as it is sent over SPINDLE_BACKEND_MSG. */
export interface CommandEnvelope {
  protocolVersion: number
  command: CommandName
  correlationId: string
  commandId: string
  idempotencyKey: string
  chatId: string
  body: JsonValue
}

export interface ProtocolError {
  code: string
  message: string
  detail?: Record<string, string | number | boolean | null>
}

export type TurnState =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'

/** The approval prompt the backend attaches while a turn is paused. */
export interface ApprovalView {
  id: string
  title: string
  detail: string
  payload: JsonValue
  requestedAt: string
}

/** A turn as the frontend renders it. */
export interface TurnView {
  turnId: string
  runId: string
  chatId: string
  state: TurnState
  step: { index: number; total: number; kind: string; state: string } | null
  draft: JsonValue
  approvalId: string | null
  /** Full approval prompt, so the UI does not have to guess from the id. */
  approval: ApprovalView | null
  reason: string | null
  lastEventSequence: number
  committed: boolean
}

export interface TurnSummary {
  turnId: string
  state: TurnState
  createdAt: string
  committed: boolean
  request: string
}

export interface EventPage {
  turnId: string
  events: JsonValue[]
  nextSequence: number
  terminal: boolean
}

export type CommandReply =
  | { ok: true; kind: 'turn_started'; data: TurnView }
  | { ok: true; kind: 'turn_state'; data: TurnView }
  | { ok: true; kind: 'events'; data: EventPage }
  | { ok: true; kind: 'turn_list'; data: TurnSummary[] }
  | { ok: true; kind: 'stopped'; data: TurnView }
  | { ok: true; kind: 'decision_recorded'; data: TurnView }
  | { ok: true; kind: 'retried'; data: TurnView }
  | { ok: false; error: ProtocolError }

/** The reply envelope the backend sends over SPINDLE_FRONTEND_MSG. */
export interface ReplyEnvelope {
  protocolVersion: number
  command: CommandName
  correlationId: string
  commandId: string
  reply: CommandReply
  replayed: boolean
}

/** A live event frame. Replay remains authoritative. */
export interface EventFrame {
  protocolVersion: number
  kind: 'event'
  turnId: string
  events: JsonValue[]
  nextSequence: number
}

/** One durable harness event, as far as the timeline needs it. */
export interface HarnessEvent {
  kind: 'event'
  id: string
  runId: string
  turnId: string
  sequence: number
  type: string
  stepId: string | null
  attempt: number | null
  at: string
  data: JsonValue
  commandKey: string | null
}

export function isCommandName(value: unknown): value is CommandName {
  return typeof value === 'string' && (COMMANDS as readonly string[]).includes(value)
}

export function isTerminalState(state: TurnState | null | undefined): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled'
}

export function isActiveState(state: TurnState | null | undefined): boolean {
  // A blocked turn still owns the chat: the backend refuses a second start
  // until it is stopped or retried, so the UI must treat it as active too.
  return (
    state === 'queued' ||
    state === 'running' ||
    state === 'awaiting_approval' ||
    state === 'blocked'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true
  if (Array.isArray(value)) return value.every(isJsonValue)
  if (isRecord(value)) return Object.values(value).every(isJsonValue)
  return false
}

function newId(prefix: string): string {
  try {
    return `${prefix}_${crypto.randomUUID()}`
  } catch {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  }
}

export interface BuildEnvelopeInput {
  command: CommandName
  chatId: string
  body: JsonValue
  /** Reuse these when retrying the same logical command. */
  correlationId?: string
  commandId?: string
  idempotencyKey?: string
}

/**
 * Build a command envelope. A caller that retries a command must pass the same
 * ids and idempotency key so the backend can replay the stored reply instead of
 * executing twice.
 */
export function buildEnvelope(input: BuildEnvelopeInput): CommandEnvelope {
  return {
    protocolVersion: PROTOCOL_VERSION,
    command: input.command,
    correlationId: input.correlationId ?? newId('corr'),
    commandId: input.commandId ?? newId('cmd'),
    idempotencyKey: input.idempotencyKey ?? newId('idem'),
    chatId: input.chatId,
    body: input.body,
  }
}

function parseTurnView(raw: unknown): TurnView | null {
  if (!isRecord(raw)) return null
  const turnId = raw.turnId
  const runId = raw.runId
  const chatId = raw.chatId
  const state = raw.state
  if (typeof turnId !== 'string' || typeof runId !== 'string' || typeof chatId !== 'string') return null
  if (
    state !== 'queued' &&
    state !== 'running' &&
    state !== 'awaiting_approval' &&
    state !== 'blocked' &&
    state !== 'completed' &&
    state !== 'failed' &&
    state !== 'cancelled'
  ) {
    return null
  }
  const stepRaw = raw.step
  let step: TurnView['step'] = null
  if (isRecord(stepRaw)) {
    const index = stepRaw.index
    const total = stepRaw.total
    const kind = stepRaw.kind
    const stepState = stepRaw.state
    if (
      typeof index === 'number' &&
      typeof total === 'number' &&
      typeof kind === 'string' &&
      typeof stepState === 'string'
    ) {
      step = { index, total, kind, state: stepState }
    }
  }
  return {
    turnId,
    runId,
    chatId,
    state,
    step,
    draft: isJsonValue(raw.draft) ? raw.draft : null,
    approvalId: typeof raw.approvalId === 'string' ? raw.approvalId : null,
    approval: parseApprovalView(raw.approval),
    reason: typeof raw.reason === 'string' ? raw.reason : null,
    lastEventSequence: typeof raw.lastEventSequence === 'number' ? raw.lastEventSequence : 0,
    committed: raw.committed === true,
  }
}

function parseApprovalView(raw: unknown): ApprovalView | null {
  if (!isRecord(raw)) return null
  const id = raw.id
  if (typeof id !== 'string') return null
  return {
    id,
    title: typeof raw.title === 'string' ? raw.title : '',
    detail: typeof raw.detail === 'string' ? raw.detail : '',
    payload: isJsonValue(raw.payload) ? raw.payload : null,
    requestedAt: typeof raw.requestedAt === 'string' ? raw.requestedAt : '',
  }
}

function parseTurnSummary(raw: unknown): TurnSummary | null {
  if (!isRecord(raw)) return null
  const turnId = raw.turnId
  const state = raw.state
  if (typeof turnId !== 'string') return null
  if (
    state !== 'queued' &&
    state !== 'running' &&
    state !== 'awaiting_approval' &&
    state !== 'blocked' &&
    state !== 'completed' &&
    state !== 'failed' &&
    state !== 'cancelled'
  ) {
    return null
  }
  return {
    turnId,
    state,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    committed: raw.committed === true,
    request: typeof raw.request === 'string' ? raw.request : '',
  }
}

function parseEventPage(raw: unknown): EventPage | null {
  if (!isRecord(raw)) return null
  const turnId = raw.turnId
  const events = raw.events
  const nextSequence = raw.nextSequence
  if (typeof turnId !== 'string' || !Array.isArray(events) || typeof nextSequence !== 'number') return null
  return {
    turnId,
    events: events.filter(isJsonValue),
    nextSequence,
    terminal: raw.terminal === true,
  }
}

function parseProtocolError(raw: unknown): ProtocolError | null {
  if (!isRecord(raw)) return null
  if (typeof raw.code !== 'string' || typeof raw.message !== 'string') return null
  const detail = isRecord(raw.detail)
    ? Object.fromEntries(
        Object.entries(raw.detail).filter(
          (entry): entry is [string, string | number | boolean | null] =>
            entry[1] === null ||
            typeof entry[1] === 'string' ||
            typeof entry[1] === 'number' ||
            typeof entry[1] === 'boolean',
        ),
      )
    : undefined
  return detail === undefined ? { code: raw.code, message: raw.message } : { code: raw.code, message: raw.message, detail }
}

/** Parse a reply envelope. Returns null for anything that is not one. */
export function parseReplyEnvelope(raw: unknown): ReplyEnvelope | null {
  if (!isRecord(raw)) return null
  const correlationId = raw.correlationId
  const commandId = raw.commandId
  const command = raw.command
  const replyRaw = raw.reply
  if (typeof correlationId !== 'string' || typeof commandId !== 'string' || !isCommandName(command)) return null
  if (!isRecord(replyRaw)) return null
  const ok = replyRaw.ok
  if (ok === false) {
    const error = parseProtocolError(replyRaw.error)
    if (error === null) return null
    return {
      protocolVersion: typeof raw.protocolVersion === 'number' ? raw.protocolVersion : PROTOCOL_VERSION,
      command,
      correlationId,
      commandId,
      reply: { ok: false, error },
      replayed: raw.replayed === true,
    }
  }
  if (ok !== true) return null
  const kind = replyRaw.kind
  const data = replyRaw.data
  let reply: CommandReply | null = null
  switch (kind) {
    case 'turn_started':
    case 'turn_state':
    case 'stopped':
    case 'decision_recorded':
    case 'retried': {
      const view = parseTurnView(data)
      if (view !== null) reply = { ok: true, kind, data: view }
      break
    }
    case 'events': {
      const page = parseEventPage(data)
      if (page !== null) reply = { ok: true, kind, data: page }
      break
    }
    case 'turn_list': {
      if (Array.isArray(data)) {
        const summaries = data.map(parseTurnSummary).filter((item): item is TurnSummary => item !== null)
        reply = { ok: true, kind, data: summaries }
      }
      break
    }
    default:
      break
  }
  if (reply === null) return null
  return {
    protocolVersion: typeof raw.protocolVersion === 'number' ? raw.protocolVersion : PROTOCOL_VERSION,
    command,
    correlationId,
    commandId,
    reply,
    replayed: raw.replayed === true,
  }
}

/** Parse a live event frame. Returns null for anything that is not one. */
export function parseEventFrame(raw: unknown): EventFrame | null {
  if (!isRecord(raw)) return null
  if (raw.kind !== 'event') return null
  const turnId = raw.turnId
  const events = raw.events
  const nextSequence = raw.nextSequence
  if (typeof turnId !== 'string' || !Array.isArray(events) || typeof nextSequence !== 'number') return null
  return {
    protocolVersion: typeof raw.protocolVersion === 'number' ? raw.protocolVersion : PROTOCOL_VERSION,
    kind: 'event',
    turnId,
    events: events.filter(isJsonValue),
    nextSequence,
  }
}

/** Parse one durable event. Returns null for malformed rows. */
export function parseHarnessEvent(raw: unknown): HarnessEvent | null {
  if (!isRecord(raw)) return null
  const sequence = raw.sequence
  const type = raw.type
  const turnId = raw.turnId
  if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 1) return null
  if (typeof type !== 'string' || typeof turnId !== 'string') return null
  return {
    kind: 'event',
    id: typeof raw.id === 'string' ? raw.id : `${turnId}:${sequence}`,
    runId: typeof raw.runId === 'string' ? raw.runId : '',
    turnId,
    sequence,
    type,
    stepId: typeof raw.stepId === 'string' ? raw.stepId : null,
    attempt: typeof raw.attempt === 'number' ? raw.attempt : null,
    at: typeof raw.at === 'string' ? raw.at : '',
    data: isJsonValue(raw.data) ? raw.data : null,
    commandKey: typeof raw.commandKey === 'string' ? raw.commandKey : null,
  }
}

/**
 * True when an error is the harness refusing a non-OpenKodo route. The
 * frontend must surface this as a blocked state and must never switch provider
 * or fall back to normal generation on its own.
 */
export function isOpenKodoError(error: ProtocolError | string | null | undefined): boolean {
  if (error === null || error === undefined) return false
  const text = typeof error === 'string' ? error : `${error.code} ${error.message} ${JSON.stringify(error.detail ?? {})}`
  const lower = text.toLowerCase()
  return (
    lower.includes('openkodo') ||
    lower.includes('route_provider_not_openkodo') ||
    lower.includes('route_roulette_forbidden') ||
    lower.includes('route_credential_missing')
  )
}

/**
 * True when an error is the harness refusing a model route for policy reasons
 * (OpenKodo, RouterPlus, endpoint, model allowlist or credentials). The
 * frontend surfaces this as blocked and never switches provider or falls back
 * to normal generation on its own.
 */
export function isRoutePolicyError(error: ProtocolError | string | null | undefined): boolean {
  if (error === null || error === undefined) return false
  const text = typeof error === 'string' ? error : `${error.code} ${error.message} ${JSON.stringify(error.detail ?? {})}`
  const lower = text.toLowerCase()
  return (
    lower.includes('openkodo') ||
    lower.includes('routerplus') ||
    lower.includes('route_') ||
    lower.includes('blocked')
  )
}

/** True when a reply is the backend saying the original command is still running. */
export function isInProgressError(error: ProtocolError | null | undefined): boolean {
  if (error === null || error === undefined) return false
  return error.message.toLowerCase().includes('still in progress')
}
