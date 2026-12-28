import { useEffect, useRef, useState } from 'preact/hooks'
import { useStore } from '../lib/store'
import { appStore, setSpatialMapOpen, toast } from '../state/app'
import { getComposerBridge } from '../spindle/composer'
import {
  isSpatialMapTab,
  notifyDrawerTabActivated,
  spindleUi,
} from '../spindle/state'
import {
  getSpatialMapApi,
  type SpindleMapFollowMode,
  type SpindleMapHostApi,
  type SpindleMapHostCommand,
  type SpindleMapHostResult,
  type SpindleMapHostStatus,
} from '../spindle/spatialMapApi'
import { IconMap, IconMore, IconX } from './Icons'
import { StoryAgendaView } from './StoryAgendaView'
import { agendaBadgeCount } from '../lib/storyAgenda'

const WIDTH_KEY = 'lv.spatialMapWidth'
const MIN_WIDTH = 400
const MAX_WIDTH = 760
const DEFAULT_WIDTH = 560
const OVERLAY_QUERY = '(max-width: 1279px)'
const MAP_GENERATION_TIMEOUT_MS = 180_000
const MAP_BRIDGE_RETRY_MS = 250
const MAP_TIMEOUT_COPY =
  'The world is taking longer than expected. Try again, or use another way to start.'
const FOLLOW_MODE_LABELS: Record<SpindleMapFollowMode, string> = {
  featured_npc: 'Featured NPC',
  pov: 'POV',
  free: 'Free',
}
const FOLLOW_MODES: SpindleMapFollowMode[] = ['featured_npc', 'pov', 'free']

function clampWidth(value: number): number {
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(value)))
}

function storedWidth(): number {
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY))
    return Number.isFinite(saved) && saved >= MIN_WIDTH ? clampWidth(saved) : DEFAULT_WIDTH
  } catch {
    return DEFAULT_WIDTH
  }
}

function errorCopy(text: string, fallback = 'The world could not be generated.'): string {
  const cleaned = text.replace(/^[A-Z][A-Z0-9_]*:\s*/, '').trim()
  return cleaned || fallback
}

function currentChatTitle(state: ReturnType<typeof appStore.get>): string {
  const chat = state.activeChat
  if (!chat) return ''
  if (chat.metadata?.group === true) return chat.name || 'Group chat'
  return state.activeCharacters[0]?.name || chat.name || 'Chat'
}

function queueSummary(status: SpindleMapHostStatus): string | null {
  if (status.backfill?.status === 'running') {
    const { completed, total } = status.backfill
    return total > 0
      ? `Filling in missing interiors: ${completed} of ${total} done.`
      : 'Filling in missing interiors…'
  }
  if (status.work.length > 1) return `${status.work.length} map jobs are queued.`
  return null
}

export function SpatialMapPane() {
  const open = useStore(appStore, (s) => s.mapOpen)
  const activeChatId = useStore(appStore, (s) => s.activeChatId)
  const title = useStore(appStore, (s) => currentChatTitle(s))
  const mapTab = useStore(spindleUi, (s) => s.drawerTabs.find(isSpatialMapTab) ?? null)

  const [width, setWidth] = useState(storedWidth)
  const [attachMode, setAttachMode] = useState(false)
  const [unbound, setUnbound] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [demoLabel, setDemoLabel] = useState('Demo scene')
  const [sheetOpen, setSheetOpen] = useState(false)
  const [api, setApi] = useState<SpindleMapHostApi | null>(null)
  const [apiStatus, setApiStatus] = useState<SpindleMapHostStatus | null>(null)
  const [pendingGenerations, setPendingGenerations] = useState(0)
  const [timedOut, setTimedOut] = useState(false)
  const [statusTick, setStatusTick] = useState(0)
  const [startError, setStartError] = useState<string | null>(null)
  const [view, setView] = useState<'map' | 'agenda'>('map')

  const asideRef = useRef<HTMLElement>(null)
  const extensionRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const onboardingHeadingRef = useRef<HTMLHeadingElement>(null)
  const mapTitleRef = useRef<HTMLHeadingElement>(null)
  const demoIntentRef = useRef(false)
  const wasStartingRef = useRef(false)
  const settingsWasOpenRef = useRef(false)
  const sheetWasOpenRef = useRef(false)
  const lastGeneratePresetRef = useRef<'rich' | 'starter'>('rich')
  const timeoutErrorActiveRef = useRef(false)

  const mapRoot = mapTab?.root ?? null
  const mapVisible = open && !!activeChatId && !!mapTab
  // Play/Build is owned by the extension's floating pill; the host mirrors it
  // only so its own footer-visibility styling stays in step.
  const editing = (apiStatus?.mode ?? 'play') === 'build' && !unbound
  const follow = apiStatus?.follow ?? null
  const generateWork = (apiStatus?.work ?? []).filter((item) =>
    item.action.startsWith('generate_'),
  )
  // Work comes from the extension that is bound to the pane's active chat.
  // A command we sent also counts while its promise is still in flight.
  const starting = !timedOut && (pendingGenerations > 0 || generateWork.length > 0)
  const queueHint = apiStatus ? queueSummary(apiStatus) : null
  // The extension's sheets live above its canvas; yield the host onboarding
  // overlay while one is open so the user can edit the brief it synthesized.
  const hideUnderlay = unbound && !attachMode && !settingsOpen && !sheetOpen
  const showOnboarding = hideUnderlay
  const agenda = apiStatus?.agenda ?? {
    storyClock: null,
    storyDataClock: null,
    items: [],
    locations: [],
    pullDiagnostics: null,
    scheduleAuto: null,
  }
  const agendaBadge = agendaBadgeCount(agenda.items, agenda.storyClock)
  const pendingAutoCount = agenda.scheduleAuto?.pending.length ?? 0
  const agendaTabLabel =
    [
      agendaBadge > 0
        ? `${agendaBadge} item${agendaBadge === 1 ? '' : 's'} need attention`
        : null,
      pendingAutoCount > 0
        ? `${pendingAutoCount} suggested from chat`
        : null,
    ]
      .filter(Boolean)
      .join(', ') || ''
  const agendaReady = Boolean(api && apiStatus?.ready)
  const canInvent = Boolean(apiStatus?.bound)

  function clickMapAction(action: string): HTMLButtonElement | null {
    const button =
      mapRoot?.querySelector<HTMLButtonElement>(`[data-action="${action}"]`) ?? null
    button?.click()
    return button
  }

  function toggleMapSettings() {
    clickMapAction('settings')
  }

  async function runMapCommand(
    command: SpindleMapHostCommand,
    options: {
      generation?: boolean
      clearError?: boolean
      fallback?: string
      /** Agenda-local failures stay inside the panel, never global onboarding UI. */
      silent?: boolean
    } = {},
  ): Promise<SpindleMapHostResult | null> {
    const host = api
    const fallback = options.fallback ?? 'The world could not be generated.'
    if (!host) {
      setStartError('The map is still loading. Try again in a moment.')
      return null
    }
    if (options.clearError) {
      timeoutErrorActiveRef.current = false
      setStartError(null)
    }
    if (options.generation) {
      setAttachMode(false)
      setTimedOut(false)
      setPendingGenerations((count) => count + 1)
    }
    try {
      const result = await host.command(command)
      if (!result?.ok) {
        if (!options.silent) {
          timeoutErrorActiveRef.current = false
          setStartError(errorCopy(result?.message ?? '', fallback))
        }
      } else if (!options.silent && timeoutErrorActiveRef.current) {
        timeoutErrorActiveRef.current = false
        setStartError(null)
      }
      return result ?? null
    } catch (error) {
      if (options.silent) {
        return {
          ok: false,
          message:
            error instanceof Error && error.message.trim()
              ? error.message.trim()
              : fallback,
        }
      }
      timeoutErrorActiveRef.current = false
      setStartError(
        error instanceof Error && error.message.trim() ? error.message.trim() : fallback,
      )
      return null
    } finally {
      if (options.generation) {
        setPendingGenerations((count) => Math.max(0, count - 1))
      }
    }
  }

  function generateWorld(preset: 'rich' | 'starter') {
    lastGeneratePresetRef.current = preset
    void runMapCommand(
      { type: 'generate_world', preset },
      {
        generation: true,
        clearError: true,
        fallback: 'The world could not be generated.',
      },
    )
  }

  function retryGeneration() {
    generateWorld(lastGeneratePresetRef.current)
  }

  function customizeBrief() {
    void runMapCommand(
      { type: 'open_brief', kind: 'world', preset: 'rich' },
      { clearError: true, fallback: 'The brief could not be opened.' },
    )
  }

  function cancelGeneration() {
    void runMapCommand(
      { type: 'cancel_generation' },
      { fallback: 'The generation could not be cancelled.' },
    )
  }

  function useStarterWorld() {
    if (!mapRoot) return
    setStartError(null)
    timeoutErrorActiveRef.current = false
    clickMapAction('attachStarter')
  }

  function closeMap() {
    setView('map')
    setMoreOpen(false)
    setSpatialMapOpen(false)
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>('.map-toggle-btn')?.focus()
    })
  }

  function openMore() {
    if (!mapRoot) return
    const demoButton = mapRoot.querySelector<HTMLButtonElement>('[data-action="demo"]')
    setDemoLabel(demoButton?.textContent?.trim() === 'Back to chat' ? 'Back to chat' : 'Demo scene')
    setMoreOpen(true)
  }

  function runMoreAction(action: 'sync' | 'settings' | 'demo' | 'status') {
    setMoreOpen(false)
    if (action === 'sync') {
      clickMapAction('syncNow')
      requestAnimationFrame(() => moreButtonRef.current?.focus())
    }
    else if (action === 'demo') {
      demoIntentRef.current = true
      clickMapAction('demo')
      requestAnimationFrame(() => moreButtonRef.current?.focus())
    }
    else if (action === 'status') {
      void api?.command({ type: 'open_sync_status' }).finally(() => {
        requestAnimationFrame(() => moreButtonRef.current?.focus())
      })
    }
    else {
      const wasOpen = settingsOpen
      toggleMapSettings()
      if (wasOpen) requestAnimationFrame(() => moreButtonRef.current?.focus())
    }
  }

  function runFollowAction(mode: SpindleMapFollowMode) {
    setMoreOpen(false)
    void api?.command({ type: 'set_follow_mode', mode }).finally(() => {
      requestAnimationFrame(() => moreButtonRef.current?.focus())
    })
  }

  function openQuickJump() {
    setMoreOpen(false)
    // The extension opens the palette and moves focus into its search field;
    // do not pull focus back to this menu button here.
    void api?.command({ type: 'open_quick_jump' })
  }

  function switchPaneView(next: 'map' | 'agenda') {
    setMoreOpen(false)
    setView(next)
  }

  function onTabKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') {
      return
    }
    event.preventDefault()
    let next: 'map' | 'agenda'
    if (event.key === 'Home') next = 'map'
    else if (event.key === 'End') next = 'agenda'
    else next = view === 'map' ? 'agenda' : 'map'
    switchPaneView(next)
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLButtonElement>(
          `#spatial-map-tab-${next === 'map' ? 'map' : 'agenda'}`,
        )
        ?.focus()
    })
  }

  function focusAgendaLocation(locationId: string, label?: string) {
    switchPaneView('map')
    const host = api
    if (!host) return
    void host
      .command({ type: 'focus_location', locationId })
      .then((result) => {
        if (!result?.ok) {
          toast('error', result?.message ?? 'That place could not be focused on the map.')
        } else if (label) {
          toast('info', `Focused ${label} on the map.`)
        }
      })
      .catch(() => {
        toast('error', 'That place could not be focused on the map.')
      })
    requestAnimationFrame(() => mapTitleRef.current?.focus({ preventScroll: true }))
  }

  // The extension starts before a chat is open on the landing page and may
  // fetch its no-chat fallback (the offline demo) before this pane exists.
  // Opening the map must always land on the active chat; only our own Demo
  // menu action may opt into the offline scene.
  useEffect(() => {
    if (!mapVisible) return
    window.dispatchEvent(
      new CustomEvent('spindle:CHAT_SWITCHED', {
        detail: { chatId: activeChatId },
      }),
    )
  }, [mapVisible, activeChatId])

  // Resolve the extension's typed bridge on the drawer tab root. The extension
  // installs it as its frontend boots, which can be after the tab registers,
  // so retry briefly instead of reading the extension's DOM.
  useEffect(() => {
    if (!mapVisible || !mapRoot) {
      setApi(null)
      return
    }
    const existing = getSpatialMapApi(mapRoot)
    if (existing) {
      setApi(existing)
      return
    }
    setApi(null)
    const timer = window.setInterval(() => {
      const next = getSpatialMapApi(mapRoot)
      if (next) {
        window.clearInterval(timer)
        setApi(next)
      }
    }, MAP_BRIDGE_RETRY_MS)
    return () => window.clearInterval(timer)
  }, [mapVisible, mapRoot])

  // Progress and failures come from the bridge, never from status text the
  // extension happens to render in its own DOM.
  useEffect(() => {
    if (!api) {
      setApiStatus(null)
      return
    }
    let active = true
    const applyStatus = (status: SpindleMapHostStatus) => {
      if (!active) return
      setApiStatus(status)
      setStatusTick((tick) => tick + 1)
      setTimedOut(false)
      if (timeoutErrorActiveRef.current) {
        timeoutErrorActiveRef.current = false
        setStartError(null)
      }
    }
    applyStatus(api.getStatus())
    const unsubscribe = api.subscribe(applyStatus)
    return () => {
      active = false
      unsubscribe()
    }
  }, [api])

  // Bridge-driven "go here": pre-fill the composer with the extension's
  // physical transition line, then focus it without sending anything. Only
  // the chat that was active when we subscribed may be pre-filled.
  useEffect(() => {
    if (!api || !activeChatId) return
    const subscribedChatId = activeChatId
    let active = true
    const unsubscribe = api.onGoHere((request) => {
      if (!active || appStore.get().activeChatId !== subscribedChatId) return
      const isAction = request.action === 'interact'
      const name = request.targetLabel || request.name || 'the next place'
      const fallbackLine = isAction
        ? `*I move over to ${name} and take a closer look.*`
        : `*We make our way to ${name}.*`
      const line = (request.line ?? '').trim() || fallbackLine
      const bridge = getComposerBridge()
      if (!bridge) {
        toast('info', 'The composer is not ready yet. Try again in a moment.')
        return
      }
      // Draft only: the user presses Send. Never auto-send an anchor action.
      bridge.setText(line)
      bridge.focus()
      toast(
        'info',
        isAction
          ? `"${name}" drafted in the composer. Nothing was sent.`
          : request.interiorQueued
            ? `Move to ${name} drafted in the composer. Its interior is being prepared.`
            : `Move to ${name} drafted in the composer.`,
      )
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [api, activeChatId])

  useEffect(() => {
    if (attachMode) {
      requestAnimationFrame(() => {
        mapRoot?.querySelector<HTMLButtonElement>('.sm-attach-actions .sm-button')?.focus()
      })
    }
  }, [attachMode])

  useEffect(() => {
    if (!settingsOpen) return
    const panel = mapRoot?.querySelector<HTMLElement>('.sm-settings-panel')
    const covered = mapRoot
      ? ['.sm-topbar', '.sm-stage', '.sm-footer']
          .map((selector) => mapRoot.querySelector<HTMLElement>(selector))
          .filter((element): element is HTMLElement => !!element)
      : []
    // The settings screen covers the map itself; keep its buttons and canvas
    // out of the tab order until the screen closes.
    for (const element of covered) element.setAttribute('inert', '')
    if (panel) {
      panel.tabIndex = -1
      requestAnimationFrame(() => panel.focus({ preventScroll: true }))
    }
    return () => {
      for (const element of covered) element.removeAttribute('inert')
    }
  }, [settingsOpen])

  useEffect(() => {
    if (settingsOpen) {
      settingsWasOpenRef.current = true
      return
    }
    if (!settingsWasOpenRef.current) return
    settingsWasOpenRef.current = false
    requestAnimationFrame(() => moreButtonRef.current?.focus())
  }, [settingsOpen])

  // The host onboarding unmounts while an extension sheet is open. Returning
  // from a sheet should land focus back on the card rather than on <body>.
  useEffect(() => {
    if (sheetOpen) {
      sheetWasOpenRef.current = true
      return
    }
    if (!sheetWasOpenRef.current) return
    sheetWasOpenRef.current = false
    if (!showOnboarding) return
    requestAnimationFrame(() => onboardingHeadingRef.current?.focus({ preventScroll: true }))
  }, [sheetOpen, showOnboarding])

  useEffect(() => {
    if (!settingsOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // The options menu above the settings screen gets Escape first.
      if (document.querySelector('.map-menu')) return
      event.preventDefault()
      event.stopPropagation()
      toggleMapSettings()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [settingsOpen])

  useEffect(() => {
    if (!starting && !startError) return
    requestAnimationFrame(() => onboardingHeadingRef.current?.focus({ preventScroll: true }))
  }, [starting, startError])

  // Keep the pane's width in a root variable so the docked chat column can
  // reclaim the exact amount of space without duplicating the value.
  useEffect(() => {
    if (!mapVisible) return
    document.documentElement.style.setProperty('--spatial-map-width', `${width}px`)
    try {
      localStorage.setItem(WIDTH_KEY, String(width))
    } catch {
      /* storage can be unavailable in restricted browser contexts */
    }
  }, [width, mapVisible])

  // Mount the extension root in the native pane and mirror the bits of its
  // state that control our shell. The extension keeps owning its canvas and
  // actions; the host owns navigation, sizing and the empty state.
  useEffect(() => {
    if (!mapVisible || !mapTab) return
    const mount = extensionRef.current
    if (!mount) return
    if (mapTab.root.parentElement !== mount) mount.replaceChildren(mapTab.root)
    notifyDrawerTabActivated(mapTab.key)

    const root = mapTab.root
    const attachBar = root.querySelector<HTMLElement>('.sm-attach-bar')
    const settingsPanel = root.querySelector<HTMLElement>('.sm-settings-panel')
    const demoButton = root.querySelector<HTMLButtonElement>('[data-action="demo"]')
    const sheetLayer = root.querySelector<HTMLElement>('.sm-sheet-layer')
    if (settingsPanel) settingsPanel.tabIndex = -1

    const readAttach = () => setUnbound(attachBar ? !attachBar.hidden : false)
    const readSettings = () => setSettingsOpen(settingsPanel ? !settingsPanel.hidden : false)
    // Presence only: the host never reads or fills the sheet's fields.
    const readSheet = () => setSheetOpen(!!sheetLayer?.querySelector('.sm-sheet'))
    const leaveStaleDemo = () => {
      if (!demoIntentRef.current && demoButton?.textContent?.trim() === 'Back to chat') {
        demoButton.click()
      }
    }

    readAttach()
    readSettings()
    readSheet()
    leaveStaleDemo()

    const attachObserver = attachBar
      ? new MutationObserver(readAttach)
      : null
    const settingsObserver = settingsPanel
      ? new MutationObserver(readSettings)
      : null
    const sheetObserver = sheetLayer ? new MutationObserver(readSheet) : null
    const demoObserver = demoButton
      ? new MutationObserver(leaveStaleDemo)
      : null
    attachObserver?.observe(attachBar!, { attributes: true, attributeFilter: ['hidden'] })
    settingsObserver?.observe(settingsPanel!, { attributes: true, attributeFilter: ['hidden'] })
    sheetObserver?.observe(sheetLayer!, { childList: true, subtree: true })
    demoObserver?.observe(demoButton!, {
      childList: true,
      characterData: true,
      subtree: true,
    })

    return () => {
      attachObserver?.disconnect()
      settingsObserver?.disconnect()
      sheetObserver?.disconnect()
      demoObserver?.disconnect()
      // Do not leave the map in its map-settings mode for the next open.
      const panel = mapTab.root.querySelector<HTMLElement>('.sm-settings-panel')
      if (panel && !panel.hidden) {
        mapTab.root.querySelector<HTMLButtonElement>('[data-action="settings"]')?.click()
      }
    }
  }, [mapVisible, mapTab?.key])

  // Timeout is only a fallback: every bridge status restarts the timer, so an
  // extension that is still reporting work is never cut off. A timeout clears
  // the stale work reading so the error card can appear.
  useEffect(() => {
    if (!starting) return
    const timer = window.setTimeout(() => {
      timeoutErrorActiveRef.current = true
      setTimedOut(true)
      setStartError(MAP_TIMEOUT_COPY)
    }, MAP_GENERATION_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [starting, statusTick])

  useEffect(() => {
    if (!starting) return
    wasStartingRef.current = true
  }, [starting])

  useEffect(() => {
    if (unbound || !wasStartingRef.current) return
    wasStartingRef.current = false
    requestAnimationFrame(() => mapTitleRef.current?.focus({ preventScroll: true }))
  }, [unbound])

  useEffect(() => {
    if (!unbound) {
      setStartError(null)
      setAttachMode(false)
      setTimedOut(false)
      timeoutErrorActiveRef.current = false
    }
  }, [unbound])

  // Ctrl/Cmd+K is owned by the map's quick-jump palette. When focus is inside
  // the extension it handles the key itself; anywhere else in the host pane we
  // forward it through the typed bridge, so no DOM scraping is needed.
  useEffect(() => {
    if (!mapVisible || !api || !mapRoot || view !== 'map') return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return
      const target = event.target instanceof Node ? event.target : null
      if (target && mapRoot.contains(target)) return
      const modal = document.querySelector('[aria-modal="true"]')
      if (modal && !mapRoot.contains(modal)) return
      event.preventDefault()
      void api.command({ type: 'open_quick_jump' })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [mapVisible, api, mapRoot, view])

  // On overlay widths the map replaces the chat view entirely, so the chat and
  // library must not remain keyboard- or screen-reader-reachable behind it.
  useEffect(() => {
    if (!mapVisible) return
    const query = window.matchMedia(OVERLAY_QUERY)
    const targets = ['.main', '.sidebar']
      .map((selector) => document.querySelector<HTMLElement>(selector))
      .filter((element): element is HTMLElement => !!element)
    const syncInert = () => {
      for (const element of targets) {
        if (query.matches) element.setAttribute('inert', '')
        else element.removeAttribute('inert')
      }
      if (query.matches) requestAnimationFrame(() => closeButtonRef.current?.focus())
    }
    syncInert()
    query.addEventListener('change', syncInert)
    return () => {
      query.removeEventListener('change', syncInert)
      for (const element of targets) element.removeAttribute('inert')
    }
  }, [mapVisible])

  useEffect(() => {
    if (!moreOpen) return
    const onDown = (event: MouseEvent) => {
      if (moreRef.current?.contains(event.target as Node)) return
      setMoreOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setMoreOpen(false)
        requestAnimationFrame(() => moreButtonRef.current?.focus())
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus()
    })
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [moreOpen])

  if (!mapVisible || !mapTab) return null

  const root = mapRoot!
  const syncButton = root.querySelector<HTMLButtonElement>('[data-action="syncNow"]')
  const demoButton = root.querySelector<HTMLButtonElement>('[data-action="demo"]')
  const mapLabel = title || 'this chat'
  const onboardingVisible = view === 'map' && showOnboarding

  function onMoreKey(event: KeyboardEvent) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
    )
    if (items.length === 0) return
    event.preventDefault()
    const active = document.activeElement
    let index = items.indexOf(active as HTMLButtonElement)
    if (event.key === 'Home') index = 0
    else if (event.key === 'End') index = items.length - 1
    else if (event.key === 'ArrowDown') index = (index + 1 + items.length) % items.length
    else index = (index - 1 + items.length) % items.length
    items[index]?.focus()
  }

  function startResize(event: PointerEvent) {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = width
    const onMove = (moveEvent: PointerEvent) => {
      setWidth(clampWidth(startWidth + (startX - moveEvent.clientX)))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  function resizeByKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const delta = event.key === 'ArrowLeft' ? -24 : 24
    setWidth((current) => clampWidth(current + delta))
  }

  return (
    <aside
      ref={asideRef}
      id="spatial-map-pane"
      class={`spatial-map-pane${editing ? ' is-editing' : ''}${attachMode ? ' attach-options' : ''}${unbound ? ' map-unbound' : ''}`}
      aria-label="Spatial Map"
    >
      <div
        class="spatial-map-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Spatial Map"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        title="Drag to resize. Arrow keys resize when focused."
        onPointerDown={startResize}
        onKeyDown={resizeByKey}
      />
      <header class="spatial-map-head">
        <span class="spatial-map-mark" aria-hidden="true">
          <IconMap size={18} />
        </span>
        <div class="spatial-map-title-wrap">
          <h2 ref={mapTitleRef} class="spatial-map-title" tabIndex={-1} title="Spatial Map">
            Spatial Map
          </h2>
          <span class="spatial-map-sub" title={title}>
            {title || 'Map for this chat'}
          </span>
        </div>
        <div
          class="spatial-map-tabs"
          role="tablist"
          aria-label="Spatial Map view"
          onKeyDown={onTabKey}
        >
          <button
            type="button"
            id="spatial-map-tab-map"
            role="tab"
            aria-selected={view === 'map'}
            aria-controls="spatial-map-panel-map"
            tabIndex={view === 'map' ? 0 : -1}
            class={`spatial-map-tab${view === 'map' ? ' is-active' : ''}`}
            onClick={() => switchPaneView('map')}
          >
            Map
          </button>
          <button
            type="button"
            id="spatial-map-tab-agenda"
            role="tab"
            aria-selected={view === 'agenda'}
            aria-controls="spatial-map-panel-agenda"
            tabIndex={view === 'agenda' ? 0 : -1}
            class={`spatial-map-tab${view === 'agenda' ? ' is-active' : ''}`}
            aria-label={agendaTabLabel ? `Agenda, ${agendaTabLabel}` : 'Agenda'}
            onClick={() => switchPaneView('agenda')}
          >
            Agenda
            {agendaBadge > 0 && (
              <span class="spatial-map-tab-badge" aria-hidden="true">
                {agendaBadge}
              </span>
            )}
            {pendingAutoCount > 0 && (
              <span class="spatial-map-tab-pending" aria-hidden="true">
                {pendingAutoCount}
              </span>
            )}
          </button>
        </div>
        <div class="spatial-map-head-actions">
          <div class="spatial-map-more" ref={moreRef}>
            <button
              ref={moreButtonRef}
              type="button"
              class="icon-btn"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-label="Map options"
              title="Map options"
              onClick={() => (moreOpen ? setMoreOpen(false) : openMore())}
            >
              <IconMore size={18} />
            </button>
            {moreOpen && (
              <div
                ref={menuRef}
                class="map-menu"
                role="menu"
                aria-label="Map options"
                onKeyDown={onMoreKey}
              >
                <button
                  type="button"
                  class="map-menu-item"
                  role="menuitem"
                  disabled={!api || unbound || !apiStatus?.mode}
                  title="Ctrl/⌘ K"
                  onClick={openQuickJump}
                >
                  Quick jump…
                </button>
                {follow && (
                  <>
                    <button
                      type="button"
                      class="map-menu-item"
                      role="menuitem"
                      disabled
                    >
                      {follow.paused
                        ? 'Follow paused'
                        : `Following ${follow.targetName ?? 'camera'}`}
                    </button>
                    {follow.paused && follow.targetName && (
                      <button
                        type="button"
                        class="map-menu-item"
                        role="menuitem"
                        disabled={!api || unbound}
                        onClick={() => runFollowAction(follow.mode)}
                      >
                        Follow {follow.targetName}
                      </button>
                    )}
                    {FOLLOW_MODES.map((mode) => {
                      const active = follow.mode === mode
                      const unavailable = mode === 'pov' && !follow.canPov
                      return (
                        <button
                          key={mode}
                          type="button"
                          class="map-menu-item"
                          role="menuitem"
                          aria-current={active ? 'true' : undefined}
                          disabled={!api || unbound || unavailable}
                          title={
                            unavailable
                              ? 'No persona is tracked for this chat (or persona tracking is off).'
                              : undefined
                          }
                          onClick={() => runFollowAction(mode)}
                        >
                          {active ? '● ' : '○ '}Follow: {FOLLOW_MODE_LABELS[mode]}
                          {unavailable ? ' (no persona)' : ''}
                        </button>
                      )
                    })}
                    <hr class="map-menu-sep" />
                  </>
                )}
                <button
                  type="button"
                  class="map-menu-item"
                  role="menuitem"
                  disabled={!api || unbound}
                  onClick={() => runMoreAction('status')}
                >
                  Sync status
                </button>
                <button
                  type="button"
                  class="map-menu-item"
                  role="menuitem"
                  disabled={!syncButton || syncButton.disabled || unbound}
                  onClick={() => runMoreAction('sync')}
                >
                  Sync now
                </button>
                <button
                  type="button"
                  class="map-menu-item"
                  role="menuitem"
                  onClick={() => runMoreAction('settings')}
                >
                  {settingsOpen ? 'Close map settings' : 'Map settings'}
                </button>
                <hr class="map-menu-sep" />
                <button
                  type="button"
                  class="map-menu-item"
                  role="menuitem"
                  disabled={!demoButton}
                  onClick={() => runMoreAction('demo')}
                >
                  {demoLabel}
                </button>
              </div>
            )}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            class="icon-btn"
            aria-label="Close Spatial Map"
            title="Close Spatial Map"
            onClick={closeMap}
          >
            <IconX size={18} />
          </button>
        </div>
      </header>
      <div class="spatial-map-body">
        <div
          id="spatial-map-panel-map"
          ref={extensionRef}
          role="tabpanel"
          aria-labelledby="spatial-map-tab-map"
          class={`spatial-map-extension${hideUnderlay ? ' is-underlay-hidden' : ''}${view === 'agenda' ? ' is-view-hidden' : ''}`}
        />
        {view === 'agenda' && (
          <div
            id="spatial-map-panel-agenda"
            class="spatial-map-agenda-host"
            role="tabpanel"
            aria-labelledby="spatial-map-tab-agenda"
          >
            <StoryAgendaView
              agenda={agenda}
              ready={agendaReady}
              canInvent={canInvent}
              work={apiStatus?.work ?? []}
              runCommand={runMapCommand}
              onFocusLocation={focusAgendaLocation}
            />
          </div>
        )}
        {onboardingVisible && (
          <section class="spatial-map-onboarding" aria-label="Set up the map" aria-busy={starting || undefined}>
            {starting ? (
              <div class="spatial-map-onboarding-card">
                <span class="spatial-map-spinner" aria-hidden="true" />
                <h3 ref={onboardingHeadingRef} tabIndex={-1}>
                  Building a world from this chat…
                </h3>
                <p role="status" aria-live="polite">
                  A town with its districts and landmarks, shaped from the current scene.
                </p>
                {queueHint && <p>{queueHint}</p>}
                <div class="spatial-map-onboarding-actions">
                  <button type="button" class="btn" onClick={() => cancelGeneration()}>
                    Cancel generation
                  </button>
                </div>
              </div>
            ) : startError ? (
              <div class="spatial-map-onboarding-card">
                <h3 ref={onboardingHeadingRef} tabIndex={-1}>
                  Couldn&apos;t build this world
                </h3>
                <p class="spatial-map-onboarding-error" role="alert">
                  {startError}
                </p>
                <div class="spatial-map-onboarding-actions">
                  <button type="button" class="btn primary" onClick={() => retryGeneration()}>
                    Try again
                  </button>
                  <button type="button" class="btn" onClick={() => generateWorld('starter')}>
                    Quick starter
                  </button>
                  <button
                    type="button"
                    class="link-btn spatial-map-onboarding-more"
                    onClick={() => customizeBrief()}
                  >
                    Customize brief…
                  </button>
                  <button
                    type="button"
                    class="link-btn spatial-map-onboarding-more"
                    onClick={() => useStarterWorld()}
                  >
                    Use starter world
                  </button>
                </div>
              </div>
            ) : (
              <div class="spatial-map-onboarding-card">
                <span class="spatial-map-onboarding-mark" aria-hidden="true">
                  <IconMap size={22} />
                </span>
                <div class="spatial-map-onboarding-copy">
                  <h3 ref={onboardingHeadingRef} tabIndex={-1}>
                    Give this story a place.
                  </h3>
                  <p>
                    A twelve-place world drafted for {mapLabel}, ready to rearrange. Quick starter
                    makes two or three places in a moment.
                  </p>
                </div>
                <div class="spatial-map-onboarding-actions">
                  <button
                    type="button"
                    class="btn primary spatial-map-onboarding-primary"
                    title="Twelve places drafted from this chat."
                    onClick={() => generateWorld('rich')}
                  >
                    Generate world
                  </button>
                  <button
                    type="button"
                    class="btn"
                    title="Two or three places, generated quickly."
                    onClick={() => generateWorld('starter')}
                  >
                    Quick starter
                  </button>
                  <button
                    type="button"
                    class="link-btn spatial-map-onboarding-more"
                    title="Open the brief sheet with a synthesized draft."
                    onClick={() => customizeBrief()}
                  >
                    Customize brief…
                  </button>
                  <button
                    type="button"
                    class="link-btn spatial-map-onboarding-more"
                    onClick={() => {
                      setStartError(null)
                      setAttachMode(true)
                    }}
                  >
                    Other ways to start
                  </button>
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    </aside>
  )
}
