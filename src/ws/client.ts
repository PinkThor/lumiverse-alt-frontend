import { apiPost } from '../lib/http'

export type WsEventHandler = (payload: any, event: string) => void

export type WsStatus = 'disconnected' | 'connecting' | 'open'

/** Per-document id; the backend uses it to keep this tab's execution state separate. */
export const frontendSessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)))
  .map((b) => b.toString(16).padStart(2, '0'))
  .join('')

const PING_INTERVAL_MS = 25_000

export class WsClient {
  private socket: WebSocket | null = null
  private handlers = new Map<string, Set<WsEventHandler>>()
  private statusHandlers = new Set<(status: WsStatus) => void>()
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private reconnectAttempts = 0
  private stopped = true
  private status: WsStatus = 'disconnected'
  private generation = 0
  private openedAt = 0
  private focusedChatId: string | null = null
  private visibilityBound = false

  getStatus(): WsStatus {
    return this.status
  }

  on(event: string, handler: WsEventHandler): () => void {
    let set = this.handlers.get(event)
    if (!set) {
      set = new Set()
      this.handlers.set(event, set)
    }
    set.add(handler)
    return () => {
      set!.delete(handler)
      if (set!.size === 0) this.handlers.delete(event)
    }
  }

  onAll(handler: WsEventHandler): () => void {
    return this.on('*', handler)
  }

  onStatus(handler: (status: WsStatus) => void): () => void {
    this.statusHandlers.add(handler)
    return () => this.statusHandlers.delete(handler)
  }

  private setStatus(status: WsStatus) {
    if (this.status === status) return
    this.status = status
    for (const handler of [...this.statusHandlers]) {
      try {
        handler(status)
      } catch (err) {
        console.error('[ws] status handler', err)
      }
    }
  }

  private emit(event: string, payload: any) {
    const sets = [this.handlers.get(event), this.handlers.get('*')]
    for (const set of sets) {
      if (!set) continue
      for (const handler of [...set]) {
        try {
          handler(payload, event)
        } catch (err) {
          console.error(`[ws] handler for ${event} failed`, err)
        }
      }
    }
  }

  start() {
    this.stopped = false
    if (!this.visibilityBound) {
      this.visibilityBound = true
      document.addEventListener('visibilitychange', this.handleVisibility)
      window.addEventListener('focus', this.handleVisibility)
    }
    if (this.socket && this.socket.readyState <= 1) return
    void this.connect()
  }

  stop() {
    this.stopped = true
    if (this.visibilityBound) {
      this.visibilityBound = false
      document.removeEventListener('visibilitychange', this.handleVisibility)
      window.removeEventListener('focus', this.handleVisibility)
    }
    this.generation++
    this.clearTimers()
    const socket = this.socket
    this.socket = null
    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onclose = null
      socket.onerror = null
      try {
        socket.close(1000, 'client stopped')
      } catch {
        /* ignore */
      }
    }
    this.setStatus('disconnected')
  }

  private clearTimers() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private handleVisibility = () => {
    if (this.socket?.readyState === 1) {
      this.send({ type: 'visibility', visible: document.visibilityState === 'visible' })
      if (this.focusedChatId) this.send({ type: 'stream_focus', chatId: this.focusedChatId })
    }
  }

  /** Tell the backend which chat this tab is viewing so it receives live tokens. */
  setFocusedChat(chatId: string | null) {
    if (this.focusedChatId === chatId) return
    this.focusedChatId = chatId
    this.send({ type: 'stream_focus', chatId })
  }

  private scheduleReconnect() {
    if (this.stopped) return
    const delay = Math.min(15_000, 500 * 2 ** Math.min(this.reconnectAttempts, 5))
    this.reconnectAttempts++
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.stopped) void this.connect()
    }, delay)
  }

  private async connect() {
    if (this.stopped) return
    const gen = ++this.generation
    this.clearTimers()
    this.setStatus('connecting')
    let ticket: string
    try {
      const res = await apiPost<{ ticket: string }>('/ws-ticket', {})
      ticket = res.ticket
    } catch {
      if (gen === this.generation) this.scheduleReconnect()
      return
    }
    if (gen !== this.generation || this.stopped) return
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const url = `${proto}//${window.location.host}/api/ws?ticket=${encodeURIComponent(ticket)}&frontend_session=${frontendSessionId}`
    let socket: WebSocket
    try {
      socket = new WebSocket(url)
    } catch {
      this.scheduleReconnect()
      return
    }
    this.socket = socket
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.setStatus('open')
      this.reconnectAttempts = 0
      this.openedAt = Date.now()
      this.send({ type: 'visibility', visible: document.visibilityState === 'visible' })
      this.send({ type: 'stream_focus', chatId: this.focusedChatId })
      this.pingTimer = setInterval(() => {
        if (socket.readyState === 1) this.send({ type: 'ping', id: String(Date.now()) })
      }, PING_INTERVAL_MS)
    }
    socket.onmessage = (event) => {
      if (this.socket !== socket) return
      let data: any
      try {
        data = JSON.parse(typeof event.data === 'string' ? event.data : '')
      } catch {
        return
      }
      if (!data || typeof data !== 'object') return
      if (data.type === 'pong' || data.type === 'heartbeat_ready') return
      if (typeof data.event === 'string') {
        this.emit(data.event, data.payload ?? {})
        return
      }
      if (typeof data.type === 'string') {
        // Control messages that are also emitted as events by the backend.
        this.emit(data.type, data.payload ?? data)
      }
    }
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = null
      this.clearTimers()
      this.setStatus('disconnected')
      this.scheduleReconnect()
    }
    socket.onerror = () => {
      // onclose follows and handles reconnection.
    }
  }

  send(message: Record<string, unknown>) {
    const socket = this.socket
    if (!socket || socket.readyState !== 1) return false
    try {
      socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }
}

export const ws = new WsClient()
