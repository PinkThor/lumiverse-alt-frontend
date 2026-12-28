import { createStore } from '../lib/store'

export interface ComposerBridge {
  getText: () => string
  setText: (text: string) => void
  insertText: (text: string) => void
  focus: () => void
  send: () => void
}

export const composerStore = createStore<{ text: string }>({ text: '' })

let bridge: ComposerBridge | null = null

export function registerComposerBridge(next: ComposerBridge | null) {
  bridge = next
}

export function getComposerBridge() {
  return bridge
}
