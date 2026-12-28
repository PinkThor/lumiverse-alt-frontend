/**
 * Spindle Map cache warm-up: the harness frontend asks Spindle Map for the
 * active chat's state before a dryRun-triggering turn. The request is
 * best-effort and bounded, so a missing extension or a silent backend never
 * blocks the turn.
 */

import { describe, expect, jest, test } from 'bun:test'
import { HarnessClient, type HarnessTransport } from '../../src/harness/client'
import {
  SPINDLE_MAP_EXTENSION_IDENTIFIER,
  SPINDLE_MAP_WARMUP_TIMEOUT_MS,
  buildSpindleMapGetStateMessage,
  warmSpindleMapCache,
} from '../../src/harness/spindleMapWarmup'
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
}

function stateSnapshot(extensionId: string, requestId: string) {
  return {
    extensionId,
    identifier: SPINDLE_MAP_EXTENSION_IDENTIFIER,
    data: { type: 'state_snapshot', requestId },
  }
}

function mutationError(extensionId: string, requestId: string) {
  return {
    extensionId,
    identifier: SPINDLE_MAP_EXTENSION_IDENTIFIER,
    data: {
      type: 'mutation_error',
      requestId,
      error: 'BAD_REQUEST',
      message: 'Unknown request shape.',
    },
  }
}

describe('Spindle Map get_state message', () => {
  test('uses the spindle_map identifier and the get_state payload shape', () => {
    const message = buildSpindleMapGetStateMessage('ext_map', 'chat_1', 'req_1')
    expect(message).toEqual({
      type: 'SPINDLE_BACKEND_MSG',
      extensionId: 'ext_map',
      payload: {
        type: 'get_state',
        requestId: 'req_1',
        hostChatId: 'chat_1',
        demo: false,
      },
    })
  })
})

describe('warmSpindleMapCache', () => {
  test('defaults to a 3000 ms warm-up timeout', async () => {
    expect(SPINDLE_MAP_WARMUP_TIMEOUT_MS).toBe(3000)
    jest.useFakeTimers()
    try {
      const transport = new FakeTransport()
      let resolved = false
      const promise = warmSpindleMapCache({
        transport,
        extensionId: 'ext_map',
        chatId: 'chat_1',
        requestId: 'req_1',
      })
      void promise.then(() => {
        resolved = true
      })
      jest.advanceTimersByTime(2999)
      await Promise.resolve()
      expect(resolved).toBe(false)
      jest.advanceTimersByTime(1)
      expect(await promise).toBe(true)
      expect(resolved).toBe(true)
    } finally {
      jest.useRealTimers()
    }
  })

  test('times out after the configured timeout', async () => {
    jest.useFakeTimers()
    try {
      const transport = new FakeTransport()
      let resolved = false
      const promise = warmSpindleMapCache({
        transport,
        extensionId: 'ext_map',
        chatId: 'chat_1',
        requestId: 'req_1',
        timeoutMs: 250,
      })
      void promise.then(() => {
        resolved = true
      })
      jest.advanceTimersByTime(249)
      await Promise.resolve()
      expect(resolved).toBe(false)
      jest.advanceTimersByTime(1)
      expect(await promise).toBe(true)
      expect(resolved).toBe(true)
    } finally {
      jest.useRealTimers()
    }
  })

  test('stops waiting early on a matching mutation_error reply', async () => {
    const transport = new FakeTransport()
    const started = Date.now()
    const promise = warmSpindleMapCache({
      transport,
      extensionId: 'ext_map',
      chatId: 'chat_1',
      requestId: 'req_1',
      timeoutMs: 5000,
    })
    transport.emit('SPINDLE_FRONTEND_MSG', mutationError('ext_map', 'req_1'))
    expect(await promise).toBe(true)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('ignores a mutation_error for another request or extension', async () => {
    jest.useFakeTimers()
    try {
      const transport = new FakeTransport()
      let resolved = false
      const promise = warmSpindleMapCache({
        transport,
        extensionId: 'ext_map',
        chatId: 'chat_1',
        requestId: 'req_1',
        timeoutMs: 3000,
      })
      void promise.then(() => {
        resolved = true
      })
      transport.emit('SPINDLE_FRONTEND_MSG', mutationError('ext_map', 'other_request'))
      transport.emit('SPINDLE_FRONTEND_MSG', mutationError('other_ext', 'req_1'))
      await Promise.resolve()
      expect(resolved).toBe(false)
      jest.advanceTimersByTime(3000)
      expect(await promise).toBe(true)
    } finally {
      jest.useRealTimers()
    }
  })

  test('sends get_state for the active chat and resolves on its state snapshot', async () => {
    const transport = new FakeTransport()
    const promise = warmSpindleMapCache({
      transport,
      extensionId: 'ext_map',
      chatId: 'chat_1',
      requestId: 'req_1',
      timeoutMs: 1000,
    })
    expect(transport.sent).toHaveLength(1)
    const sent = transport.sent[0] as {
      type: string
      extensionId: string
      payload: Record<string, unknown>
    }
    expect(sent.type).toBe('SPINDLE_BACKEND_MSG')
    expect(sent.extensionId).toBe('ext_map')
    expect(sent.payload).toEqual({
      type: 'get_state',
      requestId: 'req_1',
      hostChatId: 'chat_1',
      demo: false,
    })

    transport.emit('SPINDLE_FRONTEND_MSG', stateSnapshot('ext_map', 'req_1'))
    expect(await promise).toBe(true)
  })

  test('ignores a state snapshot for another request or extension', async () => {
    const transport = new FakeTransport()
    const promise = warmSpindleMapCache({
      transport,
      extensionId: 'ext_map',
      chatId: 'chat_1',
      requestId: 'req_1',
      timeoutMs: 20,
    })
    let resolved = false
    void promise.then(() => {
      resolved = true
    })
    transport.emit('SPINDLE_FRONTEND_MSG', stateSnapshot('ext_map', 'other_request'))
    transport.emit('SPINDLE_FRONTEND_MSG', stateSnapshot('other_ext', 'req_1'))
    await Promise.resolve()
    expect(resolved).toBe(false)
    expect(await promise).toBe(true)
  })

  test('does nothing when Spindle Map is not installed or enabled', async () => {
    const transport = new FakeTransport()
    const result = await warmSpindleMapCache({
      transport,
      extensionId: null,
      chatId: 'chat_1',
      timeoutMs: 1000,
    })
    expect(result).toBe(false)
    expect(transport.sent).toHaveLength(0)
  })

  test('does not wait indefinitely when the backend never replies', async () => {
    const transport = new FakeTransport()
    const started = Date.now()
    const result = await warmSpindleMapCache({
      transport,
      extensionId: 'ext_map',
      chatId: 'chat_1',
      timeoutMs: 20,
    })
    expect(result).toBe(true)
    expect(Date.now() - started).toBeLessThan(500)
  })

  test('does not wait when the socket is closed', async () => {
    const transport = new FakeTransport()
    transport.status = 'disconnected'
    const result = await warmSpindleMapCache({
      transport,
      extensionId: 'ext_map',
      chatId: 'chat_1',
      timeoutMs: 1000,
    })
    expect(result).toBe(false)
    expect(transport.sent).toHaveLength(0)
  })
})

describe('HarnessClient.warmSpindleMap', () => {
  test('defaults to the 3000 ms warm-up timeout', async () => {
    jest.useFakeTimers()
    try {
      const transport = new FakeTransport()
      const client = new HarnessClient({
        transport,
        getExtensionId: () => 'ext_harness',
        getSpindleMapExtensionId: () => 'ext_map',
      })
      let resolved = false
      const promise = client.warmSpindleMap('chat_1')
      void promise.then(() => {
        resolved = true
      })
      jest.advanceTimersByTime(2999)
      await Promise.resolve()
      expect(resolved).toBe(false)
      jest.advanceTimersByTime(1)
      await promise
      expect(resolved).toBe(true)
    } finally {
      jest.useRealTimers()
    }
  })

  test('sends through the resolved Spindle Map extension id', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({
      transport,
      getExtensionId: () => 'ext_harness',
      getSpindleMapExtensionId: () => 'ext_map',
      spindleMapWarmupTimeoutMs: 1000,
    })
    const promise = client.warmSpindleMap('chat_1')
    expect(transport.sent).toHaveLength(1)
    const sent = transport.sent[0] as {
      type: string
      extensionId: string
      payload: Record<string, unknown>
    }
    expect(sent.type).toBe('SPINDLE_BACKEND_MSG')
    expect(sent.extensionId).toBe('ext_map')
    expect(sent.payload).toMatchObject({ type: 'get_state', hostChatId: 'chat_1' })
    transport.emit(
      'SPINDLE_FRONTEND_MSG',
      stateSnapshot('ext_map', String(sent.payload.requestId)),
    )
    await promise
  })

  test('skips the warm-up when Spindle Map is unavailable', async () => {
    const transport = new FakeTransport()
    const client = new HarnessClient({
      transport,
      getExtensionId: () => 'ext_harness',
      getSpindleMapExtensionId: () => null,
    })
    await client.warmSpindleMap('chat_1')
    expect(transport.sent).toHaveLength(0)
  })
})
