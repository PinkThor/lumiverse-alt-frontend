import type { PromptBehavior } from './types'

export const DEFAULT_PROMPT_BEHAVIOR: PromptBehavior = {
  continueNudge: '[Continue your last message without repeating its original content.]',
  emptySendNudge: '[Write the next reply only as {{char}}.]',
  impersonationPrompt:
    "[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Don't write as {{char}} or system. Don't describe actions of {{char}}.]",
  groupNudge: '[Write the next reply only as {{char}}.]',
  newChatPrompt: '[Start a new Chat]',
  newGroupChatPrompt: '[Start a new group chat. Group members: {{group}}]',
  sendIfEmpty: '',
}

/**
 * Fuller defaults that name whose turn it is, forbid repetition/restart and
 * require a complete sentence. Filled into the editor only on request; the
 * user still reviews and saves.
 */
export const SUGGESTED_PROMPT_BEHAVIOR: PromptBehavior = {
  continueNudge:
    "[Continue {{char}}'s last message from the exact point where it stops. Do not repeat, summarize, or restart any text that is already written. Keep the same tense, point of view, prose style, and formatting, and stay in the scene. Do not write for {{user}} and do not add out-of-character notes or commentary.]",
  emptySendNudge:
    "[Continue the scene with a new reply from {{char}} only. Respond to the latest visible message without repeating earlier text or restarting. Stay in character in the established style and tense, do not write {{user}}'s words or actions, and do not add out-of-character notes. Always write at least one complete in-character sentence; never return an empty, numeric, or placeholder reply.]",
  impersonationPrompt:
    "[Write the next message as {{user}}, in {{user}}'s established voice, from {{user}}'s point of view. Use the chat history as your guide to how {{user}} speaks and behaves, and match the tense, length, and formatting of {{user}}'s previous messages. Write only {{user}}'s message: do not write {{char}}'s dialogue or actions, do not narrate as an outside narrator, and do not add out-of-character notes, labels, or commentary.]",
  groupNudge:
    '[Write the next reply only as {{char}}. Do not speak or act for any other group member or for {{user}}. Continue from the latest visible message in the established scene and style; do not restart, recap, or add out-of-character commentary.]',
  newChatPrompt: '[Conversation history begins below. Continue from the last message in the current scene.]',
  newGroupChatPrompt: '[Group scene begins. Present members: {{group}}.]',
  sendIfEmpty: '[Continue the scene with a complete, in-character reply from {{char}}.]',
}

export interface PromptBehaviorField {
  key: keyof PromptBehavior
  label: string
  hint: string
}

/**
 * Breakdown entries that come from the preset's prompt-behavior strings.
 * The backend names each injected message after the field, so the breakdown
 * can point straight at the field that produced it.
 */
export const GUIDANCE_ENTRIES: Record<string, { key: keyof PromptBehavior; trigger: string }> = {
  'Continue Nudge': {
    key: 'continueNudge',
    trigger: 'Sent when you continue a reply from the point where it stopped.',
  },
  'Empty Send Nudge': {
    key: 'emptySendNudge',
    trigger: 'Sent when a normal send starts from an assistant-ending chat.',
  },
  'Impersonation Prompt': {
    key: 'impersonationPrompt',
    trigger: 'Sent when you impersonate the user for the next message.',
  },
  'Group Nudge': {
    key: 'groupNudge',
    trigger: 'Sent in group chats to choose the next speaker.',
  },
  'Send If Empty': {
    key: 'sendIfEmpty',
    trigger: 'Sent when the assembled prompt ends in a blank assistant message.',
  },
}

export const PROMPT_BEHAVIOR_FIELDS: PromptBehaviorField[] = [
  { key: 'continueNudge', label: 'Continue Nudge', hint: 'Injected when continuing a response.' },
  {
    key: 'emptySendNudge',
    label: 'Empty Send Nudge',
    hint: 'Injected when nudging for a fresh reply from an assistant-ending chat.',
  },
  { key: 'impersonationPrompt', label: 'Impersonation Prompt', hint: 'Injected when impersonating the user.' },
  { key: 'groupNudge', label: 'Group Nudge', hint: 'Injected in group chats.' },
  {
    key: 'newChatPrompt',
    label: 'New Chat Separator',
    hint: 'Inserted at conversation start. The shipped default is treated as decorative; custom text starts appearing in new chats.',
  },
  {
    key: 'newGroupChatPrompt',
    label: 'New Group Chat Separator',
    hint: 'Inserted at group conversation start. {{group}} expands to the member list.',
  },
  {
    key: 'sendIfEmpty',
    label: 'Send If Empty',
    hint: 'Optional. Fires only when the assembled prompt ends with a blank assistant message. Leave empty to disable.',
  },
]
