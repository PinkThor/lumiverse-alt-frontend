import { Fragment } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { createPortal } from 'preact/compat'
import { api_ } from '../api/app'
import { HttpError, errText } from '../lib/http'
import { GUIDANCE_ENTRIES } from '../lib/promptBehavior'
import type { BreakdownEntry, GenerationBreakdown, PromptBehavior } from '../lib/types'
import { IconX } from './Icons'
import { PromptBehaviorModal } from './PromptBehaviorModal'

interface Props {
  messageId: string
  messageIndex: number
  onClose: () => void
}

const GROUPS = [
  {
    id: 'preset',
    label: 'Preset',
    color: '#9b8ce0',
    hint: 'Preset prompt blocks, in send order',
  },
  {
    id: 'chatHistory',
    label: 'Chat history',
    color: '#E69F00',
    hint: 'The messages included as conversation history',
  },
  {
    id: 'memory',
    label: 'Memory',
    color: '#D55E00',
    hint: 'Long-term memory and databank recall',
  },
  {
    id: 'worldInfo',
    label: 'World Info',
    color: '#009E73',
    hint: 'Lorebook entries triggered for this reply',
  },
  {
    id: 'guidance',
    label: 'Guidance',
    color: '#CC79A7',
    hint: 'Nudge and turn-guiding strings from the preset',
  },
  {
    id: 'extensions',
    label: 'Notes & plugins',
    color: '#56B4E9',
    hint: "Author's notes, Spatial Map, Schedule, and plugin blocks",
  },
  {
    id: 'sidecar',
    label: 'Helper models',
    color: '#b8b86a',
    hint: 'Sidecar model calls and helper outputs',
  },
  {
    id: 'system',
    label: 'System',
    color: '#9aa4b2',
    hint: 'Separators and other system messages',
  },
] as const

type GroupId = (typeof GROUPS)[number]['id']
type Zone = 'before' | 'history' | 'after'

const SOURCE_GROUPS: Record<string, GroupId> = {
  preset: 'preset',
  chat_history: 'chatHistory',
  memory: 'memory',
  world_info: 'worldInfo',
  guidance: 'guidance',
  extension: 'extensions',
  sidecar: 'sidecar',
  system: 'system',
}

const GUIDANCE_BY_KEY: Record<string, string> = {
  continue_nudge: 'Continue Nudge',
  empty_send_nudge: 'Empty Send Nudge',
  group_nudge: 'Group Nudge',
  impersonation_prompt: 'Impersonation Prompt',
  send_if_empty: 'Send If Empty',
}

function groupMeta(id: GroupId): { label: string; color: string; hint: string } {
  const group = GROUPS.find((item) => item.id === id)
  return {
    label: group?.label ?? 'System',
    color: group?.color ?? '#9aa4b2',
    hint: group?.hint ?? '',
  }
}

function guidanceFor(entry?: BreakdownEntry) {
  if (!entry) return undefined
  if (entry.guidanceKey) {
    const name = GUIDANCE_BY_KEY[entry.guidanceKey]
    if (name && GUIDANCE_ENTRIES[name]) return GUIDANCE_ENTRIES[name]
  }
  return GUIDANCE_ENTRIES[entry.name]
}

function groupForEntry(entry: BreakdownEntry): GroupId {
  if (guidanceFor(entry)) return 'guidance'
  if (entry.sourceKey && SOURCE_GROUPS[entry.sourceKey]) return SOURCE_GROUPS[entry.sourceKey]
  switch (entry.type) {
    case 'block':
    case 'append':
      return 'preset'
    case 'chat_history':
      return 'chatHistory'
    case 'long_term_memory':
    case 'databank':
      return 'memory'
    case 'world_info':
      return 'worldInfo'
    case 'extension':
    case 'authors_note':
      return 'extensions'
    case 'sidecar':
      return 'sidecar'
    default:
      return 'system'
  }
}

interface MessagePart {
  role: string
  content: string
}

interface Segment {
  key: string
  kind: 'entry' | 'history' | 'message'
  name: string
  groupId: GroupId
  zone: Zone
  role?: string
  tokens: number
  content?: string
  entry?: BreakdownEntry
  messages?: MessagePart[]
  embedded?: boolean
  inlineHost?: string
}

interface RunRow {
  kind: 'run'
  key: string
  groupId: GroupId
  segments: Segment[]
  tokens: number
}

interface SegmentRow {
  kind: 'segment'
  key: string
  segment: Segment
  tokens: number
  groupId: GroupId
}

interface ZoneRow {
  kind: 'zone'
  key: string
  label: string
}

type Row = RunRow | SegmentRow | ZoneRow

function entrySegment(entry: BreakdownEntry, key: string, zone: Zone): Segment {
  return {
    key,
    kind: 'entry',
    name: entry.name,
    groupId: groupForEntry(entry),
    zone,
    role: entry.role,
    tokens: entry.tokens || 0,
    content: entry.content,
    entry,
  }
}

function entryMeta(segment: Segment): string {
  if (segment.kind === 'history') return `${segment.messages?.length ?? 0} messages`
  if (segment.kind === 'message') {
    return segment.role && segment.role !== 'system' ? `as ${segment.role}` : 'unmatched system message'
  }
  if (guidanceFor(segment.entry)) {
    return segment.role && segment.role !== 'system' ? `nudge · as ${segment.role}` : 'nudge'
  }
  const bits: string[] = []
  const type = segment.entry?.type
  if (type && ['separator', 'utility', 'sidecar', 'long_term_memory', 'databank'].includes(type)) {
    bits.push(type)
  }
  if (segment.role && segment.role !== 'system') bits.push(`as ${segment.role}`)
  if (segment.embedded) bits.push('appended inside a message')
  return bits.join(' · ')
}

function buildSegments(data: GenerationBreakdown): Segment[] {
  const entries = data.entries ?? []
  const messages = data.messages ?? []
  const historyTokens = data.chatHistoryTokens ?? 0

  if (messages.length === 0) {
    const segments = entries.map((entry, index) => entrySegment(entry, `e-${index}`, 'before'))
    if (!entries.some((entry) => entry.type === 'chat_history') && historyTokens > 0) {
      segments.push({
        key: 'history',
        kind: 'history',
        name: 'Chat history',
        groupId: 'chatHistory',
        zone: 'history',
        tokens: historyTokens,
        messages: [],
      })
    }
    return segments
  }

  const queues = new Map<string, number[]>()
  entries.forEach((entry, index) => {
    if (typeof entry.content !== 'string') return
    const queue = queues.get(entry.content)
    if (queue) queue.push(index)
    else queues.set(entry.content, [index])
  })

  const used = new Set<number>()
  const segments: Segment[] = []
  const messageSegment = new Map<number, string>()
  let history: Segment | null = null
  let historyTokensAssigned = false
  let seenHistory = false

  const flushHistory = () => {
    if (!history) return
    if (!historyTokensAssigned) {
      history.tokens = historyTokens
      historyTokensAssigned = true
    }
    segments.push(history)
    history = null
  }

  messages.forEach((message, index) => {
    const zone: Zone = seenHistory ? 'after' : 'before'
    const queue = queues.get(message.content)
    const entryIndex = queue && queue.length > 0 ? queue.shift()! : undefined
    if (entryIndex !== undefined) {
      flushHistory()
      used.add(entryIndex)
      const key = `e-${entryIndex}`
      segments.push(entrySegment(entries[entryIndex], key, zone))
      messageSegment.set(index, key)
      return
    }
    if (message.role === 'user' || message.role === 'assistant') {
      seenHistory = true
      messageSegment.set(index, 'history')
      if (!history) {
        history = {
          key: 'history',
          kind: 'history',
          name: 'Chat history',
          groupId: 'chatHistory',
          zone: 'history',
          tokens: historyTokens,
          messages: [],
        }
      }
      history.messages!.push({ role: message.role, content: message.content })
      return
    }
    const key = `m-${index}`
    flushHistory()
    segments.push({
      key,
      kind: 'message',
      name: 'System message',
      groupId: 'system',
      zone,
      role: message.role,
      tokens: 0,
      content: message.content,
      messages: [{ role: message.role, content: message.content }],
    })
    messageSegment.set(index, key)
  })
  flushHistory()

  entries.forEach((entry, index) => {
    if (used.has(index) || entry.type === 'chat_history') return
    let hostKey: string | undefined
    let embedded = false
    if (typeof entry.content === 'string' && entry.content.length > 0) {
      const hostIndex = messages.findIndex((message) => message.content.includes(entry.content!))
      if (hostIndex >= 0) {
        hostKey = messageSegment.get(hostIndex)
        embedded = !!hostKey
      }
    }
    const hostPosition = hostKey
      ? segments.findIndex((segment) => segment.key === hostKey)
      : -1
    const zone: Zone =
      hostPosition >= 0
        ? segments[hostPosition].zone
        : seenHistory
          ? 'after'
          : 'before'
    const segment: Segment = {
      ...entrySegment(entry, `x-${index}`, zone),
      embedded: embedded || undefined,
      inlineHost: hostKey,
    }
    if (hostPosition >= 0 && hostKey) {
      let insertAt = hostPosition + 1
      while (insertAt < segments.length && segments[insertAt].inlineHost === hostKey) {
        insertAt++
      }
      segments.splice(insertAt, 0, segment)
    } else {
      segments.push(segment)
    }
  })

  return segments
}

function buildRows(segments: Segment[], hasHistory: boolean): Row[] {
  const rows: Row[] = []
  let lastZone: Zone | null = null
  let runGroup: GroupId | null = null
  let runSegments: Segment[] = []

  const flushRun = () => {
    if (runSegments.length === 0) return
    if (runSegments.length >= 4) {
      rows.push({
        kind: 'run',
        key: `run:${runSegments[0].key}:${runSegments[runSegments.length - 1].key}`,
        groupId: runGroup!,
        segments: [...runSegments],
        tokens: runSegments.reduce((sum, segment) => sum + segment.tokens, 0),
      })
    } else {
      for (const segment of runSegments) {
        rows.push({
          kind: 'segment',
          key: segment.key,
          segment,
          tokens: segment.tokens,
          groupId: segment.groupId,
        })
      }
    }
    runGroup = null
    runSegments = []
  }

  for (const segment of segments) {
    if (hasHistory && segment.zone !== lastZone) {
      flushRun()
      const label =
        segment.zone === 'before'
          ? 'BEFORE HISTORY'
          : segment.zone === 'history'
            ? 'CHAT HISTORY'
            : 'AFTER HISTORY'
      rows.push({ kind: 'zone', key: `zone:${segment.zone}:${rows.length}`, label })
      lastZone = segment.zone
    }
    if (segment.kind === 'history') {
      flushRun()
      rows.push({
        kind: 'segment',
        key: segment.key,
        segment,
        tokens: segment.tokens,
        groupId: segment.groupId,
      })
      continue
    }
    if (runGroup === segment.groupId) {
      runSegments.push(segment)
    } else {
      flushRun()
      runGroup = segment.groupId
      runSegments = [segment]
    }
  }
  flushRun()
  return rows
}

function preferredRowKey(rows: Row[]): string | null {
  const candidates = rows.filter((row): row is RunRow | SegmentRow => row.kind !== 'zone')
  if (candidates.length === 0) return null
  const guidance = candidates.find((row) => row.groupId === 'guidance')
  if (guidance) return guidance.key
  const nonHistory = candidates.filter((row) => row.groupId !== 'chatHistory')
  const pool = nonHistory.length > 0 ? nonHistory : candidates
  return pool.reduce((best, row) => (row.tokens > best.tokens ? row : best), pool[0]).key
}

function findContainingRun(rows: Row[], key: string | null): RunRow | undefined {
  if (!key) return undefined
  return rows.find(
    (row): row is RunRow => row.kind === 'run' && row.segments.some((segment) => segment.key === key),
  )
}

export function PromptBreakdownModal({ messageId, messageIndex, onClose }: Props) {
  const [data, setData] = useState<GenerationBreakdown | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [filter, setFilter] = useState<GroupId | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editorFocus, setEditorFocus] = useState<keyof PromptBehavior | null>(null)
  const [copied, setCopied] = useState<'entry' | 'prompt' | null>(null)
  const [expandedRuns, setExpandedRuns] = useState<Set<string>>(new Set())
  const [runSort, setRunSort] = useState<'order' | 'tokens'>('order')
  const [parentRunKey, setParentRunKey] = useState<string | null>(null)
  const [mobileDetail, setMobileDetail] = useState(false)
  const [historyLimit, setHistoryLimit] = useState(15)
  const dialogRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const editorOpenRef = useRef(false)
  const rowRefs = useRef(new Map<string, HTMLElement>())
  const runEntryRefs = useRef(new Map<string, HTMLElement>())
  editorOpenRef.current = editorOpen

  const setRowRef = (key: string, element: HTMLElement | null) => {
    if (element) rowRefs.current.set(key, element)
    else rowRefs.current.delete(key)
  }

  const setRunEntryRef = (key: string, element: HTMLElement | null) => {
    if (element) runEntryRefs.current.set(key, element)
    else runEntryRefs.current.delete(key)
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setData(null)
    setSelectedKey(null)
    setFilter(null)
    setExpandedRuns(new Set())
    setRunSort('order')
    setParentRunKey(null)
    setMobileDetail(false)
    setCopied(null)
    setEditorOpen(false)
    setEditorFocus(null)
    api_
      .getBreakdown(messageId)
      .then((loaded) => {
        if (cancelled) return
        setData(loaded)
      })
      .catch((err) => {
        if (cancelled) return
        setError(
          err instanceof HttpError && err.status === 404
            ? 'No breakdown is stored for this message. It may predate the current generation pipeline.'
            : errText(err),
        )
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [messageId])

  useEffect(() => {
    returnFocusRef.current = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    const inertTargets = ['.main', '.sidebar', '.spindle-rail', '.spindle-drawer']
      .map((selector) => document.querySelector<HTMLElement>(selector))
      .filter((el): el is HTMLElement => !!el)
    for (const el of inertTargets) el.setAttribute('inert', '')
    const focusables = () => {
      if (!dialog) return [] as HTMLElement[]
      return Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null)
    }
    requestAnimationFrame(() => {
      const first = focusables()[0]
      ;(first ?? dialog)?.focus()
    })
    const onKey = (event: KeyboardEvent) => {
      if (editorOpenRef.current) return
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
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

  const segments = useMemo(() => (data ? buildSegments(data) : []), [data])
  const hasHistory = useMemo(() => segments.some((segment) => segment.kind === 'history'), [segments])
  const allRows = useMemo(() => buildRows(segments, hasHistory), [segments, hasHistory])
  const visibleSegments = useMemo(
    () => (filter ? segments.filter((segment) => segment.groupId === filter) : segments),
    [segments, filter],
  )
  const rows = useMemo(
    () => (filter ? buildRows(visibleSegments, hasHistory) : allRows),
    [filter, visibleSegments, hasHistory, allRows],
  )
  const visiblePartsCount = visibleSegments.length

  useEffect(() => {
    if (!data) return
    setSelectedKey(preferredRowKey(allRows))
    setParentRunKey(null)
    setExpandedRuns(new Set())
    setRunSort('order')
    setMobileDetail(false)
  }, [data])

  useEffect(() => {
    setHistoryLimit(15)
  }, [selectedKey])

  const totals = useMemo(() => {
    if (!data) return [] as Array<(typeof GROUPS)[number] & { tokens: number }>
    const sums: Record<GroupId, number> = {
      preset: 0,
      chatHistory: 0,
      memory: 0,
      worldInfo: 0,
      guidance: 0,
      extensions: 0,
      sidecar: 0,
      system: 0,
    }
    let hasHistoryEntry = false
    for (const entry of data.entries ?? []) {
      if (entry.type === 'chat_history') hasHistoryEntry = true
      sums[groupForEntry(entry)] += entry.tokens || 0
    }
    if (!hasHistoryEntry && (data.chatHistoryTokens ?? 0) > 0) {
      sums.chatHistory += data.chatHistoryTokens!
    }
    return GROUPS.map((group) => ({ ...group, tokens: sums[group.id] })).filter(
      (group) => group.tokens > 0,
    )
  }, [data])

  const totalTokens = data?.totalTokens ?? totals.reduce((sum, group) => sum + group.tokens, 0)
  const maxContext = data?.maxContext && data.maxContext > 0 ? data.maxContext : 0
  const usedPercent = maxContext ? Math.round((totalTokens / maxContext) * 100) : null
  const remaining = maxContext ? maxContext - totalTokens : 0
  const groupTokenSum = totals.reduce((sum, group) => sum + group.tokens, 0)
  const barWidth = maxContext ? Math.min(100, (totalTokens / maxContext) * 100) : 100

  const directRow = rows.find((row) => row.kind !== 'zone' && row.key === selectedKey)
  let selectedRun: RunRow | null = null
  let selectedSegment: Segment | null = null
  if (directRow?.kind === 'run') selectedRun = directRow
  else if (directRow?.kind === 'segment') selectedSegment = directRow.segment
  else if (selectedKey) selectedSegment = segments.find((segment) => segment.key === selectedKey) ?? null

  const selectedGuidance = guidanceFor(selectedSegment?.entry)
  const runList = selectedRun
    ? runSort === 'tokens'
      ? selectedRun.segments.slice().sort((a, b) => b.tokens - a.tokens)
      : selectedRun.segments
    : []
  const runHasSelectedEntry = runList.some((segment) => segment.key === selectedKey)

  const focusKeys = useMemo(() => {
    const keys: string[] = []
    for (const row of rows) {
      if (row.kind === 'zone') continue
      keys.push(row.key)
      if (row.kind === 'run' && expandedRuns.has(row.key)) {
        for (const segment of row.segments) keys.push(segment.key)
      }
    }
    return keys
  }, [rows, expandedRuns])

  const activeFocusKey = useMemo(() => {
    if (selectedKey && focusKeys.includes(selectedKey)) return selectedKey
    const run = findContainingRun(rows, selectedKey)
    if (run && focusKeys.includes(run.key)) return run.key
    return focusKeys[0] ?? null
  }, [focusKeys, rows, selectedKey])

  useEffect(() => {
    if (!selectedKey) return
    const direct = rowRefs.current.get(selectedKey)
    const run = findContainingRun(rows, selectedKey)
    const target = direct ?? (run ? rowRefs.current.get(run.key) : undefined)
    target?.scrollIntoView({ block: 'nearest' })
  }, [selectedKey, filter, rows])

  function applyFilter(next: GroupId | null) {
    setFilter(next)
    const nextSegments = next
      ? segments.filter((segment) => segment.groupId === next)
      : segments
    const nextRows = buildRows(nextSegments, hasHistory)
    const stillVisible = nextRows.some(
      (row) =>
        row.kind !== 'zone' &&
        (row.key === selectedKey ||
          (row.kind === 'run' && row.segments.some((segment) => segment.key === selectedKey))),
    )
    if (!stillVisible) {
      setSelectedKey(preferredRowKey(nextRows))
      setParentRunKey(null)
    }
    setExpandedRuns(new Set())
    setMobileDetail(false)
    setCopied(null)
  }

  function selectRow(row: Row) {
    if (row.kind === 'zone') return
    setSelectedKey(row.key)
    setParentRunKey(null)
    setCopied(null)
    setRunSort('order')
    setMobileDetail(true)
  }

  function selectSegmentFromStream(segment: Segment) {
    setSelectedKey(segment.key)
    setParentRunKey(null)
    setCopied(null)
    setRunSort('order')
    setMobileDetail(true)
  }

  function openRunEntry(segment: Segment, runKey: string) {
    setSelectedKey(segment.key)
    setParentRunKey(runKey)
    setCopied(null)
    setMobileDetail(true)
  }

  function navigateBack() {
    if (parentRunKey) {
      setSelectedKey(parentRunKey)
      setParentRunKey(null)
      setCopied(null)
      return
    }
    setMobileDetail(false)
  }

  function toggleRunExpanded(key: string) {
    setExpandedRuns((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function onStreamKeyDown(event: KeyboardEvent) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    if (focusKeys.length === 0) return
    const base = activeFocusKey
    let index = base ? focusKeys.indexOf(base) : 0
    if (index < 0) index = 0
    let nextIndex = index
    if (event.key === 'ArrowDown') nextIndex = Math.min(focusKeys.length - 1, index + 1)
    else if (event.key === 'ArrowUp') nextIndex = Math.max(0, index - 1)
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = focusKeys.length - 1
    const nextKey = focusKeys[nextIndex]
    event.preventDefault()
    if (nextKey === base) return
    setSelectedKey(nextKey)
    setParentRunKey(null)
    setCopied(null)
    setRunSort('order')
    setMobileDetail(true)
    requestAnimationFrame(() => rowRefs.current.get(nextKey)?.focus())
  }

  function onRunListKeyDown(event: KeyboardEvent) {
    if (!selectedRun) return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    if (runList.length === 0) return
    let index = runList.findIndex((segment) => segment.key === selectedKey)
    if (index < 0) index = 0
    let nextIndex = index
    if (event.key === 'ArrowDown') nextIndex = Math.min(runList.length - 1, index + 1)
    else if (event.key === 'ArrowUp') nextIndex = Math.max(0, index - 1)
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = runList.length - 1
    event.preventDefault()
    const next = runList[nextIndex]
    if (!next || next.key === selectedKey) return
    openRunEntry(next, selectedRun.key)
    requestAnimationFrame(() => runEntryRefs.current.get(next.key)?.focus())
  }

  async function copySelected() {
    if (!selectedSegment) return
    const text =
      selectedSegment.kind === 'history'
        ? selectedSegment.messages
            ?.map((message) => `[${message.role}]\n${message.content}`)
            .join('\n\n')
        : selectedSegment.entry?.content ?? selectedSegment.content
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied('entry')
      setTimeout(() => setCopied((value) => (value === 'entry' ? null : value)), 1200)
    } catch {
      /* ignore */
    }
  }

  async function copyPrompt() {
    if (!data) return
    const text = data.messages?.length
      ? data.messages.map((message) => `[${message.role}]\n${message.content}`).join('\n\n')
      : (data.entries ?? [])
          .filter((entry) => entry.content)
          .map((entry) => `[${entry.name}]\n${entry.content}`)
          .join('\n\n')
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied('prompt')
      setTimeout(() => setCopied((value) => (value === 'prompt' ? null : value)), 1200)
    } catch {
      /* ignore */
    }
  }

  const historyMessages = selectedSegment?.kind === 'history' ? selectedSegment.messages ?? [] : []
  const historyChars = historyMessages.reduce((sum, message) => sum + message.content.length, 0)
  const historyReversed = historyMessages.slice().reverse()
  const historyVisible = historyReversed.slice(0, historyLimit)
  const historyRemaining = Math.max(0, historyReversed.length - historyVisible.length)
  const historyTokens = selectedSegment?.tokens ?? 0

  function renderDot(groupId: GroupId) {
    return (
      <span
        class="breakdown-dot"
        style={{ background: groupMeta(groupId).color }}
        aria-hidden="true"
      />
    )
  }

  function renderSegmentRow(segment: Segment) {
    const active = selectedKey === segment.key
    const meta = entryMeta(segment)
    return (
      <button
        type="button"
        key={segment.key}
        role="option"
        aria-selected={active}
        tabIndex={activeFocusKey === segment.key ? 0 : -1}
        ref={(el) => setRowRef(segment.key, el as HTMLElement | null)}
        class={`breakdown-entry${active ? ' active' : ''}`}
        onClick={() => selectSegmentFromStream(segment)}
        title={segment.name}
      >
        {renderDot(segment.groupId)}
        <span class="breakdown-entry-main">
          <span class="breakdown-entry-name">{segment.name}</span>
          {meta && <span class="breakdown-entry-meta">{meta}</span>}
        </span>
        <span class="breakdown-entry-tokens">{segment.tokens.toLocaleString()}t</span>
      </button>
    )
  }

  let inspectorEyebrow = ''
  if (selectedSegment) {
    const group = groupMeta(selectedSegment.groupId).label
    if (group !== selectedSegment.name) inspectorEyebrow = group
  }

  const segmentMeta = selectedSegment
    ? [
        entryMeta(selectedSegment),
        selectedSegment.kind === 'history' ? 'newest first' : '',
        `${selectedSegment.tokens.toLocaleString()}t`,
      ]
        .filter(Boolean)
        .join(' · ')
    : ''

  const copyButtonLabel =
    copied === 'entry'
      ? 'Copied'
      : selectedSegment?.kind === 'history'
        ? `Copy ${historyMessages.length} msgs (oldest→newest)`
        : 'Copy'

  const modal = (
    <div
      class="modal-backdrop breakdown-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        class="modal-card breakdown-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="breakdown-title"
        ref={dialogRef}
        tabIndex={-1}
      >
        <header class="modal-head">
          <div class="breakdown-heading">
            <h2 id="breakdown-title">Prompt breakdown</h2>
            <span class="breakdown-sub">
              Message #{messageIndex}
              {data?.presetName ? ` · ${data.presetName}` : ''}
              {data?.provider || data?.model
                ? ` · Model: ${[data.provider, data.model].filter(Boolean).join(' / ')}`
                : ''}
              {data?.tokenizer_name ? ` · Tokenizer: ${data.tokenizer_name}` : ''}
            </span>
          </div>
          <div class="breakdown-head-actions">
            {!loading && data && (
              <button
                type="button"
                class="btn small"
                disabled={!data.presetId}
                title={
                  data.presetId
                    ? "Edit this preset's nudges, separators, and send-if-empty strings"
                    : 'Preset link unavailable — this breakdown is read-only'
                }
                onClick={() => {
                  if (!data.presetId) return
                  setEditorFocus(null)
                  setEditorOpen(true)
                }}
              >
                Prompt behavior…
              </button>
            )}
            {!loading && data && (data.messages?.length || data.entries?.length) ? (
              <button type="button" class="btn small" onClick={() => void copyPrompt()}>
                {copied === 'prompt' ? 'Copied' : 'Copy prompt'}
              </button>
            ) : null}
            <button class="icon-btn" onClick={onClose} aria-label="Close prompt breakdown">
              <IconX size={18} />
            </button>
          </div>
        </header>
        <div class="modal-body breakdown-body">
          {loading && <div class="muted-note">Loading breakdown…</div>}
          {!loading && error && (
            <div class="breakdown-error" role="alert">
              {error}
            </div>
          )}
          {!loading && data && (
            <>
              <div class="breakdown-summary">
                <div class="breakdown-total-row">
                  <div class="breakdown-total">
                    <span class="breakdown-total-label">Total tokens</span>
                    <span class="breakdown-total-value">{totalTokens.toLocaleString()}</span>
                    {maxContext > 0 && (
                      <span class={`breakdown-total-detail${remaining < 0 ? ' over' : ''}`}>
                        / {maxContext.toLocaleString()} ({usedPercent}%)
                      </span>
                    )}
                  </div>
                  {maxContext > 0 && (
                    <span class={`breakdown-headroom${remaining < 0 ? ' over' : ''}`}>
                      {remaining >= 0
                        ? `${remaining.toLocaleString()} left`
                        : `${Math.abs(remaining).toLocaleString()} over budget`}
                    </span>
                  )}
                </div>
                {totals.length > 0 && (
                  <div
                    class="breakdown-budget-track"
                    role="img"
                    aria-label={`Token use by source: ${totals
                      .map((group) => `${group.label} ${group.tokens.toLocaleString()}`)
                      .join(', ')}`}
                  >
                    {totals.map((group) => (
                      <span
                        key={group.id}
                        class="breakdown-budget-seg"
                        title={`${group.label}: ${group.tokens.toLocaleString()} tokens`}
                        style={{
                          width: `${groupTokenSum > 0 ? (group.tokens / groupTokenSum) * barWidth : 0}%`,
                          background: group.color,
                        }}
                      />
                    ))}
                  </div>
                )}
                {totals.length > 0 && (
                  <div class="breakdown-legend" role="group" aria-label="Filter prompt parts by source">
                    {totals.map((group) => {
                      const active = filter === group.id
                      return (
                        <button
                          type="button"
                          key={group.id}
                          class={`breakdown-legend-item${active ? ' active' : ''}`}
                          aria-pressed={active}
                          title={`${group.label} — ${group.hint}. Click to filter this message.`}
                          onClick={() => applyFilter(active ? null : group.id)}
                          style={
                            active
                              ? {
                                  background: `color-mix(in srgb, ${group.color} 18%, transparent)`,
                                  borderColor: `color-mix(in srgb, ${group.color} 55%, var(--border))`,
                                }
                              : undefined
                          }
                        >
                          {renderDot(group.id)}
                          <span class="breakdown-legend-name">{group.label}</span>
                          <span class="breakdown-legend-tokens">
                            {group.tokens.toLocaleString()}t
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
              <div class={`breakdown-layout${mobileDetail ? ' show-detail' : ''}`}>
                <div class="breakdown-stream-pane">
                  <div class="breakdown-stream-head">
                    <span class="breakdown-stream-title">What the model sees</span>
                    <span class="breakdown-stream-count">
                      {visiblePartsCount} {visiblePartsCount === 1 ? 'part' : 'parts'}
                      {filter && (
                        <button
                          type="button"
                          class="breakdown-clear-filter"
                          onClick={() => applyFilter(null)}
                        >
                          Clear filter
                        </button>
                      )}
                    </span>
                  </div>
                  <div
                    class="breakdown-stream"
                    role="listbox"
                    aria-label="Prompt parts in send order"
                    tabIndex={-1}
                    onKeyDown={onStreamKeyDown}
                  >
                    {rows.length === 0 ? (
                      <div class="breakdown-empty">Nothing matches this source.</div>
                    ) : (
                      rows.map((row) => {
                        if (row.kind === 'zone') {
                          return (
                            <div class="breakdown-zone" role="presentation" key={row.key}>
                              <span>{row.label}</span>
                            </div>
                          )
                        }
                        if (row.kind === 'segment') return renderSegmentRow(row.segment)
                        const expanded = expandedRuns.has(row.key)
                        const active =
                          selectedKey === row.key ||
                          (!expanded && row.segments.some((segment) => segment.key === selectedKey))
                        const unit = row.groupId === 'preset' ? 'blocks' : 'entries'
                        return (
                          <Fragment key={row.key}>
                            <button
                              type="button"
                              role="option"
                              aria-selected={active}
                              tabIndex={activeFocusKey === row.key ? 0 : -1}
                              ref={(el) => setRowRef(row.key, el as HTMLElement | null)}
                              class={`breakdown-entry breakdown-run-row${active ? ' active' : ''}`}
                              onClick={() => selectRow(row)}
                              title={`${groupMeta(row.groupId).label} — ${row.segments.length} ${unit}. Select for a flat list.`}
                            >
                              {renderDot(row.groupId)}
                              <span class="breakdown-entry-main">
                                <span class="breakdown-entry-name">
                                  {groupMeta(row.groupId).label}
                                </span>
                                <span class="breakdown-entry-meta">
                                  {row.segments.length} {unit}
                                  {expanded ? ' · expanded' : ''}
                                </span>
                              </span>
                              <span class="breakdown-entry-tokens">
                                {row.tokens.toLocaleString()}t
                              </span>
                            </button>
                            {expanded &&
                              row.segments.map((segment) => renderSegmentRow(segment))}
                          </Fragment>
                        )
                      })
                    )}
                  </div>
                </div>
                <div class="breakdown-inspector">
                  {selectedSegment || selectedRun ? (
                    <>
                      <button
                        type="button"
                        class="btn small breakdown-back"
                        onClick={navigateBack}
                      >
                        {parentRunKey ? '← Back' : '← Stream'}
                      </button>
                      <div class="breakdown-inspector-head">
                        <div>
                          {inspectorEyebrow && (
                            <div class="breakdown-inspector-group">{inspectorEyebrow}</div>
                          )}
                          <div class="breakdown-inspector-name">
                            {selectedRun
                              ? `${groupMeta(selectedRun.groupId).label} · ${selectedRun.segments.length} ${
                                  selectedRun.groupId === 'preset' ? 'blocks' : 'entries'
                                }`
                              : selectedSegment?.name}
                          </div>
                          <div class="breakdown-inspector-meta">
                            {selectedRun
                              ? `${selectedRun.tokens.toLocaleString()}t`
                              : segmentMeta}
                          </div>
                        </div>
                        {selectedSegment &&
                          (selectedSegment.entry?.content ||
                            selectedSegment.content ||
                            (selectedSegment.messages?.length ?? 0) > 0) && (
                            <button
                              type="button"
                              class="btn small"
                              onClick={() => void copySelected()}
                            >
                              {copyButtonLabel}
                            </button>
                          )}
                      </div>
                      {selectedRun && (
                        <>
                          <div class="breakdown-run-tools">
                            <button
                              type="button"
                              class={`btn small${expandedRuns.has(selectedRun.key) ? ' active' : ''}`}
                              aria-pressed={expandedRuns.has(selectedRun.key)}
                              onClick={() => toggleRunExpanded(selectedRun.key)}
                            >
                              {expandedRuns.has(selectedRun.key) ? 'Collapse inline' : 'Expand inline'}
                            </button>
                            <button
                              type="button"
                              class={`btn small${runSort === 'tokens' ? ' active' : ''}`}
                              aria-pressed={runSort === 'tokens'}
                              onClick={() => setRunSort(runSort === 'tokens' ? 'order' : 'tokens')}
                            >
                              Largest first
                            </button>
                          </div>
                          <div
                            class="breakdown-run-list"
                            role="listbox"
                            aria-label="Entries in this source"
                            onKeyDown={onRunListKeyDown}
                          >
                            {runList.map((segment, index) => {
                              const active = selectedKey === segment.key
                              const tabbable = active || (!runHasSelectedEntry && index === 0)
                              const meta = entryMeta(segment)
                              return (
                                <button
                                  type="button"
                                  key={segment.key}
                                  role="option"
                                  aria-selected={active}
                                  tabIndex={tabbable ? 0 : -1}
                                  ref={(el) => setRunEntryRef(segment.key, el as HTMLElement | null)}
                                  class={`breakdown-run-entry${active ? ' active' : ''}`}
                                  onClick={() => openRunEntry(segment, selectedRun!.key)}
                                >
                                  {renderDot(segment.groupId)}
                                  <span class="breakdown-run-entry-main">
                                    <span class="breakdown-run-entry-name">{segment.name}</span>
                                    {meta && (
                                      <span class="breakdown-run-entry-meta">{meta}</span>
                                    )}
                                  </span>
                                  <span class="breakdown-run-entry-tokens">
                                    {segment.tokens.toLocaleString()}t
                                  </span>
                                </button>
                              )
                            })}
                          </div>
                        </>
                      )}
                      {selectedGuidance && selectedSegment && (
                        <div class="breakdown-guidance">
                          <div class="breakdown-guidance-note">
                            <strong>Fired for this reply.</strong> {selectedGuidance.trigger}
                            {data.presetId
                              ? ` From “${selectedSegment.name}” in “${
                                  data.presetName ?? 'this preset'
                                }”. Saving edits applies to future replies only — this reply is already sent.`
                              : ' Preset link unavailable — read-only.'}
                          </div>
                          {data.presetId && (
                            <button
                              type="button"
                              class="btn small"
                              onClick={() => {
                                setEditorFocus(selectedGuidance.key)
                                setEditorOpen(true)
                              }}
                            >
                              Edit in Prompt behavior…
                            </button>
                          )}
                        </div>
                      )}
                      {selectedRun ? null : selectedSegment?.kind === 'history' ? (
                        <>
                          <div class="breakdown-history-note">
                            {historyMessages.length} sent for #{messageIndex} · older or hidden
                            messages excluded · raw text, tags shown as sent.
                          </div>
                          {(selectedSegment.messages?.length ?? 0) > 0 ? (
                            <>
                              <div class="breakdown-history">
                                {historyVisible.map((message, index) => {
                                  const isNewest = index === 0
                                  const isOldest = index === historyReversed.length - 1
                                  const estimate =
                                    historyChars > 0
                                      ? Math.max(
                                          1,
                                          Math.round(
                                            (message.content.length / historyChars) * historyTokens,
                                          ),
                                        )
                                      : 0
                                  return (
                                    <div class="breakdown-history-msg" key={index}>
                                      <div class="breakdown-history-msg-head">
                                        <span class={`breakdown-role ${message.role}`}>
                                          {message.role}
                                        </span>
                                        {isNewest && (
                                          <span class="breakdown-msg-badge">Latest sent</span>
                                        )}
                                        {isOldest && (
                                          <span class="breakdown-msg-badge">Oldest sent</span>
                                        )}
                                        <span class="breakdown-msg-est">~{estimate}t est.</span>
                                      </div>
                                      <pre class="breakdown-content">{message.content}</pre>
                                    </div>
                                  )
                                })}
                              </div>
                              {historyRemaining > 0 && (
                                <button
                                  type="button"
                                  class="btn small breakdown-show-older"
                                  onClick={() =>
                                    setHistoryLimit((limit) => limit + historyRemaining)
                                  }
                                >
                                  Show {historyRemaining} older messages
                                </button>
                              )}
                            </>
                          ) : (
                            <div class="breakdown-no-content">
                              The breakdown recorded the history token count, but no message text.
                            </div>
                          )}
                        </>
                      ) : selectedSegment?.entry?.content ? (
                        <pre class="breakdown-content">{selectedSegment.entry.content}</pre>
                      ) : selectedSegment?.content ? (
                        <pre class="breakdown-content">{selectedSegment.content}</pre>
                      ) : (
                        <div class="breakdown-no-content">
                          This entry has token counts only; no text is stored.
                        </div>
                      )}
                    </>
                  ) : (
                    <div class="breakdown-empty">Select a part to inspect its content.</div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      {editorOpen && data?.presetId && (
        <PromptBehaviorModal
          presetId={data.presetId}
          focusField={editorFocus}
          onClose={() => {
            setEditorOpen(false)
            setEditorFocus(null)
          }}
        />
      )}
    </div>
  )

  return createPortal(modal, document.body)
}
