import { useEffect, useState } from 'preact/hooks'

export interface ScribeProgressDetail {
  active: boolean
  stage: string
  label: string
}

const EMPTY: ScribeProgressDetail = { active: false, stage: '', label: '' }
let current: ScribeProgressDetail = EMPTY
const listeners = new Set<(value: ScribeProgressDetail) => void>()

if (typeof window !== 'undefined') {
  window.addEventListener('lumi-scribe:progress', (event) => {
    const detail = (event as CustomEvent).detail
    if (!detail || typeof detail !== 'object') return
    current = {
      active: !!detail.active,
      stage: typeof detail.stage === 'string' ? detail.stage : '',
      label: typeof detail.label === 'string' ? detail.label : '',
    }
    for (const listener of listeners) listener(current)
  })
}

export function useScribeProgress(): ScribeProgressDetail {
  const [value, setValue] = useState(current)
  useEffect(() => {
    listeners.add(setValue)
    setValue(current)
    return () => {
      listeners.delete(setValue)
    }
  }, [])
  return value
}
