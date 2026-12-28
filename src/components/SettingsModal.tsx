import { useEffect, useRef, useState } from 'preact/hooks'
import { useStore } from '../lib/store'
import { appStore, isExtensionThemeEnabled, setExtensionThemeEnabled, setThemeMode } from '../state/app'
import {
  effectsStore,
  isSpatialMapTab,
  moveRailTab,
  orderedDrawerTabs,
  railPrefsStore,
  setEffectsMode,
  spindleUi,
  toggleRailTabHidden,
  type SettingsTabEntry,
} from '../spindle/state'
import { toggleNativePrism } from '../prism/bootstrap'
import { prismNativeStore } from '../prism/native'
import { IconX } from './Icons'
import { setHarnessWorkflowPersisted, toggleHarnessEnabled } from '../harness/bootstrap'
import { harnessStore } from '../harness/store'
import { HARNESS_WORKFLOWS, HARNESS_WORKFLOW_IDS, harnessWorkflowLabel } from '../harness/protocol'

function SettingsTabHost({ tab }: { tab: SettingsTabEntry }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = ref.current
    if (node && tab.root.parentElement !== node) node.replaceChildren(tab.root)
  }, [tab.key])
  return (
    <section class="settings-block">
      <h3 class="settings-block-title">{tab.title}</h3>
      <div ref={ref} />
    </section>
  )
}

export function SettingsModal() {
  const themeMode = useStore(appStore, (s) => {
    const local = localStorage.getItem('lv.themeMode')
    return local === 'light' || local === 'dark' ? local : s.startup.theme?.mode ?? 'dark'
  })
  const extensions = useStore(appStore, (s) => s.extensions)
  const nativePrism = useStore(prismNativeStore, (s) => s.enabled)
  const nativePrismReady = useStore(prismNativeStore, (s) => s.ready)
  const harnessEnabled = useStore(harnessStore, (s) => s.enabled)
  const harnessAvailable = useStore(harnessStore, (s) => s.extensionAvailable)
  const harnessName = useStore(harnessStore, (s) => s.extensionName)
  const harnessWorkflowId = useStore(harnessStore, (s) => s.workflowId)
  const effects = useStore(effectsStore, (s) => s.mode)
  const statuses = useStore(spindleUi, (s) => s.statuses)
  const tabs = useStore(spindleUi, (s) => s.settingsTabs)
  const drawerTabs = useStore(spindleUi, (s) => s.drawerTabs)
  const railPrefs = useStore(railPrefsStore, (s) => s)
  const orderedRailTabs = orderedDrawerTabs(drawerTabs, railPrefs).filter((tab) => !isSpatialMapTab(tab))
  const [followExtensionTheme, setFollowExtensionTheme] = useState(isExtensionThemeEnabled())

  const dialogRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  function close() {
    appStore.set({ settingsOpen: false })
  }

  useEffect(() => {
    returnFocusRef.current = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    const inertTargets = ['.sidebar', '.main', '.spindle-rail', '.spindle-drawer']
      .map((selector) => document.querySelector<HTMLElement>(selector))
      .filter((el): el is HTMLElement => !!el)
    for (const el of inertTargets) el.setAttribute('inert', '')

    const focusables = () => {
      if (!dialog) return [] as HTMLElement[]
      return Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null)
    }
    requestAnimationFrame(() => {
      const first = focusables()[0]
      ;(first ?? dialog)?.focus()
    })

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        return
      }
      if (e.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        e.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      for (const el of inertTargets) el.removeAttribute('inert')
      returnFocusRef.current?.focus?.()
    }
  }, [])

  return (
    <div
      class="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        ref={dialogRef}
        class="modal-card settings-card"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabIndex={-1}
      >
        <header class="modal-head">
          <h2>Settings</h2>
          <button class="icon-btn" onClick={close} aria-label="Close settings">
            <IconX size={18} />
          </button>
        </header>
        <div class="modal-body settings-body" data-spindle-builtin-tab="settings">
          <section class="settings-block" data-spindle-mount="settings_section" data-spindle-scope="settings">
            <h3 class="settings-block-title">Appearance</h3>
            <div class="settings-row">
              <div>
                <div class="settings-label">Theme</div>
                <div class="settings-hint">Dark or light surface palette.</div>
              </div>
              <div class="segmented small">
                <button class={themeMode === 'dark' ? 'active' : ''} onClick={() => setThemeMode('dark')}>
                  Dark
                </button>
                <button class={themeMode === 'light' ? 'active' : ''} onClick={() => setThemeMode('light')}>
                  Light
                </button>
              </div>
            </div>
          </section>

          <section class="settings-block">
            <h3 class="settings-block-title">Rendering</h3>
            <p class="settings-hint">
              This frontend never uses backdrop blur, glass layers or ambient animation loops. Extension-injected
              effects follow this switch:
            </p>
            <div class="settings-row">
              <div>
                <div class="settings-label">Extension effects</div>
                <div class="settings-hint">
                  Lean strips backdrop blur, filters and CSS animations from extension styles, hides Flair's
                  full-screen effect layers (canvases and scene light), and reports reduced motion to extensions.
                  Full lets them draw and animate, but full-screen scene light is capped so it cannot wash out
                  the text.
                </div>
              </div>
              <div class="segmented small">
                <button class={effects === 'lean' ? 'active' : ''} onClick={() => setEffectsMode('lean')}>
                  Lean
                </button>
                <button class={effects === 'full' ? 'active' : ''} onClick={() => setEffectsMode('full')}>
                  Full
                </button>
              </div>
            </div>
            <div class="settings-row">
              <div>
                <div class="settings-label">Extension theme</div>
                <div class="settings-hint">
                  Follow Lumi Flair's character palette. Turn this off to keep the saved Lumiverse theme if the
                  character tint is too strong.
                </div>
              </div>
              <div class="segmented small">
                <button
                  class={followExtensionTheme ? 'active' : ''}
                  onClick={() => {
                    setFollowExtensionTheme(true)
                    setExtensionThemeEnabled(true)
                  }}
                >
                  On
                </button>
                <button
                  class={!followExtensionTheme ? 'active' : ''}
                  onClick={() => {
                    setFollowExtensionTheme(false)
                    setExtensionThemeEnabled(false)
                  }}
                >
                  Off
                </button>
              </div>
            </div>
          </section>

          <section class="settings-block">
            <h3 class="settings-block-title">Dialogue coloring</h3>
            <p class="settings-hint">
              Prism paints spoken dialogue and internal thought with each speaker's saved color, using the
              portable <code>&lt;font color&gt;</code> tags as identity anchors. Both modes read the same saved
              colors; only the code that applies them differs, and only one of them runs at a time.
            </p>
            <div class="settings-row">
              <div>
                <div class="settings-label">Native Prism renderer</div>
                <div class="settings-hint">
                  Paints dialogue in the message render tree, before the bubble exists, instead of loading the
                  Prism extension. Leave this off to keep using the extension, which is the default and the
                  fallback. Turning it on stops the extension frontend from loading, so the two painters can
                  never both run.
                  {nativePrism && !nativePrismReady ? ' Loading this chat’s colors…' : ''}
                </div>
              </div>
              <div class="segmented small">
                <button
                  class={!nativePrism ? 'active' : ''}
                  onClick={() => void toggleNativePrism(false)}
                  aria-pressed={!nativePrism}
                >
                  Extension
                </button>
                <button
                  class={nativePrism ? 'active' : ''}
                  onClick={() => void toggleNativePrism(true)}
                  aria-pressed={nativePrism}
                >
                  Native
                </button>
              </div>
            </div>
          </section>

          <section class="settings-block">
            <h3 class="settings-block-title">Harness</h3>
            <p class="settings-hint">
              Harness mode sends composer submissions to the Lumiverse Harness extension as a durable, stepped
              turn. The turn timeline is shown above the composer, separate from chat messages. Normal send
              stays available as an explicit fallback in the composer.
            </p>
            <div class="settings-row">
              <div>
                <div class="settings-label">Harness mode</div>
                <div class="settings-hint">
                  {harnessAvailable
                    ? `Extension: ${harnessName ?? 'Lumiverse Harness'}.`
                    : 'Lumiverse Harness extension is not available. Harness mode will keep your draft and show the error instead of falling back.'}
                </div>
              </div>
              <div class="segmented small">
                <button
                  class={!harnessEnabled ? 'active' : ''}
                  onClick={() => void toggleHarnessEnabled(false)}
                  aria-pressed={!harnessEnabled}
                >
                  Off
                </button>
                <button
                  class={harnessEnabled ? 'active' : ''}
                  onClick={() => void toggleHarnessEnabled(true)}
                  aria-pressed={harnessEnabled}
                >
                  On
                </button>
              </div>
            </div>
            <div class="settings-row">
              <div>
                <div class="settings-label">Workflow</div>
                <div class="settings-hint">
                  {harnessWorkflowId === HARNESS_WORKFLOW_IDS.pipeline
                    ? 'Creative pipeline: canon, scene and style planning, beat plan, brief, invention gate and bounded repair.'
                    : 'Default: intake, plan, research, brief, review and revise.'}
                </div>
              </div>
              <div class="segmented small" role="group" aria-label="Harness workflow">
                {HARNESS_WORKFLOWS.map((workflow) => (
                  <button
                    key={workflow.id}
                    class={harnessWorkflowId === workflow.id ? 'active' : ''}
                    aria-pressed={harnessWorkflowId === workflow.id}
                    title={workflow.description}
                    onClick={() => void setHarnessWorkflowPersisted(workflow.id)}
                  >
                    {workflow.label}
                  </button>
                ))}
              </div>
            </div>
            <div class="settings-hint">Selected workflow: {harnessWorkflowLabel(harnessWorkflowId)}</div>
          </section>

          <section class="settings-block">
            <h3 class="settings-block-title">Extensions</h3>
            <div class="ext-list">
              {extensions.map((ext) => {
                const runtime = statuses[ext.identifier]
                const state = runtime?.state ?? (ext.enabled ? 'idle' : 'disabled')
                return (
                  <div key={ext.identifier} class="ext-row">
                    <span class={`ext-dot ext-${state}`} aria-hidden="true" />
                    <div class="ext-main">
                      <div class="ext-name">
                        {ext.name} <span class="ext-version">v{ext.version}</span>
                      </div>
                      <div class="ext-meta">
                        {ext.identifier} · {ext.enabled ? 'enabled' : 'disabled'}
                        {runtime?.state ? ` · ${runtime.state}` : ''}
                      </div>
                      {runtime?.error && <div class="ext-error">{runtime.error}</div>}
                    </div>
                  </div>
                )
              })}
              {extensions.length === 0 && <div class="muted-note">No extensions installed.</div>}
            </div>
          </section>

          <section class="settings-block">
            <h3 class="settings-block-title">Rail tabs</h3>
            <p class="settings-hint">
              Order or hide the extension tabs on the right-hand rail. Spatial Map opens from the chat
              header instead of the rail.
            </p>
            <div class="rail-settings-list">
              {orderedRailTabs.map((tab, index) => {
                const hidden = railPrefs.hidden.includes(tab.key)
                return (
                  <div class="rail-setting-row" key={tab.key}>
                    <div class="rail-setting-main">
                      <span class="rail-setting-name">{tab.title}</span>
                      <span class="rail-setting-owner">{tab.extensionName}</span>
                    </div>
                    <div class="rail-setting-actions">
                      <button
                        type="button"
                        class="btn small"
                        disabled={index === 0}
                        onClick={() => moveRailTab(tab.key, -1)}
                        aria-label={`Move ${tab.title} up`}
                        title="Move up"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        class="btn small"
                        disabled={index === orderedRailTabs.length - 1}
                        onClick={() => moveRailTab(tab.key, 1)}
                        aria-label={`Move ${tab.title} down`}
                        title="Move down"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        class="btn small"
                        aria-pressed={hidden}
                        onClick={() => toggleRailTabHidden(tab.key)}
                        aria-label={hidden ? `Show ${tab.title} on the rail` : `Hide ${tab.title} from the rail`}
                      >
                        {hidden ? 'Show' : 'Hide'}
                      </button>
                    </div>
                  </div>
                )
              })}
              {orderedRailTabs.length === 0 && (
                <div class="muted-note">No extension tabs are registered yet.</div>
              )}
            </div>
          </section>

          {tabs.map((tab) => (
            <SettingsTabHost key={tab.key} tab={tab} />
          ))}
          <span data-spindle-mount="settings_extensions" data-spindle-scope="settings" style="display:contents" />

          <section class="settings-block">
            <h3 class="settings-block-title">About</h3>
            <p class="settings-hint">
              New frontend (LumiverseFrontend) running on its own port against the existing backend. Sessions,
              characters, chats and extensions are shared with the original UI; this UI keeps its own theme and
              effects preferences.
            </p>
          </section>
        </div>
      </div>
    </div>
  )
}
