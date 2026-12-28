/**
 * Best-effort Spindle Map cache warm-up before a harness turn.
 *
 * Spindle Map's backend `promptContext()` is cache-only. Its cache is warmed by
 * host chat events or by a frontend `get_state` request. A harness dryRun emits
 * none of those events, so the harness frontend asks Spindle Map for the active
 * chat's state before starting a turn. The request is best-effort: a missing
 * extension, a closed socket or a slow backend must never block the turn.
 */

/** Identifier of the Spindle Map extension. */
export const SPINDLE_MAP_EXTENSION_IDENTIFIER = 'spindle_map'

/**
 * Bounded wait for the state snapshot; the turn proceeds after it. Spindle Map
 * queues `get_state` and builds the snapshot, which can take longer than a
 * few hundred milliseconds, so the default leaves room for that work.
 */
export const SPINDLE_MAP_WARMUP_TIMEOUT_MS = 3000

export interface SpindleMapWarmupTransport {
  send(message: Record<string, unknown>): boolean
  on(event: string, handler: (payload: any) => void): () => void
}

export interface SpindleMapWarmupOptions {
  transport: SpindleMapWarmupTransport
  /** Resolved extension id, or null when Spindle Map is not installed/enabled. */
  extensionId: string | null
  chatId: string
  timeoutMs?: number
  requestId?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function newRequestId(): string {
  try {
    return `harness_warm_${crypto.randomUUID()}`
  } catch {
    return `harness_warm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  }
}

/** Build the SPINDLE_BACKEND_MSG that asks Spindle Map to load a chat. */
export function buildSpindleMapGetStateMessage(
  extensionId: string,
  chatId: string,
  requestId: string,
): Record<string, unknown> {
  return {
    type: 'SPINDLE_BACKEND_MSG',
    extensionId,
    payload: {
      type: 'get_state',
      requestId,
      hostChatId: chatId,
      demo: false,
    },
  }
}

/**
 * Ask Spindle Map to load the active chat and wait briefly for its state
 * snapshot. Returns true when the request was sent, false when Spindle Map is
 * unavailable or the socket is closed. Never throws.
 */
export async function warmSpindleMapCache(options: SpindleMapWarmupOptions): Promise<boolean> {
  const { transport, extensionId, chatId } = options
  if (extensionId === null || extensionId === '' || chatId === '') return false
  const requestId = options.requestId ?? newRequestId()
  const timeoutMs = Math.max(0, options.timeoutMs ?? SPINDLE_MAP_WARMUP_TIMEOUT_MS)
  let unsubscribe: (() => void) | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let settled = false
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const finish = () => {
    if (settled) return
    settled = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (unsubscribe !== null) {
      const off = unsubscribe
      unsubscribe = null
      off()
    }
    resolveDone()
  }
  unsubscribe = transport.on('SPINDLE_FRONTEND_MSG', (payload) => {
    if (!isRecord(payload)) return
    if (payload.extensionId !== extensionId) return
    const data = payload.data ?? payload
    if (!isRecord(data)) return
    if (data.type !== 'state_snapshot' && data.type !== 'mutation_error') return
    if (data.requestId !== requestId) return
    finish()
  })
  timer = setTimeout(finish, timeoutMs)
  let sent = false
  try {
    sent = transport.send(buildSpindleMapGetStateMessage(extensionId, chatId, requestId))
  } catch {
    sent = false
  }
  if (!sent) {
    // Do not wait for a reply that cannot arrive.
    if (timer !== null) clearTimeout(timer)
    if (unsubscribe !== null) {
      const off = unsubscribe
      unsubscribe = null
      off()
    }
    return false
  }
  await done
  return true
}
