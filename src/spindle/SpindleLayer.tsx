import { useEffect, useRef, useState } from 'preact/hooks'
import { useStore } from '../lib/store'
import { appStore } from '../state/app'
import { bootNativePrism, startNativePrism } from '../prism/bootstrap'
import { bootHarness } from '../harness/bootstrap'
import {
  initSpindleHost,
  resolveConfirm,
  resolveContextMenu,
  dismissModalByKey,
} from './runtime'
import { ws } from '../ws/client'
import {
  closeDrawerTab,
  isSpatialMapTab,
  notifyDrawerTabActivated,
  openDrawerTab,
  railPrefsStore,
  spindleUi,
  visibleDrawerTabs,
  type DrawerTabEntry,
  type FloatWidgetEntry,
} from './state'

function DrawerIcon({ tab }: { tab: DrawerTabEntry }) {
  if (tab.iconSvg) {
    return <span class="rail-icon" dangerouslySetInnerHTML={{ __html: tab.iconSvg }} />
  }
  if (tab.iconUrl) return <img class="rail-icon" src={tab.iconUrl} alt="" />
  return <span class="rail-letter">{(tab.shortName || tab.title || '?').slice(0, 2)}</span>
}

function DrawerRail() {
  const allTabs = useStore(spindleUi, (s) => s.drawerTabs)
  const prefs = useStore(railPrefsStore, (s) => s)
  const activeKey = useStore(appStore, (s) => s.drawerTabId)
  const open = useStore(appStore, (s) => s.drawerOpen)
  const tabs = visibleDrawerTabs(allTabs, prefs).filter((tab) => !isSpatialMapTab(tab))
  if (tabs.length === 0) return null
  return (
    <nav class="spindle-rail" aria-label="Extension panels">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          class={`rail-btn ${open && activeKey === tab.key ? 'active' : ''}`}
          title={`${tab.title}${tab.badge ? ` (${tab.badge})` : ''}`}
          aria-label={tab.title}
          aria-pressed={open && activeKey === tab.key}
          onClick={() => {
            if (open && activeKey === tab.key) closeDrawerTab()
            else openDrawerTab(tab.key)
          }}
        >
          <DrawerIcon tab={tab} />
          <span class="rail-label">{tab.shortName || tab.title}</span>
          {tab.badge && <span class="rail-badge">{tab.badge}</span>}
        </button>
      ))}
    </nav>
  )
}

function DrawerPanel() {
  const open = useStore(appStore, (s) => s.drawerOpen)
  const activeKey = useStore(appStore, (s) => s.drawerTabId)
  const tabs = useStore(spindleUi, (s) => s.drawerTabs)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(() => {
    const stored = Number(localStorage.getItem('lv.drawerWidth'))
    return Number.isFinite(stored) && stored >= 320 ? Math.min(720, stored) : 420
  })
  const tab = tabs.find((t) => t.key === activeKey)

  useEffect(() => {
    document.documentElement.style.setProperty('--drawer-width', `${width}px`)
    try {
      localStorage.setItem('lv.drawerWidth', String(width))
    } catch {
      /* ignore */
    }
  }, [width])

  function startResize(event: PointerEvent) {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = width
    const clamp = (value: number) => Math.max(320, Math.min(720, Math.round(value)))
    const onMove = (moveEvent: PointerEvent) => {
      setWidth(clamp(startWidth + (startX - moveEvent.clientX)))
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
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      setWidth((current) => Math.min(720, current + 24))
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      setWidth((current) => Math.max(320, current - 24))
    }
  }

  useEffect(() => {
    if (!open || !tab) return
    const node = bodyRef.current
    if (node && tab.root.parentElement !== node) {
      node.replaceChildren(tab.root)
    }
    notifyDrawerTabActivated(tab.key)
  }, [open, tab?.key])

  if (!open || !tab) return null
  return (
    <aside class="spindle-drawer" aria-label={tab.title}>
      <div
        class="spindle-drawer-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
        aria-valuemin={320}
        aria-valuemax={720}
        aria-valuenow={width}
        tabIndex={0}
        title="Drag to resize. Arrow keys resize when focused."
        onPointerDown={startResize}
        onKeyDown={resizeByKey}
      />
      <header class="spindle-drawer-head">
        <span class="spindle-drawer-owner">{tab.extensionName}</span>
        <h2 class="spindle-drawer-title">{tab.title}</h2>
        <button class="icon-btn" onClick={closeDrawerTab} aria-label="Close panel" title="Close">
          ×
        </button>
      </header>
      <div class="spindle-drawer-body" ref={bodyRef} />
    </aside>
  )
}

function FloatWidgetBox({ widget }: { widget: FloatWidgetEntry }) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ dx: number; dy: number; x: number; y: number } | null>(null)

  useEffect(() => {
    const node = bodyRef.current
    if (node && widget.root.parentElement !== node) node.replaceChildren(widget.root)
  }, [widget.key])

  if (!widget.visible) return null

  const style: Record<string, string> = widget.fullscreen
    ? { left: '0', top: '0', width: '100vw', height: '100vh', zIndex: '90' }
    : {
        left: `${widget.x}px`,
        top: `${widget.y}px`,
        width: `${widget.w}px`,
        height: `${widget.h}px`,
        zIndex: '80',
      }

  function onDragStart(e: PointerEvent) {
    if (widget.fullscreen) return
    if ((e.target as HTMLElement).closest('button,input,select,textarea,a')) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    dragRef.current = { dx: e.clientX - widget.x, dy: e.clientY - widget.y, x: widget.x, y: widget.y }
  }
  function onDragMove(e: PointerEvent) {
    const drag = dragRef.current
    if (!drag) return
    const entry = spindleUi.get().floatWidgets.find((w) => w.key === widget.key)
    if (!entry) return
    entry.x = Math.max(0, Math.min(window.innerWidth - 80, e.clientX - drag.dx))
    entry.y = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - drag.dy))
    spindleUi.set({ floatWidgets: [...spindleUi.get().floatWidgets] })
  }
  function onDragEnd(e: PointerEvent) {
    if (!dragRef.current) return
    dragRef.current = null
    try {
      ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    const entry = spindleUi.get().floatWidgets.find((w) => w.key === widget.key)
    if (entry) entry.onDragEnd?.({ x: entry.x, y: entry.y })
  }

  return (
    <div
      class={`spindle-float ${widget.chromeless ? 'chromeless' : ''} ${widget.fullscreen ? 'fullscreen' : ''}`}
      style={style}
      data-spindle-widget-id={widget.widgetId}
      title={widget.tooltip}
    >
      {!widget.chromeless && (
        <div
          class="spindle-float-head"
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
        >
          <span class="spindle-float-grip" aria-hidden="true">
            ⋮⋮
          </span>
          <span class="spindle-float-title">{widget.tooltip || widget.identifier}</span>
          <button
            class="icon-btn small"
            aria-label={`Hide ${widget.tooltip || widget.identifier}`}
            onClick={() => {
              widget.visible = false
              spindleUi.set({ floatWidgets: [...spindleUi.get().floatWidgets] })
            }}
          >
            ×
          </button>
        </div>
      )}
      <div class="spindle-float-body" ref={bodyRef} />
    </div>
  )
}

function FloatLayer() {
  const widgets = useStore(spindleUi, (s) => s.floatWidgets)
  return (
    <div class="spindle-float-layer">
      {widgets.map((w) => (
        <FloatWidgetBox key={w.key} widget={w} />
      ))}
    </div>
  )
}

function ModalsLayer() {
  const modals = useStore(spindleUi, (s) => s.modals)
  return (
    <>
      {modals.map((modal) => {
        const bodyRef = (node: HTMLDivElement | null) => {
          if (node && modal.root.parentElement !== node) node.replaceChildren(modal.root)
        }
        return (
          <div
            key={modal.key}
            class="modal-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !modal.persistent) dismissModalByKey(modal.key)
            }}
          >
            <div
              class="modal-card sp-modal-card"
              role="dialog"
              aria-modal="true"
              aria-label={modal.title}
              style={{
                width: modal.width ? `${Math.min(modal.width, window.innerWidth - 32)}px` : undefined,
                maxHeight: modal.maxHeight ? `${Math.min(modal.maxHeight, window.innerHeight - 48)}px` : undefined,
              }}
            >
              <header class="modal-head">
                <h2>{modal.title}</h2>
                <button class="icon-btn" onClick={() => dismissModalByKey(modal.key)} aria-label="Close">
                  ×
                </button>
              </header>
              <div class="modal-body sp-modal-body-outer">
                <div class="sp-modal-root-host" ref={bodyRef} />
              </div>
            </div>
          </div>
        )
      })}
    </>
  )
}

function ConfirmsLayer() {
  const confirms = useStore(spindleUi, (s) => s.confirms)
  if (confirms.length === 0) return null
  const c = confirms[confirms.length - 1]
  return (
    <div class="modal-backdrop">
      <div class="modal-card confirm-card" role="alertdialog" aria-modal="true" aria-label={c.title}>
        <header class="modal-head">
          <h2>{c.title}</h2>
        </header>
        <div class="modal-body">
          <p class="confirm-message">{c.message}</p>
          <div class="modal-actions">
            <button class="btn" onClick={() => resolveConfirm(c.key, false)}>
              {c.cancelLabel}
            </button>
            <button class={`btn ${c.variant === 'danger' ? 'danger' : 'primary'}`} onClick={() => resolveConfirm(c.key, true)}>
              {c.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function ContextMenuLayer() {
  const menus = useStore(spindleUi, (s) => s.contextMenus)
  if (menus.length === 0) return null
  const menu = menus[menus.length - 1]
  return (
    <div
      class="context-menu-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) resolveContextMenu(menu.key, null)
      }}
    >
      <div
        class="context-menu"
        role="menu"
        style={{ left: `${Math.min(menu.x, window.innerWidth - 220)}px`, top: `${Math.min(menu.y, window.innerHeight - 260)}px` }}
      >
        {menu.items.map((item, index) =>
          item.type === 'divider' ? (
            <hr key={`${item.key}-${index}`} class="context-menu-divider" />
          ) : (
            <button
              key={`${item.key}-${index}`}
              class={`context-menu-item ${item.disabled ? 'disabled' : ''} ${item.danger ? 'danger' : ''} ${item.active ? 'active' : ''}`}
              role="menuitem"
              disabled={item.disabled}
              onClick={() => resolveContextMenu(menu.key, item.key)}
            >
              {item.label}
            </button>
          ),
        )}
      </div>
    </div>
  )
}

export function SpindleLayer() {
  useEffect(() => {
    ;(window as any).__lvSpindle = {
      statuses: () => spindleUi.get().statuses,
      tabs: () => spindleUi.get().drawerTabs.map((t) => ({ key: t.key, title: t.title })),
      inputs: () => spindleUi.get().inputActions.map((a) => ({ key: a.key, label: a.label })),
      modals: () => spindleUi.get().modals.map((m) => m.key),
    }
    ;(window as any).__lvApp = appStore
    // Read the native-Prism flag *before* the extension host reconciles, so an
    // enabled flag suppresses the Prism frontend from the first reconcile
    // instead of after it has already mounted and painted. The harness client
    // resolves the extension from the list the host just reconciled, so it
    // starts after the first reconcile.
    void (async () => {
      await bootNativePrism()
      startNativePrism()
      await initSpindleHost()
      await bootHarness()
    })()
  }, [])
  // Expose the live drawer-tab registry to extension backends and honour
  // backend-initiated navigation (LumiAgent's navigate_ui / Spindle UI API).
  useEffect(() => {
    let timer = 0
    const sendSnapshot = () => {
      const drawerTabs = spindleUi.get().drawerTabs
      ws.send({
        type: 'SPINDLE_UI_REGISTRY_SYNC',
        drawerTabs: drawerTabs.map((tab) => ({
          id: tab.key,
          extensionId: tab.extensionId,
          tabName: tab.title,
          shortName: tab.shortName,
        })),
      })
    }
    const schedule = () => {
      clearTimeout(timer)
      timer = window.setTimeout(sendSnapshot, 120)
    }
    const unsubscribeTabs = spindleUi.subscribe(schedule)
    const unsubscribeStatus = ws.onStatus((status) => {
      if (status === 'open') schedule()
    })
    const unsubscribeNavigate = ws.on('SPINDLE_UI_NAVIGATE', (payload: any) => {
      const action = payload?.action
      if (action === 'open_drawer_tab') {
        const requested = String(payload?.tabId ?? '')
        const tab = spindleUi
          .get()
          .drawerTabs.find((item) => item.key === requested || item.tabId === requested)
        if (tab) openDrawerTab(tab.key)
      } else if (action === 'close_drawer') {
        closeDrawerTab()
      } else if (action === 'open_settings') {
        appStore.set({ settingsOpen: true })
      } else if (action === 'close_settings') {
        appStore.set({ settingsOpen: false })
      }
    })
    schedule()
    return () => {
      clearTimeout(timer)
      unsubscribeTabs()
      unsubscribeStatus()
      unsubscribeNavigate()
    }
  }, [])
  return (
    <>
      <DrawerRail />
      <DrawerPanel />
      <FloatLayer />
      <ModalsLayer />
      <ConfirmsLayer />
      <ContextMenuLayer />
    </>
  )
}
