/**
 * Harness UI state and the actions the composer, timeline and settings use.
 *
 * The store is deliberately free of `appStore` and network imports: the
 * bootstrap resolves the extension id, the active chat and the active
 * connection, and passes them in. That keeps the draft-preservation and
 * approval rules testable without a browser or a live socket.
 */

import { createStore } from '../lib/store'
import type { WsStatus } from '../ws/client'
import type { HarnessClientLike } from './client'
import {
  DEFAULT_HARNESS_WORKFLOW_ID,
  buildEnvelope,
  isActiveState,
  isHarnessWorkflowId,
  isInProgressError,
  isOpenKodoError,
  isRoutePolicyError,
  isTerminalState,
  type CommandEnvelope,
  type CommandReply,
  type HarnessEvent,
  type HarnessWorkflowId,
  type ReplyEnvelope,
  type TurnSummary,
  type TurnView,
} from './protocol'
import { harnessRouteRejection } from './routePolicy'

export type HarnessMode = 'harness' | 'normal'
export type HarnessDraftStatus = 'idle' | 'submitting' | 'accepted' | 'blocked' | 'error'

export interface HarnessTurnState {
  turnId: string
  chatId: string | null
  view: TurnView | null
  events: HarnessEvent[]
  lastSequence: number
  terminal: boolean
  loading: boolean
  error: string | null
  pendingAction: string | null
}

export interface HarnessState {
  /** Feature flag, persisted as the host setting `harnessModeEnabled`. */
  enabled: boolean
  /** Explicit user choice; never changed automatically on an error. */
  mode: HarnessMode
  /** Workflow sent with every new harness turn. Persisted by the bootstrap. */
  workflowId: HarnessWorkflowId
  extensionId: string | null
  extensionAvailable: boolean
  extensionName: string | null
  chatId: string | null
  turns: Record<string, HarnessTurnState>
  activeTurnId: string | null
  recentTurns: TurnSummary[]
  /** Composer draft, kept until the turn is durably accepted or blocked. */
  draft: string
  draftChatId: string | null
  draftStatus: HarnessDraftStatus
  error: string | null
  connection: WsStatus
  lastListError: string | null
}

export function initialHarnessState(): HarnessState {
  return {
    enabled: false,
    mode: 'harness',
    workflowId: DEFAULT_HARNESS_WORKFLOW_ID,
    extensionId: null,
    extensionAvailable: false,
    extensionName: null,
    chatId: null,
    turns: {},
    activeTurnId: null,
    recentTurns: [],
    draft: '',
    draftChatId: null,
    draftStatus: 'idle',
    error: null,
    connection: 'disconnected',
    lastListError: null,
  }
}

export const harnessStore = createStore<HarnessState>(initialHarnessState())

export function isHarnessActive(
  state: Pick<HarnessState, 'enabled' | 'mode'> = harnessStore.get(),
): boolean {
  return state.enabled && state.mode === 'harness'
}

/** The explicit submission route. Normal send is the fallback, never a silent one. */
export function submissionRoute(
  state: Pick<HarnessState, 'enabled' | 'mode'> = harnessStore.get(),
): 'harness' | 'normal' {
  return isHarnessActive(state) ? 'harness' : 'normal'
}

interface PendingStart {
  envelope: CommandEnvelope
  chatId: string
  request: string
  connectionId: string
  modelAllowlist: string[]
  workflowId: HarnessWorkflowId
  awaiting: boolean
}

let client: HarnessClientLike | null = null
let unsubscribeClient: (() => void) | null = null
let commitListener: HarnessCommitListener | null = null
const pendingStarts = new Map<string, PendingStart>()
const handledReplies = new Set<string>()
const notifiedCommits = new Set<string>()

/**
 * Called once per turn when the backend reports a durable commit. The
 * bootstrap wires this to a chat refresh so the final assistant message is
 * visible in the normal transcript without the panel duplicating it.
 */
export type HarnessCommitListener = (chatId: string, turnId: string) => void

export function setHarnessCommitListener(listener: HarnessCommitListener | null): void {
  commitListener = listener
}

function notifyCommit(turnId: string, chatId: string | null): void {
  if (commitListener === null || chatId === null || notifiedCommits.has(turnId)) return
  notifiedCommits.add(turnId)
  commitListener(chatId, turnId)
}

/** Wire a client (real or fake) and subscribe to its events. */
export function setHarnessClient(next: HarnessClientLike | null): void {
  unsubscribeClient?.()
  unsubscribeClient = null
  client = next
  if (next === null) return
  unsubscribeClient = next.subscribe({
    onEvents: (turnId, chatId, events, nextSequence) =>
      handleClientEvents(turnId, chatId, events, nextSequence),
    onReply: (envelope) => handleClientReply(envelope),
    onReconnected: () => handleClientReconnected(),
    onError: (message) => setHarnessError(message),
  })
}

/** Test hook: drop the client, pending command and all state. */
export function resetHarnessStore(): void {
  unsubscribeClient?.()
  unsubscribeClient = null
  client = null
  commitListener = null
  pendingStarts.clear()
  handledReplies.clear()
  notifiedCommits.clear()
  harnessStore.replace(initialHarnessState())
}

export function setHarnessEnabled(enabled: boolean): void {
  const state = harnessStore.get()
  if (state.enabled === enabled) return
  harnessStore.set({ enabled, error: enabled ? null : state.error })
  syncHarnessChatMode()
}

export function setHarnessMode(mode: HarnessMode): void {
  if (harnessStore.get().mode === mode) return
  harnessStore.set({ mode })
  syncHarnessChatMode()
}

/** Select the workflow for new turns. The bootstrap persists the choice. */
export function setHarnessWorkflow(workflowId: HarnessWorkflowId): void {
  if (!isHarnessWorkflowId(workflowId)) return
  if (harnessStore.get().workflowId === workflowId) return
  harnessStore.set({ workflowId })
}

export function setHarnessExtension(info: { id: string; name: string } | null): void {
  const state = harnessStore.get()
  const nextId = info?.id ?? null
  const nextName = info?.name ?? null
  const changed =
    state.extensionId !== nextId ||
    state.extensionName !== nextName ||
    state.extensionAvailable !== (info !== null)
  harnessStore.set({
    extensionId: nextId,
    extensionAvailable: info !== null,
    extensionName: nextName,
  })
  if (changed) syncHarnessChatMode()
}

export function setHarnessChat(chatId: string | null): void {
  const state = harnessStore.get()
  if (state.chatId === chatId) return
  const active = state.activeTurnId ? state.turns[state.activeTurnId] : null
  const keepActive = active?.chatId === chatId
  harnessStore.set({
    chatId,
    activeTurnId: keepActive ? state.activeTurnId : null,
    recentTurns: [],
    lastListError: null,
  })
  syncHarnessChatMode(chatId)
}

export function setHarnessConnection(status: WsStatus): void {
  harnessStore.set({ connection: status })
}

/**
 * Warm Spindle Map's prompt-context cache before an action that can trigger a
 * harness dryRun. Best-effort: a missing extension or a slow backend must not
 * block the action.
 */
async function warmSpindleMapForChat(chatId: string | null): Promise<void> {
  if (!chatId || client === null) return
  try {
    await client.warmSpindleMap?.(chatId)
  } catch {
    /* warm-up is best effort */
  }
}

/**
 * Tell the extension whether a chat is in harness mode. The backend context
 * handler uses this to decide whether to cancel normal generation.
 */
export function syncHarnessChatMode(chatId: string | null = harnessStore.get().chatId): void {
  if (!chatId || client === null) return
  const state = harnessStore.get()
  if (!state.extensionAvailable || state.extensionId === null) return
  const envelope = buildEnvelope({
    command: 'set_chat_mode',
    chatId,
    body: { chatId, enabled: isHarnessActive(state) },
  })
  if (typeof client.send === 'function') {
    client.send(envelope)
  } else {
    void client.request(envelope)
  }
}

export function setHarnessDraft(text: string, chatId: string | null): void {
  const state = harnessStore.get()
  if (state.draft === text && state.draftChatId === chatId) return
  const sameChat = state.draftChatId === chatId
  harnessStore.set({
    draft: text,
    draftChatId: chatId,
    ...(state.draftStatus === 'submitting' && sameChat
      ? {}
      : { draftStatus: 'idle', error: null }),
  })
}

export function setHarnessError(error: string | null): void {
  harnessStore.set({ error })
}

export function activeHarnessTurn(): HarnessTurnState | null {
  const state = harnessStore.get()
  if (!state.activeTurnId) return null
  return state.turns[state.activeTurnId] ?? null
}

export function stopActiveHarnessTurn(): void {
  const turn = activeHarnessTurn()
  if (turn?.view && isActiveState(turn.view.state)) void stopTurn(turn.turnId)
}

function isTerminalEvent(type: string): boolean {
  return (
    type === 'turn.completed' ||
    type === 'turn.failed' ||
    type === 'turn.cancelled' ||
    type === 'run.completed' ||
    type === 'run.failed' ||
    type === 'run.cancelled'
  )
}

function mergeEvents(existing: HarnessEvent[], incoming: HarnessEvent[]): HarnessEvent[] {
  const bySequence = new Map<number, HarnessEvent>()
  for (const event of existing) bySequence.set(event.sequence, event)
  for (const event of incoming) bySequence.set(event.sequence, event)
  return [...bySequence.values()].sort((a, b) => a.sequence - b.sequence)
}

/**
 * A new turn becomes active when it is the current active turn, when there is
 * no active turn, or when the current active turn is terminal or belongs to a
 * different chat. Without the last two cases a completed turn would pin the
 * panel forever and the next turn would never be shown.
 */
function shouldActivateTurn(
  state: HarnessState,
  turnId: string,
  chatId: string | null,
  terminal: boolean,
): boolean {
  if (state.activeTurnId === turnId) return true
  if (chatId === null || chatId !== state.chatId) return false
  if (state.activeTurnId === null) return true
  const active = state.turns[state.activeTurnId]
  if (active === undefined) return true
  if (active.chatId !== state.chatId) return true
  if (active.terminal) return true
  if (active.view !== null && isTerminalState(active.view.state)) return true
  return false
}

function upsertTurn(view: TurnView): HarnessTurnState {
  const state = harnessStore.get()
  const existing = state.turns[view.turnId]
  const terminal = isTerminalState(view.state) || existing?.terminal === true
  const next: HarnessTurnState = {
    turnId: view.turnId,
    chatId: view.chatId,
    view,
    events: existing?.events ?? [],
    lastSequence: Math.max(existing?.lastSequence ?? 0, view.lastEventSequence),
    terminal,
    loading: false,
    error: existing?.error ?? null,
    pendingAction: existing?.pendingAction ?? null,
  }
  const turns = { ...state.turns, [view.turnId]: next }
  const activeTurnId = shouldActivateTurn(state, view.turnId, view.chatId, terminal)
    ? view.turnId
    : state.activeTurnId
  harnessStore.set({ turns, activeTurnId })
  if (terminal) client?.untrackTurn(view.turnId)
  if (view.committed) notifyCommit(view.turnId, view.chatId)
  return next
}

function setTurnError(turnId: string, message: string): void {
  const state = harnessStore.get()
  const existing = state.turns[turnId]
  if (existing === undefined) return
  harnessStore.set({
    turns: { ...state.turns, [turnId]: { ...existing, loading: false, error: message } },
  })
}

function setTurnPending(turnId: string, action: string | null): void {
  const state = harnessStore.get()
  const existing = state.turns[turnId]
  if (existing === undefined) return
  harnessStore.set({
    turns: { ...state.turns, [turnId]: { ...existing, pendingAction: action } },
  })
}

function handleClientEvents(
  turnId: string,
  chatId: string,
  events: HarnessEvent[],
  nextSequence: number,
): void {
  const state = harnessStore.get()
  const existing = state.turns[turnId]
  const merged = mergeEvents(existing?.events ?? [], events)
  const lastSequence = Math.max(
    existing?.lastSequence ?? 0,
    nextSequence,
    merged.length > 0 ? merged[merged.length - 1].sequence : 0,
  )
  const terminal = (existing?.terminal ?? false) || events.some((event) => isTerminalEvent(event.type))
  const view =
    existing?.view == null
      ? null
      : { ...existing.view, lastEventSequence: Math.max(existing.view.lastEventSequence, lastSequence) }
  const next: HarnessTurnState = {
    turnId,
    chatId: existing?.chatId ?? (chatId || state.chatId),
    view,
    events: merged,
    lastSequence,
    terminal,
    loading: false,
    error: existing?.error ?? null,
    pendingAction: existing?.pendingAction ?? null,
  }
  const activeTurnId = shouldActivateTurn(state, turnId, next.chatId, terminal)
    ? turnId
    : state.activeTurnId
  harnessStore.set({ turns: { ...state.turns, [turnId]: next }, activeTurnId })
  if (events.some((event) => event.type === 'commit.finished') || view?.committed === true) {
    notifyCommit(turnId, next.chatId)
  }
  if (terminal) {
    client?.untrackTurn(turnId)
  } else {
    // A turn can be discovered from its events alone (for example one started
    // by the extension's context handler). Track it here so a reconnect can
    // replay it from its cursor instead of losing the turn.
    client?.trackTurn(turnId, next.chatId ?? '')
  }
  // A live frame only carries events, not the flat TurnView. Refresh the view
  // so approval prompts, completion, blocked/retry and composer state update
  // without the user pressing Refresh.
  if (events.length > 0) void getTurn(turnId)
}

function handleClientReply(envelope: ReplyEnvelope): void {
  const pending = pendingStarts.get(envelope.correlationId)
  if (pending === undefined) return
  if (pending.envelope.commandId !== envelope.commandId) return
  if (pending.awaiting) return
  if (handledReplies.has(envelope.correlationId)) return
  handleStartReply(envelope.reply, pending)
}

function handleClientReconnected(): void {
  const state = harnessStore.get()
  if (!state.extensionAvailable) return
  // The backend's per-chat mode cache is in memory; resend it after a reconnect.
  syncHarnessChatMode()
  if (state.chatId) void refreshTurns(state.chatId)
  if (state.activeTurnId) void getTurn(state.activeTurnId)
}

function startRequestFromEnvelope(envelope: CommandEnvelope): string | null {
  const body = envelope.body
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const request = (body as Record<string, unknown>).request
  return typeof request === 'string' ? request : null
}

function handleStartReply(
  reply: CommandReply,
  pending: PendingStart,
): { accepted: boolean; error: string | null } {
  const envelope = pending.envelope
  if (handledReplies.has(envelope.correlationId)) {
    const state = harnessStore.get()
    return { accepted: state.draftStatus === 'accepted', error: state.error }
  }
  if (reply.ok === false && isInProgressError(reply.error)) {
    // The original command is still running. Keep the pending start so a retry
    // reuses the same envelope and idempotency key, and do not mark the reply
    // handled: the same correlation id may still produce the real reply.
    const error = reply.error.message
    harnessStore.set({ draftStatus: 'error', error })
    void refreshTurns(pending.chatId)
    return { accepted: false, error }
  }
  handledReplies.add(envelope.correlationId)
  if (reply.ok === false) {
    pendingStarts.delete(envelope.correlationId)
    const blocked = isRoutePolicyError(reply.error)
    const label = isOpenKodoError(reply.error) ? 'OpenKodo route blocked' : 'Harness route blocked'
    const error = blocked ? `${label}: ${reply.error.message}` : reply.error.message
    harnessStore.set({ draftStatus: blocked ? 'blocked' : 'error', error })
    void refreshTurns(pending.chatId)
    return { accepted: false, error }
  }
  pendingStarts.delete(envelope.correlationId)
  if (reply.kind !== 'turn_started') {
    const error = `Unexpected harness reply: ${reply.kind}`
    harnessStore.set({ draftStatus: 'error', error })
    return { accepted: false, error }
  }
  const view = reply.data
  upsertTurn(view)
  client?.trackTurn(view.turnId, view.chatId)
  void client?.replayTurn(view.turnId)
  if (view.state === 'blocked' || view.state === 'failed' || view.state === 'cancelled') {
    const error = view.reason ?? `Harness turn ${view.state}.`
    harnessStore.set({ draftStatus: view.state === 'blocked' ? 'blocked' : 'error', error })
    return { accepted: false, error }
  }
  const state = harnessStore.get()
  const submittedRequest = startRequestFromEnvelope(envelope)
  const draftMatches =
    state.draftChatId === envelope.chatId &&
    submittedRequest !== null &&
    state.draft.trim() === submittedRequest
  if (draftMatches) {
    harnessStore.set({ draft: '', draftChatId: null, draftStatus: 'accepted', error: null })
  } else {
    // A newer draft, or a draft typed after switching chats, must survive the
    // late reply. Only the submitted draft is cleared.
    harnessStore.set({ draftStatus: 'accepted', error: null })
  }
  return { accepted: true, error: null }
}

export interface SubmitHarnessInput {
  request: string
  chatId: string
  connectionId: string
  modelAllowlist: string[]
  provider?: string | null
  apiUrl?: string | null
  /** Override the selected workflow for this turn; defaults to the store. */
  workflowId?: HarnessWorkflowId
}

export interface SubmitHarnessResult {
  accepted: boolean
  error: string | null
}

/**
 * Start a harness turn. The draft is cleared only after the backend's
 * `turn_started` reply is durably accepted and the turn is not blocked. Any
 * failure keeps the draft and never switches provider or mode.
 */
export async function submitHarnessTurn(input: SubmitHarnessInput): Promise<SubmitHarnessResult> {
  const state = harnessStore.get()
  if (!isHarnessActive(state)) {
    return { accepted: false, error: 'Harness mode is not active.' }
  }
  if (!state.extensionAvailable || state.extensionId === null) {
    const error =
      'Lumiverse Harness extension is not available. Your draft is preserved; switch to Normal mode to send without the harness.'
    harnessStore.set({ draftStatus: 'error', error })
    return { accepted: false, error }
  }
  const request = input.request.trim()
  if (!request) {
    const error = 'Harness mode needs a request. Switch to Normal mode to nudge.'
    harnessStore.set({ draftStatus: 'error', error })
    return { accepted: false, error }
  }
  const routeError = harnessRouteRejection({ provider: input.provider, api_url: input.apiUrl })
  if (routeError !== null) {
    harnessStore.set({ draftStatus: 'blocked', error: routeError })
    return { accepted: false, error: routeError }
  }
  if (!input.connectionId || input.modelAllowlist.length === 0) {
    const error = 'No connection and model are selected for the harness turn. Your draft is preserved.'
    harnessStore.set({ draftStatus: 'error', error })
    return { accepted: false, error }
  }
  if (client === null) {
    const error = 'The harness client is not connected. Your draft is preserved.'
    harnessStore.set({ draftStatus: 'error', error })
    return { accepted: false, error }
  }

  // The one-active-turn rule is enforced by the backend too. Refresh first so
  // a turn started in another tab or before a reconnect is not missed.
  await refreshTurns(input.chatId)
  const refreshed = harnessStore.get()
  const activeTurn = refreshed.activeTurnId ? refreshed.turns[refreshed.activeTurnId] : null
  const stillInChat = refreshed.chatId === input.chatId
  const activeTurnRunning =
    (activeTurn !== null &&
      activeTurn.chatId === input.chatId &&
      activeTurn.view !== null &&
      isActiveState(activeTurn.view.state)) ||
    (stillInChat && refreshed.recentTurns.some((summary) => isActiveState(summary.state)))
  if (activeTurnRunning) {
    const error = 'A harness turn is already running in this chat. Stop it or wait for it to finish.'
    harnessStore.set({ draftStatus: 'error', error })
    return { accepted: false, error }
  }

  // Read the selection after the refresh so a workflow change made while the
  // list was in flight applies to this turn. An explicit override wins.
  const workflowId =
    input.workflowId !== undefined && isHarnessWorkflowId(input.workflowId)
      ? input.workflowId
      : refreshed.workflowId

  const matchesPending = [...pendingStarts.values()].find(
    (pending) =>
      pending.chatId === input.chatId &&
      pending.request === request &&
      pending.connectionId === input.connectionId &&
      pending.modelAllowlist.join(',') === input.modelAllowlist.join(',') &&
      pending.workflowId === workflowId,
  )
  let pending: PendingStart
  if (matchesPending !== undefined) {
    pending = matchesPending
    pending.awaiting = true
  } else {
    const envelope = buildEnvelope({
      command: 'start_turn',
      chatId: input.chatId,
      body: {
        request,
        connectionId: input.connectionId,
        workflowId,
        modelAllowlist: input.modelAllowlist,
        draft: null,
      },
    })
    pending = {
      envelope,
      chatId: input.chatId,
      request,
      connectionId: input.connectionId,
      modelAllowlist: [...input.modelAllowlist],
      workflowId,
      awaiting: true,
    }
    pendingStarts.set(envelope.correlationId, pending)
  }

  const current = harnessStore.get()
  const draftMatches =
    current.draftChatId === input.chatId && current.draft.trim() === request
  const draftEmptyForChat =
    current.draft === '' && (current.draftChatId === null || current.draftChatId === input.chatId)
  harnessStore.set({
    ...(draftEmptyForChat && !draftMatches
      ? { draft: input.request, draftChatId: input.chatId }
      : {}),
    draftStatus: 'submitting',
    error: null,
  })
  // Warm Spindle Map's prompt-context cache before the harness dryRun reads it.
  await warmSpindleMapForChat(input.chatId)
  const result = await client.request(pending.envelope)
  pending.awaiting = false
  if (result.reply === null) {
    const error =
      result.error ??
      'The harness did not acknowledge the turn. Your draft is preserved; retry to resend the same request.'
    harnessStore.set({ draftStatus: 'error', error })
    void refreshTurns(input.chatId)
    return { accepted: false, error }
  }
  return handleStartReply(result.reply, pending)
}

export async function refreshTurns(chatId: string | null = harnessStore.get().chatId): Promise<void> {
  if (!chatId || client === null) return
  if (!harnessStore.get().extensionAvailable) return
  const envelope = buildEnvelope({ command: 'list_turns', chatId, body: { limit: 20 } })
  const result = await client.request(envelope)
  // The user may have switched chats while the list was in flight. Never apply
  // a stale list to the new chat.
  if (harnessStore.get().chatId !== chatId) return
  if (result.reply === null) {
    harnessStore.set({ lastListError: result.error ?? 'Could not list harness turns.' })
    return
  }
  if (result.reply.ok === false) {
    harnessStore.set({ lastListError: result.reply.error.message })
    return
  }
  if (result.reply.kind !== 'turn_list') return
  const summaries = result.reply.data
  harnessStore.set({ recentTurns: summaries, lastListError: null })
  const current = harnessStore.get()
  const active = current.activeTurnId ? current.turns[current.activeTurnId] : null
  const activeLive =
    active !== null &&
    active.chatId === chatId &&
    !active.terminal &&
    active.view !== null &&
    isActiveState(active.view.state)
  if (activeLive) return
  const running = summaries.find((summary) => isActiveState(summary.state))
  if (running) {
    selectTurn(running.turnId, chatId)
    return
  }
  // A terminal active turn must not pin the panel. Move to the newest turn
  // when the list has one that is not already selected.
  if (active !== null && (active.terminal || active.chatId !== chatId) && summaries.length > 0) {
    const newest = summaries[0]
    if (newest.turnId !== active.turnId) selectTurn(newest.turnId, chatId)
  }
}

export function selectTurn(turnId: string, chatId: string | null = null): void {
  const state = harnessStore.get()
  if (chatId !== null && state.chatId !== chatId) return
  const existing = state.turns[turnId]
  const resolvedChatId = chatId ?? existing?.chatId ?? state.chatId
  if (existing === undefined) {
    harnessStore.set({
      activeTurnId: turnId,
      turns: {
        ...state.turns,
        [turnId]: {
          turnId,
          chatId: resolvedChatId,
          view: null,
          events: [],
          lastSequence: 0,
          terminal: false,
          loading: true,
          error: null,
          pendingAction: null,
        },
      },
    })
  } else {
    harnessStore.set({ activeTurnId: turnId })
  }
  if (resolvedChatId) client?.trackTurn(turnId, resolvedChatId)
  void getTurn(turnId)
  void replayTurn(turnId)
}

export async function getTurn(turnId: string): Promise<void> {
  const state = harnessStore.get()
  const turn = state.turns[turnId]
  const chatId = turn?.chatId ?? state.chatId
  if (!chatId || client === null) return
  const envelope = buildEnvelope({ command: 'get_turn', chatId, body: { turnId } })
  const result = await client.request(envelope)
  if (result.reply === null) {
    setTurnError(turnId, result.error ?? 'Could not load the harness turn.')
    return
  }
  if (result.reply.ok === false) {
    setTurnError(turnId, result.reply.error.message)
    return
  }
  if (result.reply.kind === 'turn_state') upsertTurn(result.reply.data)
}

export async function replayTurn(turnId: string): Promise<void> {
  if (client === null) return
  await client.replayTurn(turnId)
}

export async function stopTurn(turnId: string): Promise<void> {
  const state = harnessStore.get()
  const turn = state.turns[turnId]
  const chatId = turn?.chatId ?? state.chatId
  if (!chatId || client === null) return
  setTurnPending(turnId, 'stop')
  const envelope = buildEnvelope({
    command: 'stop_turn',
    chatId,
    body: { turnId, reason: 'stopped by user' },
  })
  const result = await client.request(envelope)
  setTurnPending(turnId, null)
  if (result.reply === null) {
    setTurnError(turnId, result.error ?? 'Could not stop the harness turn.')
    return
  }
  if (result.reply.ok === false) {
    setTurnError(turnId, result.reply.error.message)
    return
  }
  if (result.reply.kind === 'stopped') upsertTurn(result.reply.data)
  void replayTurn(turnId)
}

async function decide(
  turnId: string,
  approvalId: string,
  note: string | null,
  command: 'approve' | 'reject',
): Promise<void> {
  const state = harnessStore.get()
  const turn = state.turns[turnId]
  const chatId = turn?.chatId ?? state.chatId
  if (!chatId || client === null) return
  setTurnPending(turnId, command)
  const envelope = buildEnvelope({ command, chatId, body: { turnId, approvalId, note } })
  const result = await client.request(envelope)
  setTurnPending(turnId, null)
  if (result.reply === null) {
    setTurnError(turnId, result.error ?? `Could not ${command} the harness turn.`)
    return
  }
  if (result.reply.ok === false) {
    setTurnError(turnId, result.reply.error.message)
    return
  }
  if (result.reply.kind === 'decision_recorded') upsertTurn(result.reply.data)
  void replayTurn(turnId)
}

export async function approve(turnId: string, approvalId: string, note: string | null = null): Promise<void> {
  const state = harnessStore.get()
  const turn = state.turns[turnId]
  await warmSpindleMapForChat(turn?.chatId ?? state.chatId)
  await decide(turnId, approvalId, note, 'approve')
}

export async function reject(turnId: string, approvalId: string, note: string | null = null): Promise<void> {
  await decide(turnId, approvalId, note, 'reject')
}

export async function retryBlocked(turnId: string): Promise<void> {
  const state = harnessStore.get()
  const turn = state.turns[turnId]
  const chatId = turn?.chatId ?? state.chatId
  if (!chatId || client === null) return
  await warmSpindleMapForChat(chatId)
  setTurnPending(turnId, 'retry')
  const envelope = buildEnvelope({ command: 'retry_blocked', chatId, body: { turnId, stepId: null } })
  const result = await client.request(envelope)
  setTurnPending(turnId, null)
  if (result.reply === null) {
    setTurnError(turnId, result.error ?? 'Could not retry the blocked harness turn.')
    return
  }
  if (result.reply.ok === false) {
    setTurnError(turnId, result.reply.error.message)
    return
  }
  if (result.reply.kind === 'retried') upsertTurn(result.reply.data)
  void replayTurn(turnId)
}
