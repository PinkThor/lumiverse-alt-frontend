import type { RegexScript } from './types'

const SCOPE_ORDER: Record<string, number> = { global: 0, character: 1, chat: 2 }
const JS_FLAGS = new Set(['d', 'g', 'i', 'm', 's', 'u', 'v', 'y'])

function includes(value: unknown, needle: string): boolean {
  if (Array.isArray(value)) return value.includes(needle)
  return value === needle
}

const compiled = new WeakMap<object, RegExp | null>()

function compile(script: RegexScript): RegExp | null {
  const cached = compiled.get(script)
  if (cached !== undefined) return cached
  let regex: RegExp | null = null
  try {
    const flags = Array.from(new Set(String(script.flags || '').split('')))
      .filter((flag) => JS_FLAGS.has(flag))
      .join('')
    new RegExp('', flags)
    regex = new RegExp(script.find_regex, flags)
  } catch {
    regex = null
  }
  compiled.set(script, regex)
  return regex
}

/**
 * Display regexes with macros, actions, trim lists or replacement templates
 * need the backend's macro/sandbox pipeline. Those are left alone here rather
 * than partly applied.
 */
function isPlain(script: RegexScript): boolean {
  if (!script.find_regex || typeof script.find_regex !== 'string') return false
  if (script.actions?.length) return false
  if (script.substitute_macros && script.substitute_macros !== 'none') return false
  if (Array.isArray(script.trim_strings) && script.trim_strings.length > 0) return false
  if (script.find_regex.includes('{{')) return false
  if ((script.replace_string ?? '').includes('{{')) return false
  return true
}

export interface DisplayScope {
  chatId?: string | null
  characterId?: string | null
  presetId?: string | null
}

/** Scripts that can display-transform a message in the active chat, in application order. */
export function selectDisplayScripts(scripts: RegexScript[], scope: DisplayScope): RegexScript[] {
  if (!scripts?.length) return []
  return scripts
    .filter((script) => {
      if (!script || script.disabled === true) return false
      if (!includes(script.target, 'display')) return false
      if (script.preset_id && script.preset_id !== scope.presetId) return false
      return (
        script.scope === 'global' ||
        (script.scope === 'character' && !!scope.characterId && script.scope_id === scope.characterId) ||
        (script.scope === 'chat' && !!scope.chatId && script.scope_id === scope.chatId)
      )
    })
    .sort(
      (a, b) =>
        (SCOPE_ORDER[a.scope] ?? 9) - (SCOPE_ORDER[b.scope] ?? 9) ||
        (a.sort_order ?? 0) - (b.sort_order ?? 0) ||
        (a.created_at ?? 0) - (b.created_at ?? 0),
    )
}

export interface DisplayApplyContext {
  isUser: boolean
  /** Distance from the end of the transcript, for min/max depth gates. */
  depth?: number
}

/** Apply plain display-target regexes to message text before Markdown/tag rendering. */
export function applyDisplayScripts(
  content: string,
  scripts: RegexScript[] | undefined,
  context: DisplayApplyContext,
): string {
  if (!content || !scripts?.length) return content
  const placement = context.isUser ? 'user_input' : 'ai_output'
  let output = content
  for (const script of scripts) {
    if (!includes(script.placement, placement)) continue
    if (context.depth != null) {
      if (script.min_depth != null && context.depth < script.min_depth) continue
      if (script.max_depth != null && context.depth > script.max_depth) continue
    }
    if (!isPlain(script)) continue
    const regex = compile(script)
    if (!regex) continue
    try {
      output = output.replace(regex, script.replace_string ?? '')
    } catch {
      /* a malformed pattern must not break the message */
    }
  }
  return output
}
