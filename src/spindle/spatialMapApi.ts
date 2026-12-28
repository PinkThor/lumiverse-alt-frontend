/**
 * Typed bridge between the host Spatial Map pane and the spindle_map
 * extension. The extension exposes this object as `root.__spindleMap` on its
 * drawer tab root element, so the host can generate worlds, read progress and
 * react to "go here" without scraping the extension's DOM.
 */

export type SpindleMapBriefKind = 'world' | 'location' | 'interior' | 'variant'

export type SpindleMapBriefSource = 'synthesized' | 'user' | 'draft_brief'

export type SpindleMapMode = 'play' | 'build'

export type SpindleMapFollowMode = 'featured_npc' | 'pov' | 'free'

export interface SpindleMapFollowStatus {
  mode: SpindleMapFollowMode
  paused: boolean
  targetName: string | null
  targetEntityId: string | null
  canPov: boolean
  /** Present when POV and the featured NPC are in different locations. */
  split: {
    povName: string
    povLocationName: string
    featuredName: string
    featuredLocationName: string
    switchTo: SpindleMapFollowMode
  } | null
  /** Present only when the extension supplies Session 1's inTransit field. */
  transit: {
    fromLocationName?: string
    toLocationName?: string
    mode?: string
    label?: string
  } | null
}

export interface SpindleMapWorkItem {
  action: string
  targetId: string
  label: string
  startedAt: number
}

export interface SpindleMapLastGeneration {
  action: string
  briefSource: SpindleMapBriefSource
  briefUsed: string
}

export interface SpindleMapBackfillStatus {
  status: 'idle' | 'running' | 'paused' | 'done'
  total: number
  completed: number
  failed: number
  current?: string
}

export interface SpindleMapAutoQueueStatus {
  queued: number
  nextEligibleAt: number | null
}

export type SpindleStoryClockSlot = 'morning' | 'afternoon' | 'evening' | 'night'
export type SpindleAgendaSlot = SpindleStoryClockSlot | 'tomorrow'
export type SpindleAgendaStatusValue = 'now' | 'next' | 'later' | 'done'
export type SpindleAgendaSource = 'manual' | 'chat_cue' | 'pulled'
export type SpindleSchedulePullSource = 'rules' | 'llm' | 'mixed'
export type SpindleAgendaRecurrenceFrequency = 'daily' | 'weekly'
export type SpindlePullLlmStatus =
  | 'called'
  | 'skipped'
  | 'empty'
  | 'failed'
  | 'invalid_json'

export interface SpindlePullDiagnostics {
  llmStatus: SpindlePullLlmStatus
  llmError?: string
  selectedEntries: string[]
  droppedCounts: Record<string, number>
}

export interface SpindleStoryClock {
  day: number
  weekday?: string
  minutes: number
  slot?: SpindleStoryClockSlot
  source?: 'manual' | 'chat_cue' | 'story_data'
  pinned?: boolean
}

export interface SpindleAgendaItem {
  id: string
  title: string
  dayOffset?: number
  slot: SpindleAgendaSlot
  timeMinutes?: number
  durationMinutes?: number
  who?: string
  locationId?: string
  locationLabel?: string
  status: SpindleAgendaStatusValue
  createdAtTurn?: number
  source?: SpindleAgendaSource
  /** Epoch ms when this row was pulled from chat. */
  pulledAt?: number
  /** Absolute story day when known (additive). */
  storyDay?: number
  evidence?: string
  confidence?: number
  sourceEntry?: string
  recurrence?: SpindleAgendaRecurrence
  autoApplied?: boolean
}

export interface SpindleAgendaRecurrence {
  frequency: SpindleAgendaRecurrenceFrequency
  weekdays?: number[]
  slot?: SpindleStoryClockSlot
  label?: string
}

export interface SpindleSchedulePullResult {
  chatId: string
  basedOnRevision: number
  source: SpindleSchedulePullSource
  candidates: SpindleAgendaItem[]
  lumibooks?: { books: number; entries: number }
  pullDiagnostics: SpindlePullDiagnostics
  notice?: string
}

export interface SpindleAgendaLocation {
  id: string
  name: string
  aliases?: string[]
  slotId?: string
}

export interface SpindleAgendaStatus {
  storyClock: SpindleStoryClock | null
  /** Latest Story Data footer clock, even while a manual clock is pinned. */
  storyDataClock?: SpindleStoryClock | null
  items: SpindleAgendaItem[]
  locations: SpindleAgendaLocation[]
  pullDiagnostics?: SpindlePullDiagnostics | null
  scheduleAuto?: SpindleScheduleAutoStatus | null
}

export type SpindleScheduleAutoMode = 'off' | 'preview' | 'auto_apply_safe'

export interface SpindleScheduleAutoCandidate {
  id: string
  op: 'add'
  item: SpindleAgendaItem
  evidence?: string
  confidence?: number
  sourceMessageId?: string
  sourceSwipeId?: number
  sourceIndex?: number
  contentHash?: string
  createdAt: number
  autoApplyEligible: boolean
  warnings?: string[]
}

export interface SpindleScheduleAutoStatus {
  mode: SpindleScheduleAutoMode
  pending: SpindleScheduleAutoCandidate[]
  pausedUntil?: number
  lastError?: string
  lastRunAt?: number
  callsThisHour: number
  callsToday: number
}

export interface SpindleMapHostStatus {
  ready: boolean
  bound: boolean
  view: 'macro' | 'interior'
  /** Play/Build chrome mode owned by the extension's floating pill. */
  mode?: SpindleMapMode
  /** Live follow-camera state; absent on older extensions. */
  follow?: SpindleMapFollowStatus
  activeLocationId: string | null
  activeSlotId: string | null
  activeVariantId: string | null
  work: SpindleMapWorkItem[]
  lastGeneration: SpindleMapLastGeneration | null
  backfill: SpindleMapBackfillStatus | null
  autoGeneration: SpindleMapAutoQueueStatus | null
  /** Story clock + agenda feed; absent on older extensions. */
  agenda?: SpindleAgendaStatus
}

export type SpindleMapHostCommand =
  | { type: 'generate_world'; preset: 'rich' | 'starter' }
  | {
      type: 'generate_location'
      brief?: string
      briefSource?: 'user' | 'draft_brief'
      /** Link the new location to this agenda item on completion. */
      agendaItemId?: string
    }
  | { type: 'generate_interior'; locationId: string; sizeTier?: 'quick' | 'standard' | 'landmark' }
  | { type: 'generate_variant'; slotId?: string }
  | { type: 'regenerate_interior'; locationId: string }
  | { type: 'delete_variant'; slotId: string; variantId: string }
  | {
      type: 'open_brief'
      kind: SpindleMapBriefKind
      locationId?: string
      slotId?: string
      preset?: 'rich' | 'starter'
    }
  | { type: 'cancel_generation'; action?: string; targetId?: string }
  | { type: 'open_sync_status' }
  | { type: 'go_here'; locationId: string }
  | { type: 'focus_location'; locationId: string }
  | { type: 'set_map_mode'; mode: SpindleMapMode }
  | { type: 'set_follow_mode'; mode: SpindleMapFollowMode }
  | { type: 'open_quick_jump' }
  | { type: 'open_settings' }
  | {
      type: 'populate_missing_interiors'
      maxPerBatch?: number
      action?: 'start' | 'cancel' | 'resume' | 'run_now'
    }
  | { type: 'reset_cursor'; mode: 'reset_to_latest' | 'catch_up_edits' }
  | { type: 'sync_now' }
  | {
      type: 'set_story_clock'
      day?: number
      weekday?: string
      minutes?: number
      slot?: SpindleStoryClockSlot
      deltaMinutes?: number
    }
  | { type: 'sync_story_clock' }
  | { type: 'upsert_agenda_item'; item: SpindleAgendaItem }
  | { type: 'delete_agenda_item'; id: string }
  | { type: 'toggle_agenda_item'; id: string; status: SpindleAgendaStatusValue }
  | { type: 'apply_schedule_auto'; ids?: string[] }
  | { type: 'dismiss_schedule_auto'; ids?: string[] }
  | { type: 'undo_schedule_auto'; ids: string[] }
  | {
      /** Preview explicit plans from recent chat without mutating the agenda. */
      type: 'pull_schedule'
      windowMessages?: number
      expectedRevision?: number
      /** Also read attached LumiBooks summary/codex entries (read-only). */
      includeLumibooks?: boolean
    }
  | {
    type: 'apply_pulled_agenda'
    items: SpindleAgendaItem[]
    expectedRevision?: number
    pullDiagnostics?: SpindlePullDiagnostics
  }

export interface SpindleMapHostResult {
  ok: boolean
  message?: string
  line?: string
  interiorQueued?: boolean
  locationId?: string
  error?: string
  revision?: number
  /** Present for a successful schedule preview (never auto-applied). */
  schedulePull?: SpindleSchedulePullResult
}

export interface SpindleMapHostApi {
  version: 1
  getStatus(): SpindleMapHostStatus
  command(command: SpindleMapHostCommand): Promise<SpindleMapHostResult>
  subscribe(listener: (status: SpindleMapHostStatus) => void): () => void
  onGoHere(
    listener: (request: {
      locationId: string
      name: string
      line: string
      interiorQueued: boolean
      /** Anchor clicks prefill an action; they never send a message. */
      action?: 'move' | 'interact'
      targetLabel?: string
    }) => void,
  ): () => void
}

const BRIDGE_PROPERTY = '__spindleMap'
const BRIDGE_VERSION = 1

type BridgeCarrier = HTMLElement & { [BRIDGE_PROPERTY]?: unknown }

function isSpindleMapHostApi(value: unknown): value is SpindleMapHostApi {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<Record<keyof SpindleMapHostApi, unknown>>
  return (
    candidate.version === BRIDGE_VERSION &&
    typeof candidate.command === 'function' &&
    typeof candidate.getStatus === 'function' &&
    typeof candidate.subscribe === 'function' &&
    typeof candidate.onGoHere === 'function'
  )
}

/**
 * Read the typed bridge from an extension drawer tab root. Returns null when
 * the extension has not installed it yet (or installed an incompatible one),
 * so callers can wait or report progress instead of guessing from the DOM.
 */
export function getSpatialMapApi(root: HTMLElement | null): SpindleMapHostApi | null {
  if (!root) return null
  const candidate = (root as BridgeCarrier)[BRIDGE_PROPERTY]
  return isSpindleMapHostApi(candidate) ? candidate : null
}
