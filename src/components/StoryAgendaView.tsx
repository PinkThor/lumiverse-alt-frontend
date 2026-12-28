import { useEffect, useRef, useState } from 'preact/hooks'
import type {
  SpindleAgendaItem,
  SpindleAgendaSlot,
  SpindleAgendaStatus,
  SpindleMapHostCommand,
  SpindleMapHostResult,
  SpindleMapWorkItem,
  SpindlePullDiagnostics,
  SpindleStoryClockSlot,
} from '../spindle/spatialMapApi'
import {
  AGENDA_SLOTS,
  SLOT_MINUTES,
  STORY_SLOTS,
  agendaItemStatus,
  formatAgendaRecurrence,
  formatClockTime,
  formatStoryClockPill,
  groupAgendaItems,
  inferSlot,
  isAgendaItemExpired,
  slotLabel,
} from '../lib/storyAgenda'

interface StoryAgendaViewProps {
  agenda: SpindleAgendaStatus
  ready: boolean
  canInvent: boolean
  work: SpindleMapWorkItem[]
  runCommand: (
    command: SpindleMapHostCommand,
    options?: {
      generation?: boolean
      clearError?: boolean
      fallback?: string
      silent?: boolean
    },
  ) => Promise<SpindleMapHostResult | null>
  onFocusLocation: (locationId: string, label?: string) => void
}

const LUMIBOOKS_TOGGLE_KEY = 'lumiverse.spatialMap.pullLumibooks.v1'

function readLumibooksToggle(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(LUMIBOOKS_TOGGLE_KEY) === '1'
  } catch {
    return false
  }
}

const SECTIONS: Array<{
  key: 'now' | 'today' | 'horizon' | 'done'
  title: string
}> = [
  { key: 'now', title: 'Happening Now' },
  { key: 'today', title: 'Later Today' },
  { key: 'horizon', title: 'Tomorrow / Horizon' },
  { key: 'done', title: 'Done' },
]

export function StoryAgendaView({
  agenda,
  ready,
  canInvent,
  work,
  runCommand,
  onFocusLocation,
}: StoryAgendaViewProps) {
  const clock = agenda.storyClock
  const items = agenda.items
  const pendingAuto = agenda.scheduleAuto?.pending ?? []
  const autoStatus = agenda.scheduleAuto ?? null
  const [clockOpen, setClockOpen] = useState(false)
  const [inventingId, setInventingId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [slot, setSlot] = useState<SpindleAgendaSlot>('afternoon')
  const [timeText, setTimeText] = useState('')
  const [place, setPlace] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pulling, setPulling] = useState(false)
  const [cancellingPull, setCancellingPull] = useState(false)
  const [includeLumibooks, setIncludeLumibooks] = useState(readLumibooksToggle)
  const [preview, setPreview] = useState<SpindleAgendaItem[] | null>(null)
  const [previewIncludedLumibooks, setPreviewIncludedLumibooks] = useState(false)
  const [previewDiagnostics, setPreviewDiagnostics] = useState<SpindlePullDiagnostics | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [applying, setApplying] = useState(false)
  const [syncingClock, setSyncingClock] = useState(false)
  const [pullNotice, setPullNotice] = useState<string | null>(null)
  const [autoTrayOpen, setAutoTrayOpen] = useState(false)
  const [autoBusyId, setAutoBusyId] = useState<string | null>(null)
  const clockRef = useRef<HTMLDivElement>(null)
  const clockButtonRef = useRef<HTMLButtonElement>(null)
  const mountedRef = useRef(true)
  const generatingLocation = work.some((item) => item.action === 'generate_location')
  const inventing = inventingId !== null || generatingLocation

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!clockOpen) return
    const onDown = (event: MouseEvent) => {
      if (clockRef.current?.contains(event.target as Node)) return
      setClockOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setClockOpen(false)
      requestAnimationFrame(() => clockButtonRef.current?.focus())
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [clockOpen])

  async function updateClock(patch: {
    deltaMinutes?: number
    slot?: SpindleStoryClockSlot
    minutes?: number
  }) {
    if (!ready) return
    setError(null)
    const result = await runCommand(
      { type: 'set_story_clock', ...patch },
      { clearError: true, fallback: 'The story clock could not be updated.' },
    )
    if (!result?.ok) setError(result?.message ?? 'The story clock could not be updated.')
  }

  function nudgeClock(deltaMinutes: number) {
    void updateClock({ deltaMinutes })
  }

  function chooseSlot(next: SpindleStoryClockSlot) {
    const alreadyInSlot = clock ? inferSlot(clock.minutes) === next : false
    void updateClock({
      slot: next,
      minutes:
        clock && alreadyInSlot ? clock.minutes : SLOT_MINUTES[next],
    })
  }

  async function inventLocation(item: SpindleAgendaItem) {
    if (!ready || !canInvent || inventing) return
    const label = item.locationLabel?.trim()
    if (!label) return
    setError(null)
    setInventingId(item.id)
    const result = await runCommand(
      {
        type: 'generate_location',
        brief: label,
        briefSource: 'user',
        agendaItemId: item.id,
      },
      {
        generation: true,
        clearError: true,
        fallback: 'The new place could not be generated.',
      },
    )
    if (!mountedRef.current) return
    if (!result?.ok) {
      setError(result?.message ?? 'The new place could not be generated.')
    }
    setInventingId((current) => (current === item.id ? null : current))
  }

  async function cancelInvent() {
    setError(null)
    setInventingId(null)
    const result = await runCommand(
      { type: 'cancel_generation', action: 'generate_location' },
      { fallback: 'The generation could not be cancelled.' },
    )
    if (!mountedRef.current) return
    if (!result?.ok) setError(result?.message ?? 'The generation could not be cancelled.')
  }

  async function toggleItem(item: SpindleAgendaItem) {
    if (!ready) return
    setError(null)
    const status = item.status === 'done' ? 'next' : 'done'
    const result = await runCommand(
      { type: 'toggle_agenda_item', id: item.id, status },
      { fallback: 'The agenda item could not be updated.' },
    )
    if (!result?.ok) setError(result?.message ?? 'The agenda item could not be updated.')
  }

  async function removeItem(item: SpindleAgendaItem) {
    if (!ready) return
    setError(null)
    const result = await runCommand(
      { type: 'delete_agenda_item', id: item.id },
      { fallback: 'The agenda item could not be removed.' },
    )
    if (!result?.ok) setError(result?.message ?? 'The agenda item could not be removed.')
  }

  async function addItem(event: Event) {
    event.preventDefault()
    if (!ready || adding) return
    const trimmed = title.trim()
    if (!trimmed) return
    const trimmedTime = timeText.trim()
    let timeMinutes: number | undefined
    if (trimmedTime) {
      const match = trimmedTime.match(/^(\d{1,2}):(\d{2})$/)
      if (!match) {
        setError('Use HH:MM for the time (for example 14:20).')
        return
      }
      const hours = Number(match[1])
      const mins = Number(match[2])
      if (hours > 23 || mins > 59) {
        setError('Use a time between 00:00 and 23:59.')
        return
      }
      timeMinutes = hours * 60 + mins
    }
    const item: SpindleAgendaItem = {
      id: `agenda_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      title: trimmed,
      slot,
      status: 'later',
      source: 'manual',
      ...(slot === 'tomorrow' ? { dayOffset: 1 } : {}),
      ...(timeMinutes !== undefined ? { timeMinutes } : {}),
      ...(place.trim() ? { locationLabel: place.trim() } : {}),
    }
    setError(null)
    setAdding(true)
    const result = await runCommand(
      { type: 'upsert_agenda_item', item },
      { fallback: 'The agenda item could not be saved.' },
    )
    if (!mountedRef.current) return
    setAdding(false)
    if (result?.ok) {
      setTitle('')
      setTimeText('')
      setPlace('')
    } else {
      setError(result?.message ?? 'The agenda item could not be saved.')
    }
  }

  function previewWhenLabel(item: SpindleAgendaItem): string {
    if (item.recurrence) {
      const label = formatAgendaRecurrence(item.recurrence)
      return item.timeMinutes !== undefined
        ? `${label} · ${formatClockTime(item.timeMinutes)}`
        : label
    }
    const parts: string[] = []
    if (item.storyDay !== undefined) {
      parts.push(`Day ${item.storyDay}`)
    } else {
      const dayOffset = item.dayOffset ?? (item.slot === 'tomorrow' ? 1 : 0)
      if (dayOffset >= 1) parts.push(dayOffset === 1 ? 'Tomorrow' : `Day +${dayOffset}`)
    }
    if (item.slot !== 'tomorrow') parts.push(slotLabel(item.slot))
    if (item.timeMinutes !== undefined) parts.push(formatClockTime(item.timeMinutes))
    if (parts.length === 0) parts.push(slotLabel(item.slot))
    return parts.join(' · ')
  }

  function previewLocation(item: SpindleAgendaItem): {
    label: string
    mapped: boolean
  } | null {
    const label =
      item.locationLabel || (item.locationId ? locationNames.get(item.locationId) : '') || ''
    if (!label) return null
    return { label, mapped: Boolean(item.locationId) }
  }

  async function pullSchedule() {
    if (!ready || pulling || applying) return
    setError(null)
    setPullNotice(null)
    setPreview(null)
    setPreviewIncludedLumibooks(false)
    setPreviewDiagnostics(null)
    setSelected(new Set())
    setCancellingPull(false)
    setPulling(true)
    try {
      // Agenda-local failure handling: never touch the map's onboarding or
      // global error UI while pulling.
      const result = await runCommand(
        { type: 'pull_schedule', includeLumibooks },
        { silent: true, fallback: 'The recent chat could not be read.' },
      )
      if (!mountedRef.current) return
      if (!result?.ok) {
        if (result?.error !== 'GENERATION_CANCELLED') {
          setError(result?.message ?? 'The recent chat could not be read.')
        }
        return
      }
      // A cancelled pull resolves ok without a preview payload.
      if (!result.schedulePull) return
      const candidates = result.schedulePull.candidates
      const usedLumibooks = Boolean(result.schedulePull.lumibooks?.entries)
      if (candidates.length === 0) {
        setPullNotice(
          usedLumibooks
            ? 'No new schedule found in recent chat or LumiBooks'
            : 'No new schedule found in recent chat',
        )
        return
      }
      setPreview(candidates)
      setPreviewIncludedLumibooks(usedLumibooks)
      setPreviewDiagnostics(result.schedulePull.pullDiagnostics)
      setSelected(new Set(candidates.map((candidate) => candidate.id)))
      if (result.schedulePull.notice) setPullNotice(result.schedulePull.notice)
    } finally {
      if (mountedRef.current) {
        setPulling(false)
        setCancellingPull(false)
      }
    }
  }

  async function cancelPull() {
    if (!pulling || cancellingPull) return
    setCancellingPull(true)
    const result = await runCommand(
      { type: 'cancel_generation', action: 'pull_schedule' },
      { silent: true, fallback: 'The pull could not be cancelled.' },
    )
    if (!mountedRef.current) return
    if (!result?.ok) {
      setError(result?.message ?? 'The pull could not be cancelled.')
      setCancellingPull(false)
    }
  }

  function togglePreviewItem(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAllPreview() {
    if (!preview || preview.length === 0) return
    const allSelected = preview.every((item) => selected.has(item.id))
    setSelected(allSelected ? new Set() : new Set(preview.map((item) => item.id)))
  }

  function dismissPreview() {
    if (applying) return
    setPreview(null)
    setPreviewIncludedLumibooks(false)
    setPreviewDiagnostics(null)
    setSelected(new Set())
    setPullNotice(null)
  }

  function toggleLumibooks() {
    if (!ready || pulling || applying) return
    const next = !includeLumibooks
    setIncludeLumibooks(next)
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LUMIBOOKS_TOGGLE_KEY, next ? '1' : '0')
      }
    } catch {
      // A blocked storage API must not stop the toggle from working this session.
    }
  }

  async function applySelected() {
    if (!ready || applying || !preview) return
    const chosen = preview.filter((item) => selected.has(item.id))
    if (chosen.length === 0) return
    setError(null)
    setApplying(true)
    try {
      const result = await runCommand(
        {
          type: 'apply_pulled_agenda',
          items: chosen,
          ...(previewDiagnostics ? { pullDiagnostics: previewDiagnostics } : {}),
        },
        { silent: true, fallback: 'The selected beats could not be added.' },
      )
      if (!mountedRef.current) return
      if (!result?.ok) {
        setError(result?.message ?? 'The selected beats could not be added.')
        return
      }
      setPreview(null)
      setPreviewIncludedLumibooks(false)
      setPreviewDiagnostics(null)
      setSelected(new Set())
      setPullNotice(
        result.message ??
          `Added ${chosen.length} beat${chosen.length === 1 ? '' : 's'} from chat.`,
      )
    } finally {
      if (mountedRef.current) setApplying(false)
    }
  }

  const groups = groupAgendaItems(items, clock)
  const locations = [...agenda.locations].sort((a, b) => a.name.localeCompare(b.name))
  const locationNames = new Map(
    agenda.locations.map((location) => [location.id, location.name]),
  )
  const slotSelection = clock?.slot ?? STORY_SLOTS.find((key) => slotLabel(key) === slotLabel(slot))
  const storyDataClock = agenda.storyDataClock ?? null
  const clockSyncAvailable = Boolean(
    clock &&
      (clock.pinned === true ||
        (clock.source === 'manual' && clock.pinned !== false)) &&
      storyDataClock &&
      (clock.day !== storyDataClock.day ||
        clock.minutes !== storyDataClock.minutes ||
        (clock.weekday ?? '') !== (storyDataClock.weekday ?? '') ||
        (clock.slot ?? '') !== (storyDataClock.slot ?? '')),
  )
  const previewAllSelected =
    preview !== null &&
    preview.length > 0 &&
    preview.every((item) => selected.has(item.id))

  async function syncClockToStoryData() {
    if (!ready || syncingClock) return
    setError(null)
    setSyncingClock(true)
    try {
      const result = await runCommand(
        { type: 'sync_story_clock' },
        { silent: true, fallback: 'The story clock could not be synced.' },
      )
      if (mountedRef.current && !result?.ok) {
        setError(result?.message ?? 'The story clock could not be synced.')
      }
    } finally {
      if (mountedRef.current) setSyncingClock(false)
    }
  }

  async function applyAutoSuggestions(ids?: string[]) {
    if (!ready || autoBusyId) return
    setError(null)
    setAutoBusyId(ids?.[0] ?? '__all__')
    try {
      const result = await runCommand(
        { type: 'apply_schedule_auto', ...(ids ? { ids } : {}) },
        { silent: true, fallback: 'The suggested plans could not be added.' },
      )
      if (!mountedRef.current) return
      if (!result?.ok) {
        setError(result?.message ?? 'The suggested plans could not be added.')
        return
      }
      setPullNotice(result.message ?? 'Suggested plans applied.')
    } finally {
      if (mountedRef.current) setAutoBusyId(null)
    }
  }

  async function dismissAutoSuggestions(ids?: string[]) {
    if (!ready || autoBusyId) return
    setError(null)
    setAutoBusyId(ids?.[0] ?? '__all__')
    try {
      const result = await runCommand(
        { type: 'dismiss_schedule_auto', ...(ids ? { ids } : {}) },
        { silent: true, fallback: 'The suggestions could not be dismissed.' },
      )
      if (!mountedRef.current) return
      if (!result?.ok) {
        setError(result?.message ?? 'The suggestions could not be dismissed.')
        return
      }
      if (pendingAuto.length <= (ids?.length ?? pendingAuto.length)) {
        setAutoTrayOpen(false)
      }
    } finally {
      if (mountedRef.current) setAutoBusyId(null)
    }
  }

  async function undoAutoApplied(id: string) {
    if (!ready || autoBusyId) return
    setError(null)
    setAutoBusyId(id)
    try {
      const result = await runCommand(
        { type: 'undo_schedule_auto', ids: [id] },
        { silent: true, fallback: 'The auto-added plan could not be undone.' },
      )
      if (!mountedRef.current) return
      if (!result?.ok) {
        setError(result?.message ?? 'The auto-added plan could not be undone.')
        return
      }
      setPullNotice(result.message ?? 'Auto-added plan removed.')
    } finally {
      if (mountedRef.current) setAutoBusyId(null)
    }
  }

  function renderRow(item: SpindleAgendaItem) {
    const expired = isAgendaItemExpired(item, clock)
    const done = item.status === 'done' || expired
    const status = agendaItemStatus(item, clock)
    const label = item.locationLabel || (item.locationId ? locationNames.get(item.locationId) : '')
    const mapped = Boolean(item.locationId)
    const isInventing = inventingId === item.id
    return (
      <li key={item.id} class={`agenda-row${done ? ' is-done' : ''}`}>
        <button
          type="button"
          class="agenda-check"
          role="checkbox"
          aria-checked={done}
          aria-label={done ? `Reopen ${item.title}` : `Mark ${item.title} done`}
          title={done ? 'Reopen' : 'Mark done'}
          disabled={!ready || expired}
          onClick={() => void toggleItem(item)}
        >
          {done ? '✓' : ''}
        </button>
        <div class="agenda-row-main">
          <div class="agenda-row-head">
            <span class="agenda-row-title">{item.title}</span>
            <span class={`agenda-chip is-${status.kind}`}>{status.label}</span>
          </div>
          {(item.who || label || item.autoApplied) && (
            <div class="agenda-row-meta">
              {item.who && <span class="agenda-who">{item.who}</span>}
              {item.autoApplied && (
                <>
                  <span class="agenda-auto-tag">auto</span>
                  <button
                    type="button"
                    class="agenda-auto-undo"
                    disabled={!ready || autoBusyId === item.id}
                    onClick={() => void undoAutoApplied(item.id)}
                  >
                    Undo
                  </button>
                </>
              )}
              {mapped && item.locationId && (
                <button
                  type="button"
                  class="agenda-place is-mapped"
                  title="Show on the map"
                  onClick={() =>
                    onFocusLocation(item.locationId!, label || undefined)
                  }
                >
                  <span aria-hidden="true">📍</span> {label || 'Mapped place'}
                </button>
              )}
              {!mapped && label && isInventing && (
                <span class="agenda-place is-inventing" role="status" aria-live="polite">
                  <span class="agenda-spinner" aria-hidden="true" />
                  Inventing {label}…
                  <button
                    type="button"
                    class="agenda-cancel"
                    onClick={() => void cancelInvent()}
                  >
                    Cancel
                  </button>
                </span>
              )}
              {!mapped && label && !isInventing && (
                <button
                  type="button"
                  class="agenda-place is-unmapped"
                  disabled={!ready || !canInvent || inventing}
                  title={
                    canInvent
                      ? `Generate a map location from “${label}”`
                      : 'Generate a world to invent places'
                  }
                  onClick={() => void inventLocation(item)}
                >
                  + Invent: {label}
                </button>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          class="agenda-remove"
          aria-label={`Remove ${item.title}`}
          title="Remove from agenda"
          disabled={!ready}
          onClick={() => void removeItem(item)}
        >
          ×
        </button>
      </li>
    )
  }

  return (
    <section class="story-agenda" aria-label="Story Agenda Feed">
      <div class="agenda-top">
        <div class="agenda-top-main">
          <div class="agenda-clock-wrap" ref={clockRef}>
            <button
              ref={clockButtonRef}
              type="button"
              class="agenda-clock-pill"
              aria-haspopup="dialog"
              aria-expanded={clockOpen}
              title="Adjust story time"
              onClick={() => setClockOpen((open) => !open)}
            >
              <span class="agenda-clock-glyph" aria-hidden="true">◷</span>
              <span>{formatStoryClockPill(clock)}</span>
            </button>
            {clockOpen && (
              <div class="agenda-clock-pop" role="dialog" aria-label="Story clock">
                <div class="agenda-pop-row" aria-label="Nudge story time">
                  <button type="button" class="agenda-pop-btn" onClick={() => nudgeClock(-15)}>
                    -15m
                  </button>
                  <button type="button" class="agenda-pop-btn" onClick={() => nudgeClock(15)}>
                    +15m
                  </button>
                  <button type="button" class="agenda-pop-btn" onClick={() => nudgeClock(30)}>
                    +30m
                  </button>
                  <button type="button" class="agenda-pop-btn" onClick={() => nudgeClock(60)}>
                    +1h
                  </button>
                </div>
                <div class="agenda-pop-slots" aria-label="Set time of day">
                  {STORY_SLOTS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      class={`agenda-pop-btn${slotSelection === key ? ' is-active' : ''}`}
                      aria-pressed={slotSelection === key}
                      onClick={() => chooseSlot(key)}
                    >
                      {slotLabel(key)}
                    </button>
                  ))}
                </div>
                <p class="agenda-pop-note">Soft guidance for the model. Nothing is forced.</p>
              </div>
            )}
          </div>
          <button
            type="button"
            class="agenda-pull-btn"
            aria-label="Pull schedule"
            title="Read recent chat for explicit plans"
            disabled={!ready || pulling || applying}
            onClick={() => void pullSchedule()}
          >
            {pulling ? (
              <span class="agenda-spinner" aria-hidden="true" />
            ) : (
              <span class="agenda-pull-glyph" aria-hidden="true">↧</span>
            )}
            <span class="agenda-pull-label">
              {pulling ? 'Pulling' : 'Pull'}
              <span class="agenda-pull-suffix"> schedule</span>
            </span>
          </button>
          <button
            type="button"
            class="agenda-lore-toggle"
            role="switch"
            aria-checked={includeLumibooks}
            aria-label="Include LumiBooks"
            title="Also read the latest attached LumiBooks summary chapters"
            disabled={!ready || pulling || applying}
            onClick={toggleLumibooks}
          >
            <span class="agenda-lore-track" aria-hidden="true">
              <span class="agenda-lore-knob" />
            </span>
            <span class="agenda-lore-label">LumiBooks</span>
          </button>
        </div>
        <span class="agenda-hint">Time-aware, never time-locked.</span>
      </div>

      {clockSyncAvailable && storyDataClock && (
        <div class="agenda-sync-strip">
          <span class="agenda-sync-label">
            Story time is now {formatStoryClockPill(storyDataClock)}
          </span>
          <button
            type="button"
            class="agenda-sync-btn"
            disabled={!ready || syncingClock}
            onClick={() => void syncClockToStoryData()}
          >
            {syncingClock ? 'Syncing…' : `Sync to ${formatStoryClockPill(storyDataClock)}`}
          </button>
        </div>
      )}

      {error && (
        <div class="agenda-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            class="agenda-error-dismiss"
            aria-label="Dismiss error"
            onClick={() => setError(null)}
          >
            ×
          </button>
        </div>
      )}

      {generatingLocation && inventingId === null && (
        <div class="agenda-invent-strip" role="status" aria-live="polite">
          <span class="agenda-spinner" aria-hidden="true" />
          Creating a place on the map…
          <button type="button" class="agenda-cancel" onClick={() => void cancelInvent()}>
            Cancel
          </button>
        </div>
      )}

      {pulling && (
        <div class="agenda-invent-strip agenda-pull-strip" role="status" aria-live="polite">
          <span class="agenda-spinner" aria-hidden="true" />
          {cancellingPull ? 'Cancelling the pull…' : 'Reading recent chat…'}
          <button
            type="button"
            class="agenda-cancel"
            disabled={cancellingPull}
            onClick={() => void cancelPull()}
          >
            Cancel
          </button>
        </div>
      )}

      {pullNotice && (
        <div class="agenda-notice" role="status" aria-live="polite">
          <span>{pullNotice}</span>
          <button
            type="button"
            class="agenda-error-dismiss"
            aria-label="Dismiss notice"
            onClick={() => setPullNotice(null)}
          >
            ×
          </button>
        </div>
      )}

      {autoStatus &&
        (autoStatus.lastError || (autoStatus.pausedUntil && autoStatus.pausedUntil > Date.now())) && (
          <div class="agenda-auto-status" role="status">
            {autoStatus.lastError ??
              `Auto schedule paused until ${new Date(autoStatus.pausedUntil!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`}
          </div>
        )}

      {pendingAuto.length > 0 && (
        <section class="agenda-auto-tray" aria-label="Suggested from chat">
          <div class="agenda-auto-top">
            <button
              type="button"
              class="agenda-auto-toggle"
              aria-expanded={autoTrayOpen}
              onClick={() => setAutoTrayOpen((open) => !open)}
            >
              <span aria-hidden="true">{autoTrayOpen ? '▾' : '▸'}</span>
              <span class="agenda-auto-count">
                {pendingAuto.length} suggested from chat
              </span>
            </button>
            <div class="agenda-auto-top-actions">
              <button
                type="button"
                class="agenda-auto-review"
                onClick={() => setAutoTrayOpen((open) => !open)}
              >
                {autoTrayOpen ? 'Hide' : 'Review'}
              </button>
              <button
                type="button"
                class="agenda-auto-dismiss-all"
                disabled={!ready || autoBusyId !== null}
                onClick={() => void dismissAutoSuggestions()}
              >
                Dismiss
              </button>
            </div>
          </div>
          {autoTrayOpen && (
            <>
              <ul class="agenda-auto-list">
                {pendingAuto.map((candidate) => {
                  const item = candidate.item
                  const location = previewLocation(item)
                  return (
                    <li key={candidate.id} class="agenda-auto-row">
                      <div class="agenda-auto-main">
                        <div class="agenda-preview-headline">
                          <span
                            class="agenda-preview-title"
                            title={candidate.evidence ?? item.title}
                          >
                            {item.title}
                          </span>
                          <span class="agenda-preview-chip">
                            {previewWhenLabel(item)}
                          </span>
                        </div>
                        {candidate.evidence && (
                          <span class="agenda-auto-evidence">
                            “{candidate.evidence}”
                          </span>
                        )}
                        {(item.who || location) && (
                          <div class="agenda-row-meta">
                            {item.who && <span class="agenda-who">{item.who}</span>}
                            {location && location.mapped && (
                              <span class="agenda-place is-mapped">
                                <span aria-hidden="true">📍</span> {location.label}
                              </span>
                            )}
                            {location && !location.mapped && (
                              <span class="agenda-place is-unmapped">
                                + Invent: {location.label}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      <div class="agenda-auto-row-actions">
                        <button
                          type="button"
                          class="agenda-auto-apply"
                          disabled={!ready || autoBusyId !== null}
                          onClick={() => void applyAutoSuggestions([candidate.id])}
                        >
                          Apply
                        </button>
                        <button
                          type="button"
                          class="agenda-auto-dismiss"
                          disabled={!ready || autoBusyId !== null}
                          onClick={() => void dismissAutoSuggestions([candidate.id])}
                        >
                          Dismiss
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
              {pendingAuto.length > 1 && (
                <div class="agenda-auto-footer">
                  <button
                    type="button"
                    class="agenda-auto-apply-all"
                    disabled={!ready || autoBusyId !== null}
                    onClick={() => void applyAutoSuggestions()}
                  >
                    Apply all {pendingAuto.length}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {preview && preview.length > 0 && (
        <section class="agenda-preview" aria-label="Pulled schedule preview">
          <div class="agenda-preview-top">
            <div class="agenda-preview-heading">
              <strong>
                {previewIncludedLumibooks ? 'Found in recent chat + LumiBooks' : 'Found in recent chat'}
              </strong>
              <span>
                {preview.length} beat{preview.length === 1 ? '' : 's'} ready to add
              </span>
            </div>
            <label class="agenda-preview-all">
              <input
                type="checkbox"
                checked={previewAllSelected}
                disabled={applying}
                aria-label="Select all"
                onChange={toggleAllPreview}
              />
              <span>Select all</span>
            </label>
          </div>
          <ul class="agenda-preview-list">
            {preview.map((item) => {
              const location = previewLocation(item)
              return (
                <li key={item.id} class="agenda-preview-row">
                  <input
                    type="checkbox"
                    class="agenda-preview-check"
                    checked={selected.has(item.id)}
                    disabled={applying}
                    aria-label={`Include ${item.title}`}
                    onChange={() => togglePreviewItem(item.id)}
                  />
                  <div class="agenda-preview-main">
                    <div class="agenda-preview-headline">
                      <span class="agenda-preview-title" title={item.evidence ?? item.title}>
                        {item.title}
                      </span>
                      <span class="agenda-preview-chip">{previewWhenLabel(item)}</span>
                    </div>
                    {(item.who || location) && (
                      <div class="agenda-row-meta">
                        {item.who && <span class="agenda-who">{item.who}</span>}
                        {location && location.mapped && (
                          <span class="agenda-place is-mapped" title="Mapped place">
                            <span aria-hidden="true">📍</span> {location.label}
                          </span>
                        )}
                        {location && !location.mapped && (
                          <span class="agenda-place is-unmapped">+ Invent: {location.label}</span>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
          <div class="agenda-preview-actions">
            <button
              type="button"
              class="agenda-preview-add"
              disabled={applying || selected.size === 0}
              onClick={() => void applySelected()}
            >
              {applying ? 'Adding…' : 'Add selected'}
            </button>
            <button
              type="button"
              class="agenda-preview-dismiss"
              disabled={applying}
              onClick={dismissPreview}
            >
              Dismiss
            </button>
          </div>
        </section>
      )}

      {items.length === 0 ? (
        preview && preview.length > 0 ? null : (
          <div class="agenda-empty">
            <p>No plans yet.</p>
            <span>Add a beat below, set the story clock above, or pull plans from chat.</span>
            <button
              type="button"
              class="agenda-pull-btn is-empty"
              aria-label="Pull schedule"
              disabled={!ready || pulling || applying}
              onClick={() => void pullSchedule()}
            >
              {pulling ? (
                <span class="agenda-spinner" aria-hidden="true" />
              ) : (
                <span class="agenda-pull-glyph" aria-hidden="true">↧</span>
              )}
              <span class="agenda-pull-label">
                {pulling ? 'Pulling' : 'Pull'}
                <span class="agenda-pull-suffix"> schedule</span>
              </span>
            </button>
          </div>
        )
      ) : (
        <div class="agenda-groups">
          {SECTIONS.map((section) => {
            const rows = groups[section.key]
            return (
              <section key={section.key} class={`agenda-group is-${section.key}`}>
                <h3 class="agenda-group-title">
                  {section.title}
                  {rows.length > 0 && <span class="agenda-group-count">{rows.length}</span>}
                </h3>
                {rows.length > 0 && (
                  <ul class="agenda-list">{rows.map((item) => renderRow(item))}</ul>
                )}
              </section>
            )
          })}
        </div>
      )}

      <form class="agenda-add" onSubmit={addItem}>
        <div class="agenda-add-main">
          <input
            class="agenda-add-title"
            type="text"
            aria-label="Agenda title"
            placeholder="+ Add: what's happening?"
            value={title}
            disabled={!ready || adding}
            onInput={(event) => setTitle((event.currentTarget as HTMLInputElement).value)}
          />
          <button type="submit" class="agenda-add-submit" disabled={!ready || adding || !title.trim()}>
            {adding ? 'Adding…' : 'Add'}
          </button>
        </div>
        <div class="agenda-add-row">
          <label class="agenda-add-field">
            <span class="agenda-add-label">When</span>
            <select
              class="agenda-add-select"
              aria-label="Agenda slot"
              value={slot}
              disabled={!ready || adding}
              onChange={(event) =>
                setSlot((event.currentTarget as HTMLSelectElement).value as SpindleAgendaSlot)
              }
            >
              {AGENDA_SLOTS.map((key) => (
                <option key={key} value={key}>
                  {slotLabel(key)}
                </option>
              ))}
            </select>
          </label>
          <label class="agenda-add-field">
            <span class="agenda-add-label">Time</span>
            <input
              class="agenda-add-input"
              type="text"
              inputMode="numeric"
              aria-label="Optional time HH:MM"
              placeholder="HH:MM"
              maxLength={5}
              value={timeText}
              disabled={!ready || adding}
              onInput={(event) => setTimeText((event.currentTarget as HTMLInputElement).value)}
            />
          </label>
          <label class="agenda-add-field agenda-add-place">
            <span class="agenda-add-label">Place</span>
            <input
              class="agenda-add-input"
              type="text"
              aria-label="Optional location tag"
              placeholder="Location (or new place)"
              list="agenda-location-options"
              value={place}
              disabled={!ready || adding}
              onInput={(event) => setPlace((event.currentTarget as HTMLInputElement).value)}
            />
          </label>
          <datalist id="agenda-location-options">
            {locations.map((location) => (
              <option key={location.id} value={location.name} />
            ))}
          </datalist>
        </div>
      </form>
    </section>
  )
}
