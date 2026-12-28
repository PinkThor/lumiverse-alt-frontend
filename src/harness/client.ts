/**
 * Harness protocol client over the authenticated Lumiverse WebSocket bridge.
 *
 * The bridge is fire-and-forget: `SPINDLE_BACKEND_MSG` has no ack and a frame
 * can be dropped while the socket is down. This client therefore:
 *
 * - matches replies by correlation id and command id, never by arrival order;
 * - retries the *same* envelope (same idempotency key) on timeout, so a
 *   redelivery cannot execute a command twice;
 * - keeps a per-turn event cursor and replays from it after a reconnect or
 *   whenever a live frame reveals a gap;
 * - queues commands while the socket is closed and flushes them on open.
 *
 * It never calls a model. All model work stays in the extension backend.
 */

import { ws, type WsStatus } from '../ws/client'
import {
  HARNESS_EXTENSION_IDENTIFIER,
  buildEnvelope,
  isInProgressError,
  parseEventFrame,
  parseHarnessEvent,
  parseReplyEnvelope,
  type CommandEnvelope,
  type CommandReply,
  type EventFrame,
  type HarnessEvent,
  type ReplyEnvelope,
} from './protocol'
import { SPINDLE_MAP_WARMUP_TIMEOUT_MS, warmSpindleMapCache } from './spindleMapWarmup'

export interface HarnessTransport {
  send(message: Record<string, unknown>): boolean
  on(event: string, handler: (payload: any) => void): () => void
  onStatus(handler: (status: WsStatus) => void): () => void
  getStatus(): WsStatus
}

/** The real transport: the same authenticated socket the Spindle host uses. */
export const wsHarnessTransport: HarnessTransport = {
  send: (message) => ws.send(message),
  on: (event, handler) => ws.on(event, handler),
  onStatus: (handler) => ws.onStatus(handler),
  getStatus: () => ws.getStatus(),
}

export interface RequestResult {
  reply: CommandReply | null
  timedOut: boolean
  error: string | null
}

export interface HarnessClientListener {
  onEvents?(turnId: string, chatId: string, events: HarnessEvent[], nextSequence: number): void
  onReply?(envelope: ReplyEnvelope): void
  onReconnected?(): void
  onError?(message: string): void
}

export interface HarnessClientOptions {
  transport?: HarnessTransport
  /** Resolved from the extension list; the host looks extensions up by id. */
  getExtensionId: () => string | null
  /** Resolved Spindle Map extension id, or null when it is unavailable. */
  getSpindleMapExtensionId?: () => string | null
  /** Bounded wait for Spindle Map's state snapshot before a turn. */
  spindleMapWarmupTimeoutMs?: number
  timeoutMs?: number
  retryDelayMs?: number
  maxAttempts?: number
}

/** The narrow surface the store needs; tests can supply a fake. */
export interface HarnessClientLike {
  request(envelope: CommandEnvelope): Promise<RequestResult>
  /** Fire-and-forget send for commands whose reply is not awaited. */
  send?(envelope: CommandEnvelope): boolean
  /** Best-effort Spindle Map cache warm-up before a dryRun-triggering turn. */
  warmSpindleMap?(chatId: string): Promise<void>
  trackTurn(turnId: string, chatId: string): void
  untrackTurn(turnId: string): void
  replayTurn(turnId: string): Promise<void>
  getCursor(turnId: string): number
  subscribe(listener: HarnessClientListener): () => void
}

interface PendingRequest {
  envelope: CommandEnvelope
  promise: Promise<RequestResult>
  resolve: (result: RequestResult) => void
  timer: ReturnType<typeof setTimeout> | null
  attempts: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

/** Events that continue the sequence from `cursor` without a hole. */
function contiguousPrefix(events: HarnessEvent[], cursor: number): HarnessEvent[] {
  const prefix: HarnessEvent[] = []
  let expected = cursor + 1
  for (const event of events) {
    if (event.sequence < expected) continue
    if (event.sequence !== expected) break
    prefix.push(event)
    expected += 1
  }
  return prefix
}

export class HarnessClient {
  private readonly transport: HarnessTransport
  private readonly getExtensionId: () => string | null
  private readonly getSpindleMapExtensionId: () => string | null
  private readonly spindleMapWarmupTimeoutMs: number
  private readonly timeoutMs: number
  private readonly retryDelayMs: number
  private readonly maxAttempts: number
  private readonly pending = new Map<string, PendingRequest>()
  private readonly outbox: CommandEnvelope[] = []
  private readonly cursors = new Map<string, number>()
  private readonly turnChats = new Map<string, string>()
  private readonly tracked = new Set<string>()
  private readonly listeners = new Set<HarnessClientListener>()
  private readonly unsubs: Array<() => void> = []
  private readonly replaying = new Set<string>()
  private started = false

  constructor(options: HarnessClientOptions) {
    this.transport = options.transport ?? wsHarnessTransport
    this.getExtensionId = options.getExtensionId
    this.getSpindleMapExtensionId = options.getSpindleMapExtensionId ?? (() => null)
    this.spindleMapWarmupTimeoutMs =
      options.spindleMapWarmupTimeoutMs ?? SPINDLE_MAP_WARMUP_TIMEOUT_MS
    this.timeoutMs = options.timeoutMs ?? 10_000
    this.retryDelayMs = options.retryDelayMs ?? 500
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3)
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.unsubs.push(
      this.transport.on('SPINDLE_FRONTEND_MSG', (payload) => this.handleFrontendMessage(payload)),
    )
    this.unsubs.push(
      this.transport.onStatus((status) => {
        if (status !== 'open') return
        this.flushOutbox()
        this.emitReconnected()
        for (const turnId of [...this.tracked]) void this.replayTurn(turnId)
      }),
    )
    if (this.transport.getStatus() === 'open') {
      this.flushOutbox()
      this.emitReconnected()
      for (const turnId of [...this.tracked]) void this.replayTurn(turnId)
    }
  }

  stop(): void {
    this.started = false
    for (const unsubscribe of this.unsubs.splice(0)) unsubscribe()
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer)
      pending.resolve({ reply: null, timedOut: false, error: 'Harness client stopped.' })
    }
    this.pending.clear()
    this.outbox.length = 0
    this.tracked.clear()
    this.cursors.clear()
    this.turnChats.clear()
    this.replaying.clear()
  }

  subscribe(listener: HarnessClientListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Send a command and wait for its correlated reply. */
  request(envelope: CommandEnvelope): Promise<RequestResult> {
    const existing = this.pending.get(envelope.correlationId)
    if (existing) return existing.promise
    let resolve!: (result: RequestResult) => void
    const promise = new Promise<RequestResult>((res) => {
      resolve = res
    })
    const pending: PendingRequest = { envelope, promise, resolve, timer: null, attempts: 0 }
    this.pending.set(envelope.correlationId, pending)
    this.attempt(pending)
    return promise
  }

  /** Send a command without waiting for its reply. */
  send(envelope: CommandEnvelope): boolean {
    return this.sendEnvelope(envelope)
  }

  /**
   * Warm Spindle Map's prompt-context cache for a chat before a harness turn.
   * Best-effort: a missing extension or a slow backend never blocks the turn.
   */
  async warmSpindleMap(chatId: string): Promise<void> {
    const extensionId = this.getSpindleMapExtensionId()
    if (typeof extensionId !== 'string' || extensionId.length === 0) return
    await warmSpindleMapCache({
      transport: this.transport,
      extensionId,
      chatId,
      timeoutMs: this.spindleMapWarmupTimeoutMs,
    })
  }

  /** Remember a turn so a reconnect replays it from its cursor. */
  trackTurn(turnId: string, chatId: string): void {
    this.tracked.add(turnId)
    if (chatId) this.turnChats.set(turnId, chatId)
    if (!this.cursors.has(turnId)) this.cursors.set(turnId, 0)
  }

  untrackTurn(turnId: string): void {
    this.tracked.delete(turnId)
  }

  getCursor(turnId: string): number {
    return this.cursors.get(turnId) ?? 0
  }

  /**
   * Replay a turn from its last contiguous cursor. Replay is authoritative; a
   * live frame is only an optimisation.
   */
  async replayTurn(turnId: string): Promise<void> {
    if (this.replaying.has(turnId)) return
    const chatId = this.turnChats.get(turnId) ?? ''
    if (!chatId) {
      this.emitError('Cannot replay a harness turn without its chat id.')
      return
    }
    this.replaying.add(turnId)
    try {
      // A replay page can itself contain a hole. Keep replaying from the last
      // contiguous cursor until the page is contiguous or no progress is made.
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const afterSequence = this.cursors.get(turnId) ?? 0
        const envelope = buildEnvelope({
          command: 'replay_events',
          chatId,
          body: { turnId, afterSequence },
        })
        const result = await this.request(envelope)
        if (result.reply === null) {
          this.emitError(result.error ?? 'Harness replay failed.')
          return
        }
        if (result.reply.ok === false) {
          this.emitError(result.reply.error.message)
          return
        }
        if (result.reply.kind !== 'events') return
        const page = result.reply.data
        const events = page.events
          .map(parseHarnessEvent)
          .filter((event): event is HarnessEvent => event !== null)
          .sort((a, b) => a.sequence - b.sequence)
        const current = this.cursors.get(turnId) ?? 0
        const fresh = events.filter((event) => event.sequence > current)
        const prefix = contiguousPrefix(fresh, current)
        if (prefix.length > 0) {
          const last = prefix[prefix.length - 1]
          this.cursors.set(turnId, last.sequence)
          this.emitEvents(turnId, prefix, last.sequence)
          if (prefix.some((event) => isTerminalEvent(event.type))) this.tracked.delete(turnId)
        }
        if (page.terminal) this.tracked.delete(turnId)
        const lastSequence = prefix.length > 0 ? prefix[prefix.length - 1].sequence : current
        const hasGap = prefix.length < fresh.length || page.nextSequence > lastSequence
        if (!hasGap) return
        // No contiguous event means the page starts after a hole we cannot fill
        // from this response; stop instead of spinning on the same page.
        if (prefix.length === 0) return
      }
    } finally {
      this.replaying.delete(turnId)
    }
  }

  private extensionId(): string | null {
    const id = this.getExtensionId()
    return typeof id === 'string' && id.length > 0 ? id : null
  }

  private sendEnvelope(envelope: CommandEnvelope): boolean {
    const extensionId = this.extensionId()
    if (extensionId === null) return false
    const sent = this.transport.send({
      type: 'SPINDLE_BACKEND_MSG',
      extensionId,
      payload: envelope,
    })
    if (!sent) this.outbox.push(envelope)
    return sent
  }

  private flushOutbox(): void {
    while (this.outbox.length > 0) {
      const extensionId = this.extensionId()
      if (extensionId === null) return
      const envelope = this.outbox[0]
      const sent = this.transport.send({
        type: 'SPINDLE_BACKEND_MSG',
        extensionId,
        payload: envelope,
      })
      if (!sent) return
      this.outbox.shift()
    }
  }

  private attempt(pending: PendingRequest): void {
    pending.attempts += 1
    this.sendEnvelope(pending.envelope)
    this.armTimer(pending)
  }

  private armTimer(pending: PendingRequest): void {
    if (pending.timer) clearTimeout(pending.timer)
    pending.timer = setTimeout(() => {
      pending.timer = null
      if (!this.pending.has(pending.envelope.correlationId)) return
      if (pending.attempts < this.maxAttempts) {
        pending.timer = setTimeout(() => {
          pending.timer = null
          if (!this.pending.has(pending.envelope.correlationId)) return
          this.attempt(pending)
        }, this.retryDelayMs)
        return
      }
      this.pending.delete(pending.envelope.correlationId)
      pending.resolve({
        reply: null,
        timedOut: true,
        error: 'The harness did not reply in time. Your draft is preserved; retry to resend the same request.',
      })
    }, this.timeoutMs)
  }

  private handleFrontendMessage(payload: unknown): void {
    if (!isRecord(payload)) return
    const extensionId = this.extensionId()
    const matches =
      payload.identifier === HARNESS_EXTENSION_IDENTIFIER ||
      (extensionId !== null && payload.extensionId === extensionId)
    if (!matches) return
    const data = payload.data ?? payload
    const reply = parseReplyEnvelope(data)
    if (reply !== null) {
      this.handleReply(reply)
      return
    }
    const frame = parseEventFrame(data)
    if (frame !== null) this.handleEventFrame(frame)
  }

  private handleReply(envelope: ReplyEnvelope): void {
    this.emitReply(envelope)
    const pending = this.pending.get(envelope.correlationId)
    if (!pending) return
    if (pending.envelope.commandId !== envelope.commandId) return
    if (
      envelope.reply.ok === false &&
      isInProgressError(envelope.reply.error) &&
      pending.attempts < this.maxAttempts
    ) {
      if (pending.timer) clearTimeout(pending.timer)
      pending.timer = setTimeout(() => {
        pending.timer = null
        if (!this.pending.has(envelope.correlationId)) return
        this.attempt(pending)
      }, this.retryDelayMs)
      return
    }
    if (pending.timer) clearTimeout(pending.timer)
    this.pending.delete(envelope.correlationId)
    pending.resolve({
      reply: envelope.reply,
      timedOut: false,
      error: envelope.reply.ok ? null : envelope.reply.error.message,
    })
  }

  private handleEventFrame(frame: EventFrame): void {
    const events = frame.events
      .map(parseHarnessEvent)
      .filter((event): event is HarnessEvent => event !== null)
      .sort((a, b) => a.sequence - b.sequence)
    const cursor = this.cursors.get(frame.turnId) ?? 0
    const fresh = events.filter((event) => event.sequence > cursor)
    if (fresh.length === 0) {
      if (frame.nextSequence > cursor) void this.replayTurn(frame.turnId)
      return
    }
    const prefix = contiguousPrefix(fresh, cursor)
    if (prefix.length === 0) {
      // The frame starts after a hole; replay from the last contiguous cursor.
      void this.replayTurn(frame.turnId)
      return
    }
    const last = prefix[prefix.length - 1]
    this.cursors.set(frame.turnId, last.sequence)
    this.emitEvents(frame.turnId, prefix, last.sequence)
    if (prefix.some((event) => isTerminalEvent(event.type))) this.tracked.delete(frame.turnId)
    if (prefix.length < fresh.length || frame.nextSequence > last.sequence) {
      void this.replayTurn(frame.turnId)
    }
  }

  private emitEvents(turnId: string, events: HarnessEvent[], nextSequence: number): void {
    const chatId = this.turnChats.get(turnId) ?? ''
    for (const listener of [...this.listeners]) {
      try {
        listener.onEvents?.(turnId, chatId, events, nextSequence)
      } catch (error) {
        console.error('[harness] event listener failed', error)
      }
    }
  }

  private emitReply(envelope: ReplyEnvelope): void {
    for (const listener of [...this.listeners]) {
      try {
        listener.onReply?.(envelope)
      } catch (error) {
        console.error('[harness] reply listener failed', error)
      }
    }
  }

  private emitReconnected(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener.onReconnected?.()
      } catch (error) {
        console.error('[harness] reconnect listener failed', error)
      }
    }
  }

  private emitError(message: string): void {
    for (const listener of [...this.listeners]) {
      try {
        listener.onError?.(message)
      } catch (error) {
        console.error('[harness] error listener failed', error)
      }
    }
  }
}
