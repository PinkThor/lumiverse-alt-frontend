import type {
  SpindleAgendaRecurrence,
  SpindleAgendaItem,
  SpindleAgendaSlot,
  SpindleStoryClock,
  SpindleStoryClockSlot,
} from '../spindle/spatialMapApi'

export const STORY_SLOTS: readonly SpindleStoryClockSlot[] = [
  'morning',
  'afternoon',
  'evening',
  'night',
]

export const AGENDA_SLOTS: readonly SpindleAgendaSlot[] = [
  'morning',
  'afternoon',
  'evening',
  'night',
  'tomorrow',
]

export const SLOT_MINUTES: Record<SpindleAgendaSlot, number> = {
  morning: 8 * 60,
  afternoon: 14 * 60,
  evening: 18 * 60,
  night: 22 * 60,
  tomorrow: 8 * 60,
}

const DEFAULT_DURATION = 30

export interface FrontendAgendaStatus {
  kind: 'now' | 'upcoming' | 'overdue' | 'slot' | 'done'
  label: string
}

export function clampMinutes(value: number): number {
  if (!Number.isFinite(value)) return 0
  const rounded = Math.floor(value)
  return ((rounded % 1440) + 1440) % 1440
}

export function formatClockTime(minutes: number): string {
  const normalized = clampMinutes(minutes)
  const hours = Math.floor(normalized / 60)
  const mins = normalized % 60
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

export function slotLabel(slot: SpindleAgendaSlot): string {
  switch (slot) {
    case 'morning':
      return 'Morning'
    case 'afternoon':
      return 'Afternoon'
    case 'evening':
      return 'Evening'
    case 'night':
      return 'Night'
    case 'tomorrow':
      return 'Tomorrow'
  }
}

export function inferSlot(minutes: number): SpindleStoryClockSlot {
  const hour = Math.floor(clampMinutes(minutes) / 60)
  if (hour >= 5 && hour < 12) return 'morning'
  if (hour >= 12 && hour < 17) return 'afternoon'
  if (hour >= 17 && hour < 21) return 'evening'
  return 'night'
}

export function formatStoryClockPill(clock: SpindleStoryClock | null): string {
  if (!clock) return 'Set story time'
  const parts = [`Day ${clock.day}`]
  if (clock.weekday) parts.push(clock.weekday)
  parts.push(formatClockTime(clock.minutes))
  return parts.join(' · ')
}

export function storyClockSlot(clock: SpindleStoryClock | null): SpindleStoryClockSlot | null {
  if (!clock) return null
  return clock.slot ?? inferSlot(clock.minutes)
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
}

export function formatAgendaRecurrence(recurrence: SpindleAgendaRecurrence): string {
  if (recurrence.label) return recurrence.label
  if (recurrence.frequency === 'daily') {
    return recurrence.slot ? `Every ${recurrence.slot}` : 'Daily'
  }
  const weekdays = recurrence.weekdays ?? []
  if (weekdays.length === 5 && weekdays.every((day, index) => day === index + 1)) {
    return 'Every weekday'
  }
  if (weekdays.length > 0) {
    return `Every ${weekdays.map((day) => WEEKDAYS[day]).join('/')}`
  }
  return 'Weekly'
}

export function agendaRecurrenceNextOffset(
  item: SpindleAgendaItem,
  clock: SpindleStoryClock | null,
): number {
  if (!item.recurrence || !clock) return 0
  const now = clampMinutes(clock.minutes)
  const time = item.timeMinutes
  const duration = Math.max(0, item.durationMinutes ?? DEFAULT_DURATION)
  const activeToday = time !== undefined && time <= now && now < time + duration
  if (item.recurrence.frequency === 'daily') {
    if (time === undefined || activeToday || time > now) return 0
    return 1
  }
  const current = clock.weekday ? WEEKDAY_INDEX[clock.weekday.toLowerCase()] : undefined
  const weekdays =
    item.recurrence.weekdays && item.recurrence.weekdays.length > 0
      ? item.recurrence.weekdays
      : current !== undefined
        ? [current]
        : []
  if (weekdays.length === 0 || current === undefined) {
    if (time !== undefined && !activeToday && time <= now) return 7
    return 0
  }
  let best = Number.MAX_SAFE_INTEGER
  for (const day of weekdays) {
    let offset = (day - current + 7) % 7
    if (offset === 0 && time !== undefined && !activeToday && time <= now) offset = 7
    if (offset < best) best = offset
  }
  return best === Number.MAX_SAFE_INTEGER ? 0 : best
}

export function isAgendaItemExpired(
  item: SpindleAgendaItem,
  clock: SpindleStoryClock | null,
): boolean {
  return Boolean(
    clock &&
      !item.recurrence &&
      item.source === 'pulled' &&
      item.storyDay !== undefined &&
      item.storyDay < clock.day,
  )
}

export function agendaItemDayOffset(
  item: SpindleAgendaItem,
  clock: SpindleStoryClock | null,
): number {
  if (clock && item.recurrence) return agendaRecurrenceNextOffset(item, clock)
  if (clock && item.storyDay !== undefined) return item.storyDay - clock.day
  return item.dayOffset ?? (item.slot === 'tomorrow' ? 1 : 0)
}

export function agendaItemStatus(
  item: SpindleAgendaItem,
  clock: SpindleStoryClock | null,
): FrontendAgendaStatus {
  if (item.status === 'done') return { kind: 'done', label: 'Done' }
  if (isAgendaItemExpired(item, clock)) return { kind: 'done', label: 'Past' }
  if (item.recurrence) {
    const recurrenceLabel = formatAgendaRecurrence(item.recurrence)
    if (!clock) {
      return {
        kind: 'slot',
        label:
          item.timeMinutes !== undefined
            ? `${recurrenceLabel} · ${formatClockTime(item.timeMinutes)}`
            : recurrenceLabel,
      }
    }
    if (item.timeMinutes === undefined) {
      if (item.slot !== 'tomorrow' && recurrenceLabel.toLowerCase().includes(item.slot)) {
        return { kind: 'slot', label: recurrenceLabel }
      }
      return { kind: 'slot', label: `${recurrenceLabel} · ${slotLabel(item.slot)}` }
    }
    const dayOffset = agendaRecurrenceNextOffset(item, clock)
    const now = clampMinutes(clock.minutes)
    const start = dayOffset * 1440 + clampMinutes(item.timeMinutes)
    const duration = Math.max(0, item.durationMinutes ?? DEFAULT_DURATION)
    const end = start + duration
    if (start <= now && now < end) {
      const minutesLeft = Math.ceil(end - now)
      return {
        kind: 'now',
        label: `${recurrenceLabel} · NOW · ${minutesLeft}m left`,
      }
    }
    if (start > now) {
      const minutesUntilStart = start - now
      if (dayOffset === 1) {
        return {
          kind: 'upcoming',
          label: `${recurrenceLabel} · tomorrow ${formatClockTime(item.timeMinutes)}`,
        }
      }
      if (dayOffset > 1) {
        const days = Math.floor(minutesUntilStart / 1440)
        const hours = Math.floor((minutesUntilStart % 1440) / 60)
        return {
          kind: 'upcoming',
          label: `${recurrenceLabel} · in ${days}d ${hours}h`,
        }
      }
      if (minutesUntilStart < 60) {
        return {
          kind: 'upcoming',
          label: `${recurrenceLabel} · in ${minutesUntilStart}m`,
        }
      }
      return {
        kind: 'upcoming',
        label: `${recurrenceLabel} · in ${Math.floor(minutesUntilStart / 60)}h ${minutesUntilStart % 60}m`,
      }
    }
    return { kind: 'slot', label: `${recurrenceLabel} · ${formatClockTime(item.timeMinutes)}` }
  }
  if (!clock || item.timeMinutes === undefined) {
    return { kind: 'slot', label: slotLabel(item.slot) }
  }
  const dayOffset = agendaItemDayOffset(item, clock)
  const now = clampMinutes(clock.minutes)
  const start = dayOffset * 1440 + clampMinutes(item.timeMinutes)
  const duration = Math.max(0, item.durationMinutes ?? DEFAULT_DURATION)
  const end = start + duration
  if (start <= now && now < end) {
    const minutesLeft = Math.ceil(end - now)
    return { kind: 'now', label: `NOW · ${minutesLeft}m left` }
  }
  if (start > now) {
    const diff = start - now
    if (dayOffset === 1) {
      return { kind: 'upcoming', label: `tomorrow ${formatClockTime(item.timeMinutes)}` }
    }
    if (dayOffset > 1) {
      const days = Math.floor(diff / 1440)
      const hours = Math.floor((diff % 1440) / 60)
      return { kind: 'upcoming', label: `in ${days}d ${hours}h` }
    }
    if (diff < 60) return { kind: 'upcoming', label: `in ${diff}m` }
    return {
      kind: 'upcoming',
      label: `in ${Math.floor(diff / 60)}h ${diff % 60}m`,
    }
  }
  return {
    kind: 'overdue',
    label: `OVERDUE by ${Math.max(0, Math.floor(now - end))}m`,
  }
}

export function needsInvent(item: SpindleAgendaItem): boolean {
  return Boolean(item.locationLabel && !item.locationId)
}

export function agendaBadgeCount(
  items: readonly SpindleAgendaItem[],
  clock: SpindleStoryClock | null,
): number {
  return items.filter((item) => {
    if (item.status === 'done') return false
    if (isAgendaItemExpired(item, clock)) return false
    const status = agendaItemStatus(item, clock)
    return needsInvent(item) || status.kind === 'now' || status.kind === 'overdue'
  }).length
}

export interface AgendaGroups {
  now: SpindleAgendaItem[]
  today: SpindleAgendaItem[]
  horizon: SpindleAgendaItem[]
  done: SpindleAgendaItem[]
}

function startKey(
  item: SpindleAgendaItem,
  clock: SpindleStoryClock | null,
): number {
  if (item.timeMinutes === undefined) return Number.MAX_SAFE_INTEGER
  const dayOffset = agendaItemDayOffset(item, clock)
  return dayOffset * 1440 + item.timeMinutes
}

export function groupAgendaItems(
  items: readonly SpindleAgendaItem[],
  clock: SpindleStoryClock | null,
): AgendaGroups {
  const groups: AgendaGroups = { now: [], today: [], horizon: [], done: [] }
  for (const item of items) {
    if (item.status === 'done' || isAgendaItemExpired(item, clock)) {
      groups.done.push(item)
      continue
    }
    const status = agendaItemStatus(item, clock)
    const offset = agendaItemDayOffset(item, clock)
    if (status.kind === 'now' || status.kind === 'overdue' || item.status === 'now') {
      groups.now.push(item)
    } else if (offset > 0 || item.slot === 'tomorrow') {
      groups.horizon.push(item)
    } else {
      groups.today.push(item)
    }
  }
  const byStart = (a: SpindleAgendaItem, b: SpindleAgendaItem) => {
    const diff = startKey(a, clock) - startKey(b, clock)
    if (diff !== 0) return diff
    return a.title.localeCompare(b.title)
  }
  groups.now.sort(byStart)
  groups.today.sort(byStart)
  groups.horizon.sort(byStart)
  groups.done.sort(byStart)
  return groups
}

export function parseTimeInput(value: string): number | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const match = trimmed.match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return undefined
  const hours = Number(match[1])
  const mins = Number(match[2])
  if (hours > 23 || mins > 59) return undefined
  return hours * 60 + mins
}
