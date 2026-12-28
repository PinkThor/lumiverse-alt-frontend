import { api, apiDelete, apiGet, apiPost, apiPut } from '../lib/http'
import type { ExtensionInfo } from '../lib/types'
import {
  appStore,
  clearExtensionThemeOverride,
  errorMessage,
  selectActiveConnection,
  selectActivePreset,
  selectChatPersona,
  toast,
} from '../state/app'
import { ws, frontendSessionId } from '../ws/client'
import { prismNativeStore } from '../prism/native'
import { createComponentsApi } from './components'
import { registerDecorator, removeDecoratorsByExtension } from './decorators'
import { getComposerBridge } from './composer'
import { createExtensionDomApi, stampRoot, type ExtIdentity } from './dom'
import { createMessagesApi, removeWidgetsByExtension, unregisterTagInterceptorsByExtension } from './messages'
import {
  closeDrawerTab,
  effectsStore,
  ensureReducedMotionEmulation,
  openDrawerTab,
  setRuntimeStatus,
  spindleUi,
  type ConfirmEntry,
  type ContextMenuEntry,
  type DrawerTabEntry,
  type FloatWidgetEntry,
  type InputActionEntry,
  type ModalEntry,
  type SettingsTabEntry,
} from './state'

const SPINDLE = '/spindle'

interface BackendQueueItem {
  payload: unknown
  at: number
}

interface LoadedExtension {
  info: ExtensionInfo
  manifest: Record<string, any>
  ext: ExtIdentity
  alive: boolean
  setupComplete: boolean
  ready: boolean
  deferred: boolean
  readyTimer: ReturnType<typeof setTimeout> | null
  backendHandlers: Set<(payload: unknown) => void>
  backendQueue: BackendQueueItem[]
  cleanups: Set<() => void>
  ctx: Record<string, any>
  onTeardown: Set<() => void>
  grantedPermissions: string[]
}

const loaded = new Map<string, LoadedExtension>()

// ─── Mount-point anchor management ─────────────────────────────────────────

const pendingMountRoots = new Map<HTMLElement, string>()
let mountObserver: MutationObserver | null = null
let mountObserverScheduled = false

function attachMountRoot(root: HTMLElement, point: string) {
  const anchor = document.querySelector(`[data-spindle-mount="${CSS.escape(point)}"]`)
  if (anchor) {
    if (root.parentElement !== anchor) anchor.appendChild(root)
    pendingMountRoots.delete(root)
    return true
  }
  pendingMountRoots.set(root, point)
  return false
}

function scheduleMountFlush() {
  if (mountObserverScheduled) return
  mountObserverScheduled = true
  requestAnimationFrame(() => {
    mountObserverScheduled = false
    for (const [root, point] of [...pendingMountRoots]) {
      attachMountRoot(root, point)
    }
  })
}

function ensureMountObserver() {
  if (mountObserver) return
  mountObserver = new MutationObserver(() => {
    if (pendingMountRoots.size > 0) scheduleMountFlush()
  })
  mountObserver.observe(document.body, { childList: true, subtree: true })
}

function createRoot(ext: ExtIdentity, extraAttrs?: Record<string, string>): HTMLElement {
  const el = document.createElement('div')
  stampRoot(el, ext)
  if (extraAttrs) {
    for (const [key, value] of Object.entries(extraAttrs)) el.setAttribute(key, value)
  }
  return el
}

// ─── Backend messaging ─────────────────────────────────────────────────────

function flushBackendQueue(entry: LoadedExtension) {
  const queued = entry.backendQueue.splice(0)
  for (const item of queued) {
    deliverBackendPayload(entry, item.payload)
  }
}

function deliverBackendPayload(entry: LoadedExtension, payload: unknown) {
  for (const handler of [...entry.backendHandlers]) {
    try {
      handler(payload)
    } catch (err) {
      console.error(`[spindle] backend message handler failed (${entry.info.identifier})`, err)
    }
  }
}

export function routeBackendMessage(extensionId: string, payload: unknown) {
  const entry = loaded.get(extensionId)
  if (!entry || !entry.alive) return
  if (!entry.ready) {
    entry.backendQueue.push({ payload, at: Date.now() })
    if (entry.backendQueue.length > 100) entry.backendQueue.shift()
    return
  }
  deliverBackendPayload(entry, payload)
}

function sendToBackend(entry: LoadedExtension, payload: unknown) {
  const message = { type: 'SPINDLE_BACKEND_MSG', extensionId: entry.info.id, payload }
  if (!ws.send(message)) {
    // The socket is not open yet; queue until it reconnects.
    pendingBackendSends.push(message)
  }
}

const pendingBackendSends: Array<Record<string, unknown>> = []
let wsHostWired = false

function wireHostWs() {
  if (wsHostWired) return
  wsHostWired = true
  ws.on('SPINDLE_FRONTEND_MSG', (payload) => {
    if (payload && typeof payload === 'object' && typeof payload.extensionId === 'string') {
      routeBackendMessage(payload.extensionId, payload.data)
    }
  })
  ws.on('MESSAGE_TAG_INTERCEPTED', (payload) => {
    if (payload && typeof payload === 'object' && typeof payload.extensionId === 'string') {
      routeBackendMessage(payload.extensionId, payload)
    }
  })
  ws.on('SPINDLE_PERMISSION_CHANGED', (payload) => {
    if (!payload || typeof payload !== 'object') return
    const extId = payload.extensionId
    if (typeof extId !== 'string') return
    const entry = loaded.get(extId)
    if (!entry) return
    const all = payload.allGranted ?? payload.granted
    if (Array.isArray(all)) {
      entry.grantedPermissions = all.filter((p: unknown) => typeof p === 'string')
    }
  })
  ws.on('SPINDLE_TOAST', (payload) => {
    const text = payload?.message || payload?.text || payload?.content
    if (typeof text === 'string' && text) {
      toast(payload?.type === 'error' ? 'error' : 'info', text)
    }
  })
  ws.on('SPINDLE_EXTENSION_LOADED', () => scheduleExtensionReconcile())
  ws.on('SPINDLE_EXTENSION_UNLOADED', (payload) => {
    const extensionId = typeof payload?.extensionId === 'string' ? payload.extensionId : ''
    if (extensionId) {
      const entry =
        loaded.get(extensionId) ??
        [...loaded.values()].find((item) => item.info.identifier === extensionId)
      if (entry) teardownExtension(entry)
    }
    scheduleExtensionReconcile()
  })
  ws.on('SPINDLE_EXTENSION_ERROR', () => scheduleExtensionReconcile())
  ws.on('SPINDLE_EXTENSION_STATUS', (payload) => {
    if (payload?.operation === 'installed' || payload?.operation === 'removed') {
      scheduleExtensionReconcile()
    }
  })
  ws.on('CONNECTED', (payload) => {
    if (payload?.peer || payload?.notificationOnly) return
    scheduleExtensionReconcile()
  })
  ws.on('SETTINGS_UPDATED', (payload) => {
    const keys: string[] = Array.isArray(payload?.keys)
      ? payload.keys
      : typeof payload?.key === 'string'
        ? [payload.key]
        : []
    if (keys.length === 0) return
    settingsListeners.run(keys, payload?.values ?? {})
  })
  ws.onStatus((status) => {
    if (status !== 'open') return
    for (const message of pendingBackendSends.splice(0)) ws.send(message)
  })
}

let extensionReconcileTimer: ReturnType<typeof setTimeout> | null = null
function scheduleExtensionReconcile() {
  if (extensionReconcileTimer) clearTimeout(extensionReconcileTimer)
  extensionReconcileTimer = setTimeout(() => {
    extensionReconcileTimer = null
    void reconcileSpindleHost()
  }, 180)
}

// ─── Per-extension settings watchers ───────────────────────────────────────

type SettingsListener = { key: string; watchKey: string; cb: (value: unknown) => void; entry: LoadedExtension }

const settingsListeners = {
  items: new Set<SettingsListener>(),
  add(item: SettingsListener) {
    this.items.add(item)
    return () => this.items.delete(item)
  },
  run(changedKeys: string[], values: Record<string, unknown>) {
    for (const item of [...this.items]) {
      if (changedKeys.includes(item.watchKey) || changedKeys.includes(item.key)) {
        const hasValue = item.watchKey in values || item.key in values
        const fire = (value: unknown) => {
          try {
            item.cb(value)
          } catch (err) {
            console.error('[spindle] settings watcher failed', err)
          }
        }
        if (hasValue) {
          fire(item.watchKey in values ? values[item.watchKey] : values[item.key])
        } else {
          // SETTINGS_UPDATED bulk events carry keys only; re-read the changed
          // keys so watchers receive the new value instead of undefined.
          void apiGet<{ value: unknown }>(`/settings/${encodeURIComponent(item.key)}`)
            .then((row) => fire(row?.value))
            .catch((err) => console.error('[spindle] settings watcher refresh failed', err))
        }
      }
    }
  },
}

function settingFullKey(identifier: string, key: string) {
  return `spindle:${identifier}:${key}`
}

function validateSettingKey(key: string) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 200) {
    throw new Error('ctx.settings key must be a non-empty string under 200 characters')
  }
  if (key.startsWith('spindle:')) throw new Error('ctx.settings keys must not start with "spindle:"')
  return key
}

function activeConnectionState() {
  const app = appStore.get()
  const profile = app.connections.find((candidate) => candidate.id === app.activeProfileId)
  return {
    activeProfileId: app.activeProfileId ?? null,
    provider: profile?.provider ?? null,
    model: profile?.model ?? null,
  }
}

function sameConnectionState(
  a: ReturnType<typeof activeConnectionState>,
  b: ReturnType<typeof activeConnectionState>,
) {
  return a.activeProfileId === b.activeProfileId && a.provider === b.provider && a.model === b.model
}

const HOST_ACTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

function assertHostActionId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !HOST_ACTION_ID_PATTERN.test(value) || value.includes('..')) {
    throw new Error(`HOST_ACTION_INVALID_ID:${label}`)
  }
  return value
}

function surfaceActionParams(params: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (params === undefined) return {}
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('HOST_ACTION_INVALID_PARAMS:object')
  }
  const record = params as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new Error(`HOST_ACTION_INVALID_PARAMS:${key}`)
  }
  return record
}

// ─── Context construction ──────────────────────────────────────────────────

function buildContext(entry: LoadedExtension, manifest: Record<string, any>) {
  const ext = entry.ext
  const identifier = ext.identifier
  const dom = createExtensionDomApi(ext)
  const components = createComponentsApi(ext)
  const messages = createMessagesApi(ext, dom)
  const mountRoots = new Map<string, HTMLElement>()
  const cleanups = entry.cleanups

  const track = (dispose: () => void) => {
    cleanups.add(dispose)
    return () => {
      cleanups.delete(dispose)
      dispose()
    }
  }

  ensureMountObserver()

  // ── ui ──
  const spatialMapDrawerState = () => {
    const mapTab = spindleUi
      .get()
      .drawerTabs.find((tab) => tab.identifier === 'spindle_map' && tab.tabId === 'spatial_map')
    return {
      open: !!mapTab && appStore.get().mapOpen,
      tabId: mapTab?.key ?? null,
    }
  }
  const uiEvents = {
    getKeyboardState() {
      return { visible: false, insetBottom: 0, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight }
    },
    onKeyboardChange() {
      return () => undefined
    },
    getDrawerState() {
      if (identifier === 'spindle_map') return spatialMapDrawerState()
      return { open: appStore.get().drawerOpen, tabId: appStore.get().drawerTabId }
    },
    onDrawerChange(handler: (state: { open: boolean; tabId: string | null }) => void) {
      return appStore.subscribe(() => {
        if (identifier === 'spindle_map') {
          handler(spatialMapDrawerState())
          return
        }
        const s = appStore.get()
        handler({ open: s.drawerOpen, tabId: s.drawerTabId })
      })
    },
    getSettingsState() {
      return { open: appStore.get().settingsOpen, view: 'main' }
    },
    onSettingsChange(handler: (state: { open: boolean; view: string }) => void) {
      return appStore.subscribe(() => handler({ open: appStore.get().settingsOpen, view: 'main' }))
    },
    getModalState() {
      const modals = spindleUi.get().modals.filter((m) => m.extensionId === ext.id)
      return { activeModal: modals.at(-1)?.key ?? null }
    },
    onModalChange(handler: (state: { activeModal: string | null }) => void) {
      return spindleUi.subscribe(() => {
        const modals = spindleUi.get().modals.filter((m) => m.extensionId === ext.id)
        handler({ activeModal: modals.at(-1)?.key ?? null })
      })
    },
    bindActionHandlers(
      target: Element,
      handlers: Record<string, (event: Event) => void>,
      options?: { events?: string[]; attribute?: string },
    ) {
      const events = options?.events?.length ? options.events : ['click']
      const attribute = options?.attribute ?? 'id'
      const listeners: Array<[string, EventListener]> = []
      for (const type of events) {
        const listener = ((event: Event) => {
          const origin = event.target as Element | null
          const node = origin?.closest?.(`[${CSS.escape(attribute)}]`) ?? null
          if (!node || !target.contains(node)) return
          const id = node.getAttribute(attribute)
          if (id && handlers[id]) {
            try {
              handlers[id](event)
            } catch (err) {
              console.error('[spindle] action handler failed', err)
            }
          }
        }) as EventListener
        target.addEventListener(type, listener)
        listeners.push([type, listener])
      }
      const dispose = () => {
        for (const [type, listener] of listeners) target.removeEventListener(type, listener)
        listeners.length = 0
      }
      cleanups.add(dispose)
      return () => {
        cleanups.delete(dispose)
        dispose()
      }
    },
  }

  const geometry = {
    getUiScale: () => 1,
    toLayoutPx: (px: number) => px,
    layoutViewportSize: () => ({ width: window.innerWidth, height: window.innerHeight }),
    layoutElementRect: (el: Element) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height, top: r.top, left: r.left, right: r.right, bottom: r.bottom }
    },
    createResizeController() {
      return () => undefined
    },
  }

  function makeModalHandle(modal: ModalEntry) {
    return {
      root: modal.root,
      modalId: modal.modalId,
      dismiss() {
        dismissModal(modal.key)
      },
      setTitle(title: string) {
        modal.title = String(title)
        spindleUi.set({ modals: [...spindleUi.get().modals] })
      },
      onDismiss(handler: () => void) {
        modal.onDismiss.add(handler)
        return () => modal.onDismiss.delete(handler)
      },
    }
  }

  function dismissModal(key: string) {
    const modal = spindleUi.get().modals.find((m) => m.key === key)
    if (!modal) return
    spindleUi.set({ modals: spindleUi.get().modals.filter((m) => m.key !== key) })
    for (const handler of [...modal.onDismiss]) {
      try {
        handler()
      } catch (err) {
        console.error('[spindle] modal dismiss handler failed', err)
      }
    }
  }

  function openModal(options: { title: string; width?: number; maxHeight?: number; persistent?: boolean }): ModalEntry {
    const openCount = spindleUi.get().modals.filter((m) => m.extensionId === ext.id).length
    if (openCount >= 2) throw new Error('Maximum of 2 stacked modals per extension')
    const root = createRoot(ext, { 'data-spindle-modal': 'true' })
    root.className = 'sp-modal-body'
    const modal: ModalEntry = {
      key: `spindle-modal-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      extensionId: ext.id,
      identifier,
      extensionName: entry.info.name,
      modalId: `sp-modal-${Math.random().toString(36).slice(2, 9)}`,
      title: options.title ?? '',
      root,
      width: options.width,
      maxHeight: options.maxHeight,
      persistent: !!options.persistent,
      onDismiss: new Set(),
    }
    spindleUi.set({ modals: [...spindleUi.get().modals, modal] })
    return modal
  }

  const ui = {
    mount(point: string) {
      const existing = mountRoots.get(point)
      if (existing) {
        if (!existing.isConnected) attachMountRoot(existing, point)
        return existing
      }
      const root = createRoot(ext, { 'data-spindle-mount-root': point, 'data-spindle-mount-point': point })
      root.className = 'spindle-mount-root'
      mountRoots.set(point, root)
      attachMountRoot(root, point)
      cleanups.add(() => {
        pendingMountRoots.delete(root)
        root.remove()
      })
      return root
    },
    registerDrawerTab(options: {
      id: string
      title: string
      shortName?: string
      headerTitle?: string
      iconSvg?: string
      iconUrl?: string
      [key: string]: any
    }) {
      const root = createRoot(ext, { 'data-spindle-drawer-tab': String(options.id) })
      root.className = 'spindle-drawer-root'
      const key = `spindle:${ext.id}:tab:${options.id}`
      const tab: DrawerTabEntry = {
        key,
        extensionId: ext.id,
        identifier,
        extensionName: entry.info.name,
        tabId: String(options.id),
        title: options.headerTitle || options.title || String(options.id),
        shortName: options.shortName || options.title || String(options.id),
        iconSvg: options.iconSvg,
        iconUrl: options.iconUrl,
        badge: null,
        root,
        onActivate: new Set(),
        order: Number(options.order ?? 0),
      }
      spindleUi.set({ drawerTabs: [...spindleUi.get().drawerTabs, tab] })
      const handle = {
        root,
        tabId: key,
        setTitle(title: string) {
          tab.title = title
          spindleUi.set({ drawerTabs: [...spindleUi.get().drawerTabs] })
        },
        setShortName(shortName: string) {
          tab.shortName = shortName
          spindleUi.set({ drawerTabs: [...spindleUi.get().drawerTabs] })
        },
        setBadge(text: string | null) {
          tab.badge = text
          spindleUi.set({ drawerTabs: [...spindleUi.get().drawerTabs] })
        },
        activate() {
          openDrawerTab(key)
        },
        destroy() {
          spindleUi.set({ drawerTabs: spindleUi.get().drawerTabs.filter((t) => t !== tab) })
          if (appStore.get().drawerTabId === key) closeDrawerTab()
          if (identifier === 'spindle_map' && appStore.get().mapOpen) {
            appStore.set({ mapOpen: false })
          }
          root.remove()
        },
        onActivate(handler: () => void) {
          tab.onActivate.add(handler)
          return () => tab.onActivate.delete(handler)
        },
      }
      cleanups.add(() => handle.destroy())
      return handle
    },
    registerSettingsTab(options: { id: string; title: string; position?: string; order?: number; [key: string]: any }) {
      const root = createRoot(ext)
      root.className = 'spindle-settings-tab-root'
      const key = `spindle:${ext.id}:settings:${options.id}`
      const tab: SettingsTabEntry = {
        key,
        extensionId: ext.id,
        identifier,
        title: options.title || String(options.id),
        root,
        position: options.position,
        order: options.order,
      }
      spindleUi.set({ settingsTabs: [...spindleUi.get().settingsTabs, tab] })
      const handle = {
        root,
        tabId: key,
        setTitle(title: string) {
          tab.title = title
          spindleUi.set({ settingsTabs: [...spindleUi.get().settingsTabs] })
        },
        destroy() {
          spindleUi.set({ settingsTabs: spindleUi.get().settingsTabs.filter((t) => t !== tab) })
          root.remove()
        },
      }
      cleanups.add(() => handle.destroy())
      return handle
    },
    registerCharacterEditorTab(options: { id: string; title?: string }) {
      const root = createRoot(ext)
      return {
        root,
        tabId: `spindle:${ext.id}:character:${options.id}`,
        destroy() {
          root.remove()
        },
      }
    },
    registerConnectionEditorTab(options: { id: string; title?: string }) {
      const root = createRoot(ext)
      return {
        root,
        tabId: `spindle:${ext.id}:connection:${options.id}`,
        destroy() {
          root.remove()
        },
      }
    },
    registerPresetEditorTab(options: { id: string; title?: string }) {
      const root = createRoot(ext)
      return {
        root,
        tabId: `spindle:${ext.id}:preset:${options.id}`,
        destroy() {
          root.remove()
        },
      }
    },
    registerPresetEditorToolbarItem() {
      return { destroy() {} }
    },
    createFloatWidget(options: Record<string, any> = {}) {
      const root = createRoot(ext, { 'data-spindle-float-widget': 'true' })
      root.className = 'spindle-float-root'
      const w = Number(options.width) || 320
      const h = Number(options.height) || 240
      const entry2: FloatWidgetEntry = {
        key: `spindle-widget-${ext.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        extensionId: ext.id,
        identifier,
        widgetId: `sp-widget-${Math.random().toString(36).slice(2, 9)}`,
        root,
        chromeless: !!options.chromeless,
        fullscreen: !!options.fullscreen,
        visible: true,
        x: options.initialPosition?.x ?? Math.max(16, window.innerWidth - w - 24),
        y: options.initialPosition?.y ?? 96,
        w,
        h,
        tooltip: options.tooltip,
      }
      spindleUi.set({ floatWidgets: [...spindleUi.get().floatWidgets, entry2] })
      const notify = () => spindleUi.set({ floatWidgets: [...spindleUi.get().floatWidgets] })
      const handle = {
        root,
        widgetId: entry2.widgetId,
        moveTo(x: number, y: number) {
          entry2.x = x
          entry2.y = y
          notify()
        },
        getPosition() {
          return { x: entry2.x, y: entry2.y }
        },
        setSize(width: number, height: number) {
          entry2.w = width
          entry2.h = height
          notify()
        },
        setVisible(visible: boolean) {
          entry2.visible = !!visible
          notify()
        },
        isVisible() {
          return entry2.visible
        },
        setFullscreen(fullscreen: boolean) {
          entry2.fullscreen = !!fullscreen
          notify()
        },
        isFullscreen() {
          return entry2.fullscreen
        },
        setTouchScrollMode() {},
        destroy() {
          spindleUi.set({ floatWidgets: spindleUi.get().floatWidgets.filter((w2) => w2 !== entry2) })
          root.remove()
        },
        onDragEnd(handler: (pos: { x: number; y: number }) => void) {
          entry2.onDragEnd = handler
          return () => {
            entry2.onDragEnd = undefined
          }
        },
      }
      cleanups.add(() => handle.destroy())
      return handle
    },
    requestDockPanel(options: Record<string, any> = {}) {
      return ui.createFloatWidget({
        width: options.width ?? 360,
        height: options.height ?? 420,
        chromeless: false,
        tooltip: options.title,
      })
    },
    requestTabLocation() {},
    getBuiltInTabTitle(tabId: string) {
      const builtIn: Record<string, string> = {
        settings: 'Settings',
        theme: 'Theme',
        characters: 'Characters',
        personas: 'Personas',
        lorebook: 'Lorebook',
        prompt: 'Prompt',
        summary: 'Summary',
        branches: 'Branches',
      }
      return builtIn[tabId]
    },
    getTabLocation() {
      return 'drawer'
    },
    getBuiltInTabRoot(tabId: string) {
      const el = document.querySelector(`[data-spindle-builtin-tab="${CSS.escape(tabId)}"]`)
      return (el as HTMLElement | null) ?? undefined
    },
    mountApp() {
      const root = createRoot(ext, { 'data-spindle-app-mount': 'true' })
      root.className = 'spindle-app-mount'
      document.body.appendChild(root)
      const handle = {
        root,
        mountId: `sp-app-${Math.random().toString(36).slice(2, 8)}`,
        destroy() {
          root.remove()
        },
      }
      cleanups.add(() => handle.destroy())
      return handle
    },
    registerInputBarAction(options: { id: string; label: string; subtitle?: string; iconSvg?: string; iconUrl?: string; enabled?: boolean }) {
      const key = `spindle:${ext.id}:input:${options.id}`
      const entry3: InputActionEntry = {
        key,
        extensionId: ext.id,
        identifier,
        actionId: String(options.id),
        label: options.label,
        subtitle: options.subtitle,
        iconSvg: options.iconSvg,
        iconUrl: options.iconUrl,
        enabled: options.enabled !== false,
        handler: null,
      }
      spindleUi.set({ inputActions: [...spindleUi.get().inputActions, entry3] })
      const notify = () => spindleUi.set({ inputActions: [...spindleUi.get().inputActions] })
      const handle = {
        actionId: entry3.actionId,
        setLabel(label: string) {
          entry3.label = label
          notify()
        },
        setSubtitle(subtitle?: string) {
          entry3.subtitle = subtitle
          notify()
        },
        setEnabled(enabled: boolean) {
          entry3.enabled = !!enabled
          notify()
        },
        onClick(handler: () => void) {
          entry3.handler = handler
          return () => {
            if (entry3.handler === handler) entry3.handler = null
          }
        },
        destroy() {
          spindleUi.set({ inputActions: spindleUi.get().inputActions.filter((a) => a !== entry3) })
        },
      }
      cleanups.add(() => handle.destroy())
      return handle
    },
    registerCssComponent() {
      return () => undefined
    },
    registerComponentOverride() {
      return { destroy() {} }
    },
    registerDomDecorator(options: any) {
      if (!options || typeof options.mount !== 'string' || typeof options.render !== 'function') {
        return () => undefined
      }
      const dispose = registerDecorator(ext, options)
      cleanups.add(dispose)
      return () => {
        cleanups.delete(dispose)
        dispose()
      }
    },
    registerHostIntentHandler() {
      return () => undefined
    },
    showModal(options: { title: string; width?: number; maxHeight?: number; persistent?: boolean }) {
      return makeModalHandle(openModal(options))
    },
    showConfirm(options: { title: string; message: string; variant?: 'info' | 'warning' | 'danger' | 'success'; confirmLabel?: string; cancelLabel?: string }) {
      return new Promise<{ confirmed: boolean }>((resolve) => {
        const entry4: ConfirmEntry = {
          key: `spindle-confirm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          extensionId: ext.id,
          extensionName: entry.info.name,
          title: options.title ?? '',
          message: options.message ?? '',
          variant: options.variant || 'info',
          confirmLabel: options.confirmLabel || 'Confirm',
          cancelLabel: options.cancelLabel || 'Cancel',
          resolve,
          settled: false,
        }
        spindleUi.set({ confirms: [...spindleUi.get().confirms, entry4] })
        cleanups.add(() => settleConfirm(entry4.key, false))
      })
    },
    showContextMenu(options: { position: { x: number; y: number }; items: any[] }) {
      return new Promise<{ selectedKey: string | null }>((resolve) => {
        const entry5: ContextMenuEntry = {
          key: `spindle-menu-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          extensionId: ext.id,
          x: options.position?.x ?? 0,
          y: options.position?.y ?? 0,
          items: Array.isArray(options.items) ? options.items : [],
          resolve,
          settled: false,
        }
        spindleUi.set({ contextMenus: [...spindleUi.get().contextMenus, entry5] })
        cleanups.add(() => settleContextMenu(entry5.key, null))
      })
    },
    events: uiEvents,
    geometry,
  }

  // ── events ──
  // The alt only shows one chat; forwarding another chat's generation events
  // to extension frontends makes Prism hydrate that message id against the
  // state it loaded for the open chat (the exact "not available for hydration
  // yet" failure). Keep those events scoped to the alt's active chat.
  const CHAT_SCOPED_GENERATION_EVENTS = new Set([
    'GENERATION_STARTED',
    'GENERATION_IN_PROGRESS',
    'STREAM_TOKEN_RECEIVED',
    'GENERATION_ENDED',
    'GENERATION_STOPPED',
    'GENERATION_METRICS_READY',
  ])
  const events = {
    on(event: string, handler: (payload: any) => void) {
      if (event === 'USER_LOGGED_OUT') {
        return wireOnGlobal('lv:logged-out', handler)
      }
      const accepts = (payload: any) => {
        if (!CHAT_SCOPED_GENERATION_EVENTS.has(event)) return true
        return !(payload && typeof payload.chatId === 'string' && payload.chatId !== appStore.get().activeChatId)
      }
      const offWs = ws.on(event, (payload) => {
        if (accepts(payload)) handler(payload)
      })
      const winHandler = ((e: Event) => {
        const detail = (e as CustomEvent).detail
        if (accepts(detail)) handler(detail)
      }) as EventListener
      window.addEventListener(`spindle:${event}`, winHandler)
      const dispose = () => {
        offWs()
        window.removeEventListener(`spindle:${event}`, winHandler)
      }
      cleanups.add(dispose)
      return () => {
        cleanups.delete(dispose)
        dispose()
      }
    },
    emit(event: string, payload: unknown) {
      window.dispatchEvent(new CustomEvent(`spindle:${event}`, { detail: payload }))
    },
  }

  // ── settings ──
  const settingsCoreKeys = new Map<string, () => unknown>([
    ['theme', () => appStore.get().startup.theme],
    ['favorites', () => appStore.get().startup.favorites],
    ['chatWidthMode', () => appStore.get().startup.chatWidthMode],
    ['chatContentMaxWidth', () => appStore.get().startup.chatContentMaxWidth],
    ['drawerSettings', () => appStore.get().startup.drawerSettings],
    ['spindleSettings', () => appStore.get().startup.spindleSettings],
    ['connectionsPickerSettings', () => appStore.get().startup.connectionsPickerSettings],
  ])

  const settings = {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      const k = settingFullKey(identifier, validateSettingKey(key))
      try {
        const row = await apiGet<{ key: string; value: T }>(`/settings/${encodeURIComponent(k)}`)
        return row?.value
      } catch {
        return undefined
      }
    },
    async set<T = unknown>(key: string, value: T): Promise<void> {
      const k = settingFullKey(identifier, validateSettingKey(key))
      await apiPut(`/settings/${encodeURIComponent(k)}`, { value })
      settingsListeners.run([k], { [k]: value })
    },
    async remove(key: string): Promise<void> {
      const k = settingFullKey(identifier, validateSettingKey(key))
      try {
        await apiDelete(`/settings/${encodeURIComponent(k)}`)
      } catch {
        /* missing is fine */
      }
    },
    watch<T = unknown>(key: string, cb: (value: T | undefined) => void): () => void {
      const full = settingFullKey(identifier, validateSettingKey(key))
      const item: SettingsListener = { key: full, watchKey: full, cb: cb as (value: unknown) => void, entry }
      const off = settingsListeners.add(item)
      const winHandler = ((e: Event) => {
        const detail = (e as CustomEvent).detail
        if (detail?.key === full) cb(detail.value)
      }) as EventListener
      window.addEventListener('lumiverse:setting-changed', winHandler)
      cleanups.add(off)
      return () => {
        cleanups.delete(off)
        off()
        window.removeEventListener('lumiverse:setting-changed', winHandler)
      }
    },
    core: {
      get<T = unknown>(key: string): T | undefined {
        const getter = settingsCoreKeys.get(key)
        return getter ? (getter() as T) : undefined
      },
      watch(key: string, cb: (value: unknown) => void) {
        return appStore.subscribe(() => cb(settingsCoreKeys.get(key)?.()))
      },
      list() {
        return [...settingsCoreKeys.keys()].map((key) => ({ key, permission: null }))
      },
      isReady() {
        return true
      },
    },
  }

  // ── permissions ──
  const permissions = {
    async getGranted(): Promise<string[]> {
      try {
        const res = await apiGet<{ requested: string[]; granted: string[] }>(`${SPINDLE}/${ext.id}/permissions`)
        if (Array.isArray(res.granted)) entry.grantedPermissions = res.granted
        return [...entry.grantedPermissions]
      } catch {
        return [...entry.grantedPermissions]
      }
    },
    async request(list: string[], options?: { reason?: string }): Promise<string[]> {
      const requested = Array.isArray(list) ? list.filter((p) => typeof p === 'string') : []
      if (requested.length === 0) return []
      const already = new Set(entry.grantedPermissions)
      const missing = requested.filter((p) => !already.has(p))
      if (missing.length === 0) return [...already]
      const confirmed = await ui.showConfirm({
        title: `${entry.info.name} requests permissions`,
        message: `${options?.reason ? `${options.reason}\n\n` : ''}${missing.join(', ')}`,
        variant: 'warning',
        confirmLabel: 'Grant',
      })
      if (!confirmed.confirmed) return [...entry.grantedPermissions]
      try {
        const res = await apiPost<{ requested: string[]; granted: string[] }>(`${SPINDLE}/${ext.id}/permissions`, {
          grant: missing,
          revoke: [],
        })
        if (Array.isArray(res.granted)) entry.grantedPermissions = res.granted
      } catch (err) {
        toast('error', `Permission request failed: ${errorMessage(err)}`)
      }
      return [...entry.grantedPermissions]
    },
  }

  // ── messages integration ──
  const messageIds = () => appStore.get().messages
  const messagesApi = {
    ...messages,
    getLatestMessageId(): string | null {
      const list = messageIds()
      return list.at(-1)?.id ?? null
    },
    getMessageIdAtIndex(index: number): string | null {
      const list = messageIds()
      return index < 0 ? list.at(index)?.id ?? null : list[index]?.id ?? null
    },
    listMessageIds(): string[] {
      return messageIds().map((m) => m.id)
    },
    getContent(id: string): string | null {
      const message = messageIds().find((m) => m.id === id)
      if (!message) return null
      return message.swipes?.[message.swipe_id] ?? message.content ?? null
    },
    getRecent(limit: number) {
      const list = messageIds()
      return list.slice(Math.max(0, list.length - Math.max(0, limit)))
    },
    async get(messageId: string) {
      if (typeof messageId !== 'string' || !messageId) return null
      const found = messageIds().find((message) => message.id === messageId)
      if (found) return structuredClone(found)
      const chatId = appStore.get().activeChatId
      if (!chatId) return null
      try {
        return await apiGet(
          `/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
        )
      } catch {
        return null
      }
    },
    async list(chatId?: string) {
      const target = chatId ?? appStore.get().activeChatId
      if (!target) return []
      const out: any[] = []
      let offset = 0
      while (true) {
        const page = await apiGet<any>(
          `/chats/${encodeURIComponent(target)}/messages?limit=200&offset=${offset}`,
        )
        const data = Array.isArray(page?.data) ? page.data : []
        out.push(...data)
        const total = typeof page?.total === 'number' ? page.total : out.length
        if (data.length === 0 || out.length >= total) break
        offset += data.length
      }
      return out
    },
  }

  // ── chats / characters / connections ──
  const chats = {
    async listForCharacter(characterId: string) {
      return apiGet<any[]>(`/chats/character-chats/${encodeURIComponent(characterId)}`)
    },
    async getMessages(
      chatId: string,
      options?: { limit?: number; offset?: number; tail?: boolean },
    ): Promise<any> {
      const limit =
        options?.limit === undefined || !Number.isFinite(options.limit)
          ? 200
          : Math.max(0, Math.min(200, Math.floor(options.limit)))
      const qs = new URLSearchParams({ limit: String(limit) })
      if (options?.offset != null) qs.set('offset', String(options.offset))
      if (options?.tail === true) qs.set('tail', 'true')
      return apiGet<any>(`/chats/${encodeURIComponent(chatId)}/messages?${qs.toString()}`)
    },
    async listRecent(options?: { limit?: number; offset?: number; search?: string }) {
      const qs = new URLSearchParams()
      qs.set('limit', String(Math.max(0, Math.min(200, options?.limit ?? 50))))
      if (options?.offset != null) qs.set('offset', String(options.offset))
      if (options?.search) qs.set('search', options.search)
      return apiGet<any>(`/chats/recent?${qs.toString()}`)
    },
    async listRecentGrouped(options?: { limit?: number; offset?: number }) {
      const qs = new URLSearchParams()
      qs.set('limit', String(Math.max(0, Math.min(200, options?.limit ?? 50))))
      if (options?.offset != null) qs.set('offset', String(options.offset))
      return apiGet<any>(`/chats/recent-grouped?${qs.toString()}`)
    },
    async update(chatId: string, input: Record<string, unknown>) {
      return apiPut(`/chats/${encodeURIComponent(chatId)}`, input)
    },
    async delete(chatId: string) {
      await apiDelete(`/chats/${encodeURIComponent(chatId)}`)
    },
    async updateMessage(chatId: string, messageId: string, input: { content?: string }) {
      return apiPut(`/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`, input)
    },
  }

  const characters = {
    async get(characterId: string) {
      return apiGet(`/characters/${encodeURIComponent(characterId)}`)
    },
  }

  const connections = {
    list(options?: { kind?: string }) {
      if (options?.kind && options.kind !== 'llm') return []
      return appStore.get().connections.map((c) => ({ ...c }))
    },
    getActive(kind?: string) {
      if (kind === undefined) return activeConnectionState()
      if (kind === 'llm') return Promise.resolve(activeConnectionState())
      return Promise.resolve({ activeProfileId: null, provider: null, model: null })
    },
    async setActive(id: string) {
      await selectActiveConnection(id)
    },
    async setActiveAcknowledged(id: string, _reason?: string) {
      await selectActiveConnection(id)
    },
    subscribe(handler: (state: ReturnType<typeof activeConnectionState>) => void) {
      let last = activeConnectionState()
      return appStore.subscribe(() => {
        const next = activeConnectionState()
        if (sameConnectionState(last, next)) return
        last = next
        handler({ ...next })
      })
    },
    async models(_id: string) {
      return []
    },
    organization: {
      get: () => undefined,
      watch: () => () => undefined,
    },
  }

  const state = {
    get(selector: string): unknown {
      const app = appStore.get()
      switch (selector) {
        case 'ui.drawer':
          return { open: app.drawerOpen, tabId: app.drawerTabId }
        case 'ui.settings':
          return { open: app.settingsOpen, view: 'main' }
        case 'ui.activeModal':
          return spindleUi.get().modals.at(-1)?.key ?? null
        case 'chat.active':
          return { chatId: app.activeChatId, characterId: app.activeChat?.character_id ?? null }
        case 'chat.messageCount':
          return app.messages.length
        case 'characters.favorites':
          return app.startup.favorites ?? []
        case 'connections.profiles':
          return app.connections
        case 'connections.active':
          return activeConnectionState()
        case 'loom.activePresetId':
          return app.activeLoomPresetId
        case 'persona.activeId':
          return app.activePersonaId
        default:
          if (selector.startsWith('setting:')) return settingsCoreKeys.get(selector.slice('setting:'.length))?.()
          return undefined
      }
    },
    subscribe(selector: string, handler: (value: unknown) => void) {
      const notify = () => handler(state.get(selector))
      const off = appStore.subscribe(notify)
      const off2 = spindleUi.subscribe(notify)
      return () => {
        off()
        off2()
      }
    },
    list() {
      return [
        'ui.drawer',
        'ui.settings',
        'ui.activeModal',
        'chat.active',
        'chat.messageCount',
        'characters.favorites',
        'connections.active',
        'connections.profiles',
        'loom.activePresetId',
        'persona.activeId',
      ]
    },
    revokePermissions() {},
    dispose() {},
  }

  const composer = {
    getState() {
      const bridge = getComposerBridge()
      return { text: bridge?.getText() ?? '', focused: document.activeElement?.classList.contains('composer-input') ?? false }
    },
    onChange(handler: (state: { text: string; focused: boolean }) => void) {
      // Poll-free: wrap the bridge so text changes call the handler.
      return registerComposerListener((state) => handler(state))
    },
    setText(text: string) {
      getComposerBridge()?.setText(text)
    },
    insertText(text: string, options?: { at?: 'caret' | 'end' }) {
      getComposerBridge()?.insertText(text)
      void options
    },
    focus() {
      getComposerBridge()?.focus()
    },
    send() {
      getComposerBridge()?.send()
    },
  }

  const systemAudio = {
    isAvailable: () => false,
    start() {
      return { ready: Promise.reject(new Error('System audio capture is not available in this frontend')), stop() {} }
    },
  }

  const emptyAudio = {
    listProviders: () => [],
    prepare: () => Promise.reject(new Error('Speech services are not available in this frontend')),
    start: () => Promise.reject(new Error('Speech services are not available in this frontend')),
    transcribe: () => Promise.reject(new Error('Speech services are not available in this frontend')),
    speak: () => Promise.resolve(),
    stop: () => undefined,
    isSpeaking: () => false,
    subscribe: () => () => undefined,
  }

  const uploads = {
    pickFile(options?: { accept?: string[]; multiple?: boolean; maxSizeBytes?: number }) {
      return new Promise<Array<{ name: string; mimeType: string; sizeBytes: number; bytes: Uint8Array }>>((resolve) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.style.display = 'none'
        if (options?.multiple) input.multiple = true
        if (options?.accept?.length) input.accept = options.accept.join(',')
        let settled = false
        const settle = (files: Array<{ name: string; mimeType: string; sizeBytes: number; bytes: Uint8Array }>) => {
          if (settled) return
          settled = true
          input.removeEventListener('cancel', onCancel)
          input.remove()
          resolve(files)
        }
        function onCancel() {
          settle([])
        }
        input.onchange = async () => {
          if (settled) return
          input.removeEventListener('cancel', onCancel)
          const files = Array.from(input.files ?? [])
          const out: Array<{ name: string; mimeType: string; sizeBytes: number; bytes: Uint8Array }> = []
          for (const file of files) {
            if (options?.maxSizeBytes && file.size > options.maxSizeBytes) continue
            out.push({
              name: file.name,
              mimeType: file.type || 'application/octet-stream',
              sizeBytes: file.size,
              bytes: new Uint8Array(await file.arrayBuffer()),
            })
          }
          settle(out)
        }
        input.addEventListener('cancel', onCancel, { once: true })
        document.body.appendChild(input)
        try {
          input.click()
        } catch {
          settle([])
        }
      })
    },
  }

  const filesApi = {
    async download(fileId: string) {
      const res = await api(`/spindle-files/files-transport/${encodeURIComponent(fileId)}`, { raw: true })
      const blob = await (res as Response).blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = fileId
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    },
  }

  const toastApi = Object.assign(
    (kind: string, message: string) => {
      toast(kind === 'error' ? 'error' : kind === 'success' ? 'ok' : 'info', String(message))
    },
    {
      error: (message: string, _options?: unknown) => toast('error', String(message)),
      info: (message: string, _options?: unknown) => toast('info', String(message)),
      success: (message: string, _options?: unknown) => toast('ok', String(message)),
      warning: (message: string, _options?: unknown) => toast('info', String(message)),
    },
  )

  const ctx: Record<string, any> = {
    manifest: { ...manifest, identifier, name: entry.info.name, version: entry.info.version },
    host: Object.freeze({
      descriptorVersion: 1,
      lumiverseVersion: '0.1.0-next',
      capabilities: Object.freeze({
        ...HOST_CAPABILITIES,
        'frontend-session-origin-v1': 1,
        'message-preset-context-v1': 1,
        'message-tag-display-slot-v1': 1,
        'desktop-keybindings-editor-v1': 0,
        'shared-select-pagination-v1': 0,
      }),
      extensionInstallationId: ext.id,
      surfaces: {
        list: () => [],
        subscribe: () => () => undefined,
        invoke(ref: { kind?: unknown; id?: unknown } | null | undefined, params?: Record<string, unknown>) {
          if (!ref || typeof ref !== 'object' || ref.kind !== 'entity_action') {
            throw new Error(`HOST_ACTION_UNMAPPED:${String(ref?.kind)}:${String(ref?.id)}`)
          }
          const actionId = String(ref.id)
          if (actionId === 'switch_preset') {
            const actionParams = surfaceActionParams(params, ['presetId'])
            const presetId = assertHostActionId(actionParams.presetId, 'presetId')
            const app = appStore.get()
            if (app.presetRegistry.length > 0 && !app.presetRegistry.some((preset) => preset.id === presetId)) {
              throw new Error('HOST_ACTION_NOT_FOUND:presetId')
            }
            return selectActivePreset(presetId)
          }
          if (actionId === 'switch_persona') {
            const actionParams = surfaceActionParams(params, ['personaId'])
            const personaId = assertHostActionId(actionParams.personaId, 'personaId')
            if (!appStore.get().personas.some((persona) => persona.id === personaId)) {
              throw new Error('HOST_ACTION_NOT_FOUND:personaId')
            }
            return selectChatPersona(personaId)
          }
          throw new Error(`HOST_ACTION_UNMAPPED:entity_action:${actionId}`)
        },
        registerDeepLinkTarget: () => () => undefined,
      },
    }),
    frontendSessionId,
    uuid: {
      v4: () => globalThis.crypto.randomUUID(),
      v7: () => globalThis.crypto.randomUUID(),
    },
    locale: {
      get: () => 'en',
      subscribe: () => () => undefined,
    },
    theme: {
      version: 1,
      openEditor(_options?: { target?: 'global' | 'assets' | 'component'; componentId?: string }) {
        // This frontend has no native Theme Editor; report that nothing opened.
        return false
      },
      packs: {
        exportDraft: async () => {
          throw new Error('Theme packs are not supported by this frontend')
        },
        importArchive: async () => {
          throw new Error('Theme packs are not supported by this frontend')
        },
        installDraft: async () => {
          throw new Error('Theme packs are not supported by this frontend')
        },
      },
      request: async (req: { operation: string; args?: Record<string, unknown> }) => {
        if (req?.operation === 'state') {
          return { currentTheme: appStore.get().startup.theme, savedThemes: [], draft: null }
        }
        if (req?.operation === 'validate') return { valid: true, errors: [] }
        if (req?.operation === 'export_current') return { theme: appStore.get().startup.theme ?? null }
        return { ok: false, error: `Theme operation "${req?.operation}" is not supported by this frontend` }
      },
    },
    client: {
      getInfo: () => ({
        kind: 'browser',
        platform: /Mac/.test(navigator.platform) ? 'macos' : /Win/.test(navigator.platform) ? 'windows' : /Linux/.test(navigator.platform) ? 'linux' : 'unknown',
        isMobile: false,
        bridges: { desktop: false, ios: false, android: false },
      }),
    },
    assets: {
      url: (relativePath: string) =>
        `/api/v1/spindle/${ext.id}/frontend-assets/${relativePath.replace(/^\/+/, '')}`,
      loadModule: (relativePath: string) =>
        import(/* @vite-ignore */ `/api/v1/spindle/${ext.id}/frontend-assets/${relativePath.replace(/^\/+/, '')}`),
    },
    dom,
    components,
    events,
    messages: messagesApi,
    chats,
    characters,
    settings,
    permissions,
    state,
    connections,
    composer,
    uploads,
    files: filesApi,
    systemAudio,
    stt: emptyAudio,
    tts: emptyAudio,
    worldBooks: {
      list: async () => apiGet<any>('/world-books'),
      entries: async (bookId: string) => apiGet<any>(`/world-books/${encodeURIComponent(bookId)}`),
    },
    tokens: {
      countText: async () => 0,
      countMessages: async () => 0,
      countChat: async () => 0,
      countTextBatch: async (texts: string[]) => texts.map(() => 0),
    },
    display: {
      registerResolver: () => () => undefined,
      invalidate: () => undefined,
      setExpression: () => undefined,
    },
    containers: {
      registerContainer: () => () => undefined,
      unregisterContainer: () => undefined,
    },
    processes: {
      register: () => () => undefined,
      list: () => [],
    },
    ui,
    ready() {
      markReady(entry)
    },
    deferReady() {
      if (entry.ready || entry.setupComplete) {
        console.warn('[spindle] deferReady called after setup finished')
        return
      }
      entry.deferred = true
      if (entry.readyTimer) clearTimeout(entry.readyTimer)
      entry.readyTimer = setTimeout(() => markReady(entry), 10_000)
    },
    onTeardown(handler: () => void) {
      entry.onTeardown.add(handler)
      return () => entry.onTeardown.delete(handler)
    },
    getActiveChat() {
      const app = appStore.get()
      return { chatId: app.activeChatId, characterId: app.activeChat?.character_id ?? null }
    },
    sendToBackend(payload: unknown) {
      sendToBackend(entry, payload)
    },
    onBackendMessage(handler: (payload: unknown) => void) {
      entry.backendHandlers.add(handler)
      return () => entry.backendHandlers.delete(handler)
    },
    toast: toastApi,
  }

  // Spatial Map is surfaced through the native workspace pane. Floating it
  // would break that workspace and duplicate its header, so the integrated
  // host does not expose the floating-surface capability to this extension.
  if (identifier === 'spindle_map') {
    ctx.ui.createFloatWidget = undefined
    ctx.ui.requestDockPanel = undefined
  }

  return { ctx, dom, rootCleanups: cleanups }
}

function wireOnGlobal(event: string, handler: (payload: any) => void): () => void {
  const listener = ((e: Event) => handler((e as CustomEvent).detail)) as EventListener
  window.addEventListener(event, listener)
  return () => window.removeEventListener(event, listener)
}

// Host capabilities come from the shared type package when available.
import { SPINDLE_HOST_CAPABILITIES } from 'lumiverse-spindle-types'
const HOST_CAPABILITIES: Record<string, number> = { ...(SPINDLE_HOST_CAPABILITIES as Record<string, number>) }

function markReady(entry: LoadedExtension) {
  if (entry.ready) return
  entry.ready = true
  if (entry.readyTimer) {
    clearTimeout(entry.readyTimer)
    entry.readyTimer = null
  }
  flushBackendQueue(entry)
}

function settleConfirm(key: string, confirmed: boolean) {
  const list = spindleUi.get().confirms
  const item = list.find((c) => c.key === key)
  if (!item || item.settled) return
  item.settled = true
  spindleUi.set({ confirms: spindleUi.get().confirms.filter((c) => c.key !== key) })
  try {
    item.resolve({ confirmed })
  } catch (err) {
    console.error('[spindle] confirm resolve failed', err)
  }
}

export function resolveConfirm(key: string, confirmed: boolean) {
  settleConfirm(key, confirmed)
}

export function settleContextMenu(key: string, selectedKey: string | null) {
  const list = spindleUi.get().contextMenus
  const item = list.find((c) => c.key === key)
  if (!item || item.settled) return
  item.settled = true
  spindleUi.set({ contextMenus: spindleUi.get().contextMenus.filter((c) => c.key !== key) })
  try {
    item.resolve({ selectedKey })
  } catch (err) {
    console.error('[spindle] context menu resolve failed', err)
  }
}

export function resolveContextMenu(key: string, selectedKey: string | null) {
  settleContextMenu(key, selectedKey)
}

export function dismissModalByKey(key: string) {
  const modal = spindleUi.get().modals.find((m) => m.key === key)
  if (!modal) return
  spindleUi.set({ modals: spindleUi.get().modals.filter((m) => m.key !== key) })
  for (const handler of [...modal.onDismiss]) {
    try {
      handler()
    } catch (err) {
      console.error('[spindle] modal dismiss handler failed', err)
    }
  }
}

// ─── Composer listeners ───────────────────────────────────────────────────

type ComposerListener = (state: { text: string; focused: boolean }) => void
const composerListeners = new Set<ComposerListener>()

export function registerComposerListener(listener: ComposerListener) {
  composerListeners.add(listener)
  return () => composerListeners.delete(listener)
}

export function notifyComposerChange(state: { text: string; focused: boolean }) {
  for (const listener of [...composerListeners]) {
    try {
      listener(state)
    } catch (err) {
      console.error('[spindle] composer listener failed', err)
    }
  }
}

// ─── Extension loading ────────────────────────────────────────────────────

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name
  return String(err)
}

async function loadExtension(info: ExtensionInfo) {
  setRuntimeStatus(info.identifier, info.name, 'loading')
  try {
    const manifest = await apiGet<Record<string, any>>(`${SPINDLE}/${info.id}/manifest`)
    const entry: LoadedExtension = {
      info,
      manifest,
      ext: { id: info.id, identifier: info.identifier, name: info.name },
      alive: true,
      setupComplete: false,
      ready: false,
      deferred: false,
      readyTimer: null,
      backendHandlers: new Set(),
      backendQueue: [],
      cleanups: new Set(),
      ctx: {},
      onTeardown: new Set(),
      grantedPermissions: [...(info.granted_permissions ?? [])],
    }
    const { ctx } = buildContext(entry, manifest)
    entry.ctx = ctx
    loaded.set(info.id, entry)

    const cacheKey = manifest.frontend_cache_key ?? (info as any).updated_at ?? info.version
    const url = `/api/v1/spindle/${info.id}/frontend?v=${encodeURIComponent(String(cacheKey))}`
    const mod: any = await import(/* @vite-ignore */ url)
    const setup = mod?.setup ?? mod?.default
    if (typeof setup !== 'function') {
      throw new Error('Extension frontend does not export setup(ctx)')
    }
    await setup(ctx)
    entry.setupComplete = true
    if (!entry.ready) {
      if (entry.deferred) {
        if (!entry.readyTimer) entry.readyTimer = setTimeout(() => markReady(entry), 10_000)
      } else {
        markReady(entry)
      }
    }
    setRuntimeStatus(info.identifier, info.name, 'ready')
    console.info(`[spindle] loaded ${info.identifier} v${info.version}`)
  } catch (err) {
    console.error(`[spindle] failed to load ${info.identifier}`, err)
    setRuntimeStatus(info.identifier, info.name, 'error', describeError(err))
    const entry = loaded.get(info.id)
    if (entry) teardownExtension(entry)
  }
}

function teardownExtension(entry: LoadedExtension) {
  if (!entry.alive) return
  entry.alive = false
  if (entry.readyTimer) clearTimeout(entry.readyTimer)
  for (const handler of [...entry.onTeardown]) {
    try {
      handler()
    } catch (err) {
      console.error('[spindle] teardown handler failed', err)
    }
  }
  entry.onTeardown.clear()
  for (const dispose of [...entry.cleanups]) {
    try {
      dispose()
    } catch (err) {
      console.error('[spindle] cleanup failed', err)
    }
  }
  entry.cleanups.clear()
  try {
    entry.ctx?.dom?.cleanup?.()
  } catch {
    /* ignore */
  }
  unregisterTagInterceptorsByExtension(entry.info.identifier)
  clearExtensionThemeOverride(entry.info.id)
  clearExtensionThemeOverride(entry.info.identifier)
  removeWidgetsByExtension(entry.info.id)
  removeDecoratorsByExtension(entry.info.id)
  spindleUi.set({
    drawerTabs: spindleUi.get().drawerTabs.filter((t) => t.extensionId !== entry.info.id),
    inputActions: spindleUi.get().inputActions.filter((a) => a.extensionId !== entry.info.id),
    floatWidgets: spindleUi.get().floatWidgets.filter((w) => w.extensionId !== entry.info.id),
    modals: spindleUi.get().modals.filter((m) => m.extensionId !== entry.info.id),
    settingsTabs: spindleUi.get().settingsTabs.filter((t) => t.extensionId !== entry.info.id),
  })
  loaded.delete(entry.info.id)
}

// Canvas re-organises the host drawer by walking the original React tree and
// Zustand store. This frontend owns its own rail, so Canvas is excluded and
// the useful parts (persisted tab order/visibility, resizable panel, reflow)
// live in the host instead.
const EXCLUDED_IDENTIFIERS = new Set(['canvas'])

/**
 * Identifiers suppressed by an active host feature rather than by the host's
 * own exclusion list.
 *
 * Native Prism rendering owns the message body while it is enabled, so the
 * Prism extension frontend must not mount: two painters on one bubble would
 * each undo the other's work. The decision lives in the Prism store so there is
 * exactly one source of truth for the flag.
 */
function suppressedIdentifiers(): string[] {
  return prismNativeStore.get().enabled ? ['prism'] : []
}

let reconcileInFlight: Promise<void> | null = null
let reconcileQueued = false

async function reconcileSpindleHostOnce() {
  try {
    const res = await apiGet<{ extensions: ExtensionInfo[]; isPrivileged: boolean }>(SPINDLE)
    const list = res.extensions ?? []
    appStore.set({ extensions: list })
    const suppressed = new Set(suppressedIdentifiers())
    const targets = list.filter(
      (info) =>
        info.enabled &&
        info.has_frontend &&
        !EXCLUDED_IDENTIFIERS.has(info.identifier) &&
        !suppressed.has(info.identifier),
    )
    const targetIds = new Set(targets.map((info) => info.id))
    for (const [id, entry] of [...loaded]) {
      if (!targetIds.has(id)) {
        teardownExtension(entry)
        continue
      }
      const fresh = targets.find((info) => info.id === id)
      if (fresh && fresh.version !== entry.info.version) teardownExtension(entry)
    }
    // Load sequentially so one heavy bundle does not evaluate concurrently with another.
    for (const info of targets) {
      if (loaded.has(info.id)) continue
      await loadExtension(info)
    }
    for (const info of list) {
      if (!info.enabled) setRuntimeStatus(info.identifier, info.name, 'disabled')
      else if (suppressed.has(info.identifier)) {
        setRuntimeStatus(info.identifier, info.name, 'suppressed')
      }
      else if (EXCLUDED_IDENTIFIERS.has(info.identifier)) setRuntimeStatus(info.identifier, info.name, 'excluded')
    }
  } catch (err) {
    console.error('[spindle] failed to list extensions', err)
    toast('error', `Extensions could not be listed: ${errorMessage(err)}`)
  }
}

/**
 * Reconcile the running frontend extensions with the server's current
 * enabled/installed list. Called at boot and whenever the extension lifecycle
 * changes, so enabling, disabling or removing an extension no longer requires
 * a full page reload.
 */
export async function reconcileSpindleHost() {
  if (reconcileInFlight) {
    reconcileQueued = true
    return reconcileInFlight
  }
  reconcileInFlight = (async () => {
    try {
      do {
        reconcileQueued = false
        await reconcileSpindleHostOnce()
      } while (reconcileQueued)
    } finally {
      reconcileInFlight = null
    }
  })()
  return reconcileInFlight
}

export async function initSpindleHost() {
  ensureReducedMotionEmulation()
  wireHostWs()
  await reconcileSpindleHost()
}

export function getExtensionRuntimeInfo() {
  return {
    loaded: loaded.size,
    ready: [...loaded.values()].filter((e) => e.ready).length,
  }
}
