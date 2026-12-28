import { createStore } from '../lib/store'
import { appStore } from '../state/app'

export interface ExtensionRuntimeStatus {
  identifier: string
  name: string
  state: 'loading' | 'ready' | 'error' | 'disabled' | 'excluded' | 'suppressed'
  error?: string
}

export interface RailPrefs {
  order: string[]
  hidden: string[]
}

const RAIL_PREFS_KEY = 'lv.railPrefs'

function readRailPrefs(): RailPrefs {
  try {
    const raw = localStorage.getItem(RAIL_PREFS_KEY)
    if (!raw) return { order: [], hidden: [] }
    const parsed = JSON.parse(raw)
    return {
      order: Array.isArray(parsed?.order) ? parsed.order.filter((key: unknown): key is string => typeof key === 'string') : [],
      hidden: Array.isArray(parsed?.hidden) ? parsed.hidden.filter((key: unknown): key is string => typeof key === 'string') : [],
    }
  } catch {
    return { order: [], hidden: [] }
  }
}

function writeRailPrefs(prefs: RailPrefs) {
  try {
    localStorage.setItem(RAIL_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    /* ignore */
  }
}

export const railPrefsStore = createStore<RailPrefs>(readRailPrefs())

/** Order registered drawer tabs by user order, then by their registration order. */
export function orderedDrawerTabs(
  tabs: DrawerTabEntry[],
  prefs: RailPrefs = railPrefsStore.get(),
): DrawerTabEntry[] {
  const positions = new Map(prefs.order.map((key, index) => [key, index]))
  return [...tabs].sort((a, b) => {
    const ai = positions.get(a.key)
    const bi = positions.get(b.key)
    if (ai != null && bi != null) return ai - bi
    if (ai != null) return -1
    if (bi != null) return 1
    return a.order - b.order
  })
}

export function visibleDrawerTabs(
  tabs: DrawerTabEntry[],
  prefs: RailPrefs = railPrefsStore.get(),
): DrawerTabEntry[] {
  return orderedDrawerTabs(tabs, prefs).filter((tab) => !prefs.hidden.includes(tab.key))
}

/**
 * Spatial Map is a first-class workspace pane in this frontend rather than an
 * extension drawer. Its tab registration still drives the extension UI root,
 * but it is hidden from the extension rail.
 */
export function isSpatialMapTab(tab: Pick<DrawerTabEntry, 'identifier' | 'tabId'>): boolean {
  return tab.identifier === 'spindle_map' && tab.tabId === 'spatial_map'
}

export function moveRailTab(key: string, direction: -1 | 1) {
  const prefs = railPrefsStore.get()
  const tabs = orderedDrawerTabs(spindleUi.get().drawerTabs, prefs)
  const index = tabs.findIndex((tab) => tab.key === key)
  const swapIndex = index + direction
  if (index < 0 || swapIndex < 0 || swapIndex >= tabs.length) return
  const next = [...tabs]
  ;[next[index], next[swapIndex]] = [next[swapIndex], next[index]]
  const updated = { ...prefs, order: next.map((tab) => tab.key) }
  railPrefsStore.set(updated)
  writeRailPrefs(updated)
}

export function toggleRailTabHidden(key: string) {
  const prefs = railPrefsStore.get()
  const hidden = prefs.hidden.includes(key)
    ? prefs.hidden.filter((item) => item !== key)
    : [...prefs.hidden, key]
  const updated = { ...prefs, hidden }
  railPrefsStore.set(updated)
  writeRailPrefs(updated)
  if (!hidden && appStore.get().drawerOpen && appStore.get().drawerTabId === key) {
    appStore.set({ drawerTabId: null, drawerOpen: false })
  }
}

export interface DrawerTabEntry {
  key: string
  extensionId: string
  identifier: string
  extensionName: string
  tabId: string
  title: string
  shortName?: string
  iconSvg?: string
  iconUrl?: string
  badge: string | null
  root: HTMLElement
  onActivate: Set<() => void>
  order: number
}

export interface InputActionEntry {
  key: string
  extensionId: string
  identifier: string
  actionId: string
  label: string
  subtitle?: string
  iconSvg?: string
  iconUrl?: string
  enabled: boolean
  handler: (() => void) | null
}

export interface FloatWidgetEntry {
  key: string
  extensionId: string
  identifier: string
  widgetId: string
  root: HTMLElement
  chromeless: boolean
  fullscreen: boolean
  visible: boolean
  x: number
  y: number
  w: number
  h: number
  tooltip?: string
  onDragEnd?: (pos: { x: number; y: number }) => void
}

export interface ModalEntry {
  key: string
  extensionId: string
  identifier: string
  extensionName: string
  modalId: string
  title: string
  root: HTMLElement
  width?: number
  maxHeight?: number
  persistent: boolean
  onDismiss: Set<() => void>
}

export interface ConfirmEntry {
  key: string
  extensionId: string
  extensionName: string
  title: string
  message: string
  variant: 'info' | 'warning' | 'danger' | 'success'
  confirmLabel: string
  cancelLabel: string
  resolve: (result: { confirmed: boolean }) => void
  settled: boolean
}

export interface ContextMenuItem {
  key: string
  label?: string
  disabled?: boolean
  danger?: boolean
  active?: boolean
  type?: 'item' | 'divider'
}

export interface ContextMenuEntry {
  key: string
  extensionId: string
  x: number
  y: number
  items: ContextMenuItem[]
  resolve: (result: { selectedKey: string | null }) => void
  settled: boolean
}

export interface SettingsTabEntry {
  key: string
  extensionId: string
  identifier: string
  title: string
  root: HTMLElement
  position?: string
  order?: number
}

export interface CustomSectionEntry {
  id: string
  extensionId: string
  root: HTMLElement
}

export interface SpindleUiState {
  drawerTabs: DrawerTabEntry[]
  inputActions: InputActionEntry[]
  floatWidgets: FloatWidgetEntry[]
  modals: ModalEntry[]
  confirms: ConfirmEntry[]
  contextMenus: ContextMenuEntry[]
  settingsTabs: SettingsTabEntry[]
  statuses: Record<string, ExtensionRuntimeStatus>
}

export const spindleUi = createStore<SpindleUiState>({
  drawerTabs: [],
  inputActions: [],
  floatWidgets: [],
  modals: [],
  confirms: [],
  contextMenus: [],
  settingsTabs: [],
  statuses: {},
})

export function setRuntimeStatus(identifier: string, name: string, state: ExtensionRuntimeStatus['state'], error?: string) {
  spindleUi.set((s) => ({
    statuses: { ...s.statuses, [identifier]: { identifier, name, state, error } },
  }))
  syncExtensionStatusToApp(identifier, state, error)
}

function syncExtensionStatusToApp(identifier: string, state: ExtensionRuntimeStatus['state'], error?: string) {
  const current = appStore.get().extensions
  if (!current.some((e) => e.identifier === identifier)) return
  appStore.set({
    extensions: current.map((e) =>
      e.identifier === identifier ? { ...e, runtime: { state, error } as any } : e,
    ),
  })
}

export function openDrawerTab(key: string) {
  const tab = getDrawerTab(key)
  if (tab && isSpatialMapTab(tab)) {
    appStore.set({ mapOpen: true, drawerTabId: null, drawerOpen: false })
    return
  }
  appStore.set({ drawerTabId: key, drawerOpen: true, mapOpen: false })
}

export function closeDrawerTab() {
  appStore.set({ drawerTabId: null, drawerOpen: false, mapOpen: false })
}

export function getDrawerTab(key: string): DrawerTabEntry | undefined {
  return spindleUi.get().drawerTabs.find((t) => t.key === key)
}

export function notifyDrawerTabActivated(key: string) {
  const entry = getDrawerTab(key)
  if (!entry) return
  for (const listener of entry.onActivate) {
    try {
      listener()
    } catch (err) {
      console.error('[spindle] onActivate handler failed', err)
    }
  }
}

// ─── Effects policy ───────────────────────────────────────────────────────
//
// "lean" (default): extension-injected CSS is stripped of costly properties and
// extensions see prefers-reduced-motion: reduce, so effects they gate on it stay
// off. "full" lets extensions draw everything they want.

export type EffectsMode = 'lean' | 'full'

const EFFECTS_KEY = 'lv.effectsMode'

export const effectsStore = createStore<{ mode: EffectsMode }>({
  mode: (localStorage.getItem(EFFECTS_KEY) as EffectsMode) === 'full' ? 'full' : 'lean',
})

// Lets plain CSS hide extension effect layers that are pure animation cost in
// lean mode (notably Lumi Flair's full-screen canvases).
function syncEffectsAttribute(mode: EffectsMode) {
  if (typeof document !== 'undefined') document.documentElement.dataset.effects = mode
}
syncEffectsAttribute(effectsStore.get().mode)

export function setEffectsMode(mode: EffectsMode) {
  localStorage.setItem(EFFECTS_KEY, mode)
  syncEffectsAttribute(mode)
  effectsStore.set({ mode })
  // Extension code often samples matchMedia once during setup and listens for
  // "change". Emulated reduced-motion never changes on its own, so fire a
  // synthetic change event for every reduced-motion query in use.
  notifyReducedMotionQueries()
}

interface MotionQuery {
  media: string
  real: MediaQueryList
  listeners: Set<(event: MediaQueryListEvent) => void>
  legacy: Array<(event: MediaQueryListEvent) => void>
  proxy?: MediaQueryList
  bridge?: (event: MediaQueryListEvent) => void
}

const REDUCED_MOTION_QUERY = /prefers-reduced-motion:\s*reduce/i
const motionQueries = new Set<MotionQuery>()

function reducedMotionMatches(real: MediaQueryList): boolean {
  return effectsStore.get().mode === 'lean' ? true : real.matches
}

function emitMotionChange(entry: MotionQuery) {
  const target = entry.proxy ?? entry.real
  const event = {
    type: 'change',
    media: entry.media,
    matches: reducedMotionMatches(entry.real),
    target,
    currentTarget: target,
    srcElement: target,
  } as unknown as MediaQueryListEvent
  for (const listener of [...entry.listeners]) {
    try {
      listener(event)
    } catch (err) {
      console.error('[spindle] reduced-motion listener failed', err)
    }
  }
  for (const listener of [...entry.legacy]) {
    try {
      listener(event)
    } catch (err) {
      console.error('[spindle] reduced-motion onchange failed', err)
    }
  }
}

function notifyReducedMotionQueries() {
  for (const entry of motionQueries) {
    if (entry.listeners.size > 0 || entry.legacy.length > 0) emitMotionChange(entry)
  }
}

export function ensureReducedMotionEmulation() {
  if ((window.matchMedia as any).__lvPatched) return
  const original = window.matchMedia.bind(window)
  const patched = ((query: string) => {
    if (!REDUCED_MOTION_QUERY.test(query)) return original(query)
    const real = original(query)
    const entry: MotionQuery = { media: query, real, listeners: new Set(), legacy: [] }
    motionQueries.add(entry)
    // Reflect real OS preference changes through the same emulated boolean.
    entry.bridge = () => emitMotionChange(entry)
    real.addEventListener?.('change', entry.bridge)
    const proxy = new Proxy(real, {
      get(target, prop) {
        if (prop === 'matches') return reducedMotionMatches(real)
        if (prop === 'addEventListener') {
          return (type: string, listener: any, options?: any) => {
            if (type !== 'change' || !listener) return
            const fn = typeof listener === 'function' ? listener : listener.handleEvent?.bind(listener)
            if (fn) entry.listeners.add(fn)
          }
        }
        if (prop === 'removeEventListener') {
          return (type: string, listener: any) => {
            if (type !== 'change' || !listener) return
            if (typeof listener === 'function') entry.listeners.delete(listener)
            else if (listener.handleEvent) entry.listeners.delete(listener.handleEvent.bind(listener))
          }
        }
        if (prop === 'onchange') return entry.legacy[0] ?? null
        if (prop === 'addListener') {
          return (listener: (event: MediaQueryListEvent) => void) => {
            if (typeof listener === 'function') entry.legacy.push(listener)
          }
        }
        if (prop === 'removeListener') {
          return (listener: (event: MediaQueryListEvent) => void) => {
            const idx = entry.legacy.indexOf(listener)
            if (idx >= 0) entry.legacy.splice(idx, 1)
          }
        }
        const value = (target as any)[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
      set(target, prop, value) {
        if (prop === 'onchange') {
          entry.legacy = typeof value === 'function' ? [value] : []
          return true
        }
        ;(target as any)[prop] = value
        return true
      },
    })
    entry.proxy = proxy
    return proxy
  }) as typeof window.matchMedia
  ;(patched as any).__lvPatched = true
  window.matchMedia = patched
}
