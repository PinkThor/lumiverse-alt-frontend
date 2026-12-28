/**
 * Composer draft reconciliation: the local editor value must follow the
 * durable harness draft across chat switches and late replies.
 */

import { describe, expect, test } from 'bun:test'
import {
  reconcileComposerDraft,
  type ComposerDraftSnapshot,
} from '../../src/harness/composerDraft'

function snapshot(overrides: Partial<ComposerDraftSnapshot> = {}): ComposerDraftSnapshot {
  return {
    activeChatId: 'chat_1',
    harnessEnabled: true,
    storeDraft: '',
    storeDraftChatId: null,
    previousStoreDraftChatId: null,
    localText: '',
    localChatId: 'chat_1',
    ...overrides,
  }
}

describe('chat switch', () => {
  test('clears the previous chat text when the new chat has no draft', () => {
    const next = reconcileComposerDraft(
      snapshot({
        activeChatId: 'chat_2',
        localChatId: 'chat_1',
        localText: 'text for chat 1',
        storeDraft: 'text for chat 1',
        storeDraftChatId: 'chat_1',
        previousStoreDraftChatId: 'chat_1',
      }),
    )
    expect(next).toBe('')
  })

  test('restores the store draft for the new chat', () => {
    const next = reconcileComposerDraft(
      snapshot({
        activeChatId: 'chat_2',
        localChatId: 'chat_1',
        localText: 'text for chat 1',
        storeDraft: 'text for chat 2',
        storeDraftChatId: 'chat_2',
        previousStoreDraftChatId: 'chat_1',
      }),
    )
    expect(next).toBe('text for chat 2')
  })

  test('clears the previous chat text even when harness mode is off', () => {
    const next = reconcileComposerDraft(
      snapshot({
        activeChatId: 'chat_2',
        localChatId: 'chat_1',
        localText: 'normal mode text',
        harnessEnabled: false,
      }),
    )
    expect(next).toBe('')
  })

  test('leaves an empty editor alone on a chat switch', () => {
    const next = reconcileComposerDraft(
      snapshot({
        activeChatId: 'chat_2',
        localChatId: 'chat_1',
        localText: '',
        storeDraftChatId: 'chat_1',
        previousStoreDraftChatId: 'chat_1',
      }),
    )
    expect(next).toBeNull()
  })
})

describe('late reply clearing the store draft', () => {
  test('clears the local text when the store draft for this chat is cleared', () => {
    const next = reconcileComposerDraft(
      snapshot({
        localText: 'write a scene',
        storeDraft: '',
        storeDraftChatId: null,
        previousStoreDraftChatId: 'chat_1',
      }),
    )
    expect(next).toBe('')
  })

  test('does not clear local text when the store draft was never for this chat', () => {
    const next = reconcileComposerDraft(
      snapshot({
        localText: 'typed before enabling harness',
        storeDraft: '',
        storeDraftChatId: null,
        previousStoreDraftChatId: null,
      }),
    )
    expect(next).toBeNull()
  })

  test('does not clear local text when the store draft belongs to another chat', () => {
    const next = reconcileComposerDraft(
      snapshot({
        localText: 'text for chat 1',
        storeDraft: 'text for chat 2',
        storeDraftChatId: 'chat_2',
        previousStoreDraftChatId: 'chat_2',
      }),
    )
    expect(next).toBeNull()
  })
})

describe('local and store stay in sync', () => {
  test('leaves the editor alone when it already matches the store draft', () => {
    const next = reconcileComposerDraft(
      snapshot({
        localText: 'write a scene',
        storeDraft: 'write a scene',
        storeDraftChatId: 'chat_1',
        previousStoreDraftChatId: 'chat_1',
      }),
    )
    expect(next).toBeNull()
  })

  test('adopts the store draft when the local text is stale', () => {
    const next = reconcileComposerDraft(
      snapshot({
        localText: 'old text',
        storeDraft: 'new text',
        storeDraftChatId: 'chat_1',
        previousStoreDraftChatId: 'chat_1',
      }),
    )
    expect(next).toBe('new text')
  })

  test('leaves the editor alone when harness mode is off and the chat did not change', () => {
    const next = reconcileComposerDraft(
      snapshot({
        localText: 'normal mode text',
        harnessEnabled: false,
        storeDraft: 'harness draft',
        storeDraftChatId: 'chat_1',
        previousStoreDraftChatId: 'chat_1',
      }),
    )
    expect(next).toBeNull()
  })
})
