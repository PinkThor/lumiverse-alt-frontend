/**
 * Boots the harness UI: resolves the extension, loads the feature flag and
 * keeps the store in step with the active chat and the WebSocket.
 *
 * This module is the only harness file that touches `appStore`, the settings
 * API and the live socket. The store and the timeline stay pure so their rules
 * can be tested without a browser.
 */

import { api_ } from '../api/app'
import { appStore, refreshMessages } from '../state/app'
import { ws } from '../ws/client'
import { HarnessClient, wsHarnessTransport } from './client'
import {
  DEFAULT_HARNESS_WORKFLOW_ID,
  HARNESS_EXTENSION_IDENTIFIER,
  isHarnessWorkflowId,
  type HarnessWorkflowId,
} from './protocol'
import { SPINDLE_MAP_EXTENSION_IDENTIFIER } from './spindleMapWarmup'
import {
  harnessStore,
  refreshTurns,
  setHarnessChat,
  setHarnessClient,
  setHarnessCommitListener,
  setHarnessConnection,
  setHarnessEnabled,
  setHarnessExtension,
  setHarnessMode,
  setHarnessWorkflow,
  type HarnessMode,
} from './store'

/** Host setting holding the feature flag. Off by default. */
export const HARNESS_FLAG_KEY = 'harnessModeEnabled'

/** Local preference for the explicit Harness/Normal choice. */
export const HARNESS_MODE_KEY = 'lv.harnessMode'

/** Host setting holding the selected workflow for new turns. */
export const HARNESS_WORKFLOW_KEY = 'harnessWorkflowId'

/** Local mirror of the workflow choice, used when the host setting is absent. */
export const HARNESS_WORKFLOW_LOCAL_KEY = 'lv.harnessWorkflow'

let client: HarnessClient | null = null
let unsubscribeApp: (() => void) | null = null
let unsubscribeStatus: (() => void) | null = null
let lastChatId: string | null = null
let booted = false

function resolveExtension(): { id: string; name: string } | null {
  const extensions = appStore.get().extensions
  const ext = extensions.find((item) => item.identifier === HARNESS_EXTENSION_IDENTIFIER)
  if (!ext) return null
  if (ext.enabled === false) return null
  if (ext.has_backend === false) return null
  // The host reports the worker lifecycle here. A stopped backend cannot answer
  // a command, so treat it as unavailable instead of letting the draft time out.
  if (ext.status !== undefined && ext.status !== 'running') return null
  return { id: ext.id, name: ext.name }
}

function resolveSpindleMapExtension(): { id: string } | null {
  const extensions = appStore.get().extensions
  const ext = extensions.find((item) => item.identifier === SPINDLE_MAP_EXTENSION_IDENTIFIER)
  if (!ext) return null
  if (ext.enabled === false) return null
  if (ext.has_backend === false) return null
  if (ext.status !== undefined && ext.status !== 'running') return null
  return { id: ext.id }
}

function syncExtension(): void {
  const info = resolveExtension()
  const previousId = harnessStore.get().extensionId
  setHarnessExtension(info)
  if (info?.id !== previousId && info && harnessStore.get().enabled && harnessStore.get().chatId) {
    void refreshTurns(harnessStore.get().chatId)
  }
}

function syncChat(): void {
  const chatId = appStore.get().activeChatId
  if (chatId === lastChatId) return
  lastChatId = chatId
  setHarnessChat(chatId)
  if (chatId && harnessStore.get().enabled && harnessStore.get().extensionAvailable) {
    void refreshTurns(chatId)
  }
}

/** Read the flag and start listening. Safe to call once from the shell. */
export async function bootHarness(): Promise<void> {
  if (booted) return
  booted = true
  client = new HarnessClient({
    transport: wsHarnessTransport,
    getExtensionId: () => harnessStore.get().extensionId,
    getSpindleMapExtensionId: () => resolveSpindleMapExtension()?.id ?? null,
  })
  setHarnessClient(client)
  // The host's message-generation session publishes the committed reply; a
  // commit event is the durable signal to refresh the normal transcript.
  setHarnessCommitListener((chatId) => {
    void refreshMessages(chatId)
  })
  client.start()

  let enabled = false
  try {
    const row = await api_.getSetting(HARNESS_FLAG_KEY)
    enabled = row?.value === true
  } catch {
    enabled = false
  }
  setHarnessEnabled(enabled)
  try {
    const stored = localStorage.getItem(HARNESS_MODE_KEY)
    if (stored === 'harness' || stored === 'normal') setHarnessMode(stored)
  } catch {
    /* localStorage may be unavailable; the default is harness when enabled */
  }
  let workflowId: HarnessWorkflowId = DEFAULT_HARNESS_WORKFLOW_ID
  let workflowFromHost = false
  try {
    const row = await api_.getSetting(HARNESS_WORKFLOW_KEY)
    if (isHarnessWorkflowId(row?.value)) {
      workflowId = row.value
      workflowFromHost = true
    }
  } catch {
    /* the host setting is best effort; the local mirror still applies */
  }
  if (!workflowFromHost) {
    try {
      const stored = localStorage.getItem(HARNESS_WORKFLOW_LOCAL_KEY)
      if (isHarnessWorkflowId(stored)) workflowId = stored
    } catch {
      /* localStorage may be unavailable */
    }
  }
  setHarnessWorkflow(workflowId)

  syncExtension()
  syncChat()
  unsubscribeApp = appStore.subscribe(() => {
    syncExtension()
    syncChat()
  })
  unsubscribeStatus = ws.onStatus((status) => setHarnessConnection(status))
  setHarnessConnection(ws.getStatus())
  if (enabled && harnessStore.get().chatId && harnessStore.get().extensionAvailable) {
    void refreshTurns(harnessStore.get().chatId)
  }
}

/** Persist the feature flag and mirror it into the store. */
export async function toggleHarnessEnabled(enabled: boolean): Promise<void> {
  setHarnessEnabled(enabled)
  try {
    await api_.setSetting(HARNESS_FLAG_KEY, enabled)
  } catch {
    /* the store already reflects the intent; the host setting is best effort */
  }
  if (enabled && harnessStore.get().chatId && harnessStore.get().extensionAvailable) {
    void refreshTurns(harnessStore.get().chatId)
  }
}

/** Persist the explicit Harness/Normal choice. Never called automatically. */
export function setHarnessModePersisted(mode: HarnessMode): void {
  setHarnessMode(mode)
  try {
    localStorage.setItem(HARNESS_MODE_KEY, mode)
  } catch {
    /* best effort */
  }
}

/** Persist the workflow choice in the harness settings and the local mirror. */
export async function setHarnessWorkflowPersisted(workflowId: HarnessWorkflowId): Promise<void> {
  if (!isHarnessWorkflowId(workflowId)) return
  setHarnessWorkflow(workflowId)
  try {
    localStorage.setItem(HARNESS_WORKFLOW_LOCAL_KEY, workflowId)
  } catch {
    /* best effort */
  }
  try {
    await api_.setSetting(HARNESS_WORKFLOW_KEY, workflowId)
  } catch {
    /* the store already reflects the intent; the host setting is best effort */
  }
}

/** Test/teardown hook. */
export function stopHarness(): void {
  unsubscribeApp?.()
  unsubscribeApp = null
  unsubscribeStatus?.()
  unsubscribeStatus = null
  client?.stop()
  client = null
  setHarnessClient(null)
  setHarnessCommitListener(null)
  booted = false
  lastChatId = null
}
