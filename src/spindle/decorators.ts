import type { ExtIdentity } from './dom'
import { stampRoot } from './dom'

export interface DecoratorOptions {
  mount: string
  render: (root: HTMLElement, ctx: { scope: string; mount: string; node: Element }) => void | (() => void)
  update?: (root: HTMLElement, ctx: { scope: string; mount: string; node: Element }) => void
  priority?: number
  instanceKey?: string
  kind?: string
}

interface Applied {
  root: HTMLElement
  dispose: (() => void) | void
}

interface DecoratorRecord {
  ext: ExtIdentity
  options: DecoratorOptions
  applied: Map<Element, Applied>
}

const decorators = new Set<DecoratorRecord>()

function cleanupApplied(record: DecoratorRecord, anchor: Element, applied: Applied) {
  try {
    applied.dispose?.()
  } catch {
    /* ignore */
  }
  applied.root.remove()
  record.applied.delete(anchor)
}

export function registerDecorator(ext: ExtIdentity, options: DecoratorOptions): () => void {
  if (!options || typeof options.mount !== 'string' || typeof options.render !== 'function') {
    return () => undefined
  }
  const record: DecoratorRecord = { ext, options, applied: new Map() }
  decorators.add(record)
  replayDecorators()
  return () => {
    decorators.delete(record)
    for (const [anchor, applied] of record.applied) cleanupApplied(record, anchor, applied)
  }
}

/** Mount decorators onto [data-spindle-mount][data-spindle-scope] anchors and drop stale ones. */
export function replayDecorators() {
  if (decorators.size === 0) return
  for (const record of decorators) {
    const { mount, render } = record.options
    let anchors: Element[]
    try {
      anchors = Array.from(
        document.querySelectorAll(`[data-spindle-mount="${CSS.escape(mount)}"][data-spindle-scope]`),
      )
    } catch {
      continue
    }
    const live = new Set(anchors)
    for (const [anchor, applied] of [...record.applied]) {
      if (!anchor.isConnected || !live.has(anchor)) cleanupApplied(record, anchor, applied)
    }
    for (const anchor of anchors) {
      if (record.applied.has(anchor)) continue
      const root = document.createElement('span')
      root.className = 'spindle-decorator-root'
      root.setAttribute('data-spindle-mount-root', mount)
      stampRoot(root, record.ext)
      anchor.appendChild(root)
      const scope = anchor.getAttribute('data-spindle-scope') ?? ''
      let dispose: void | (() => void)
      try {
        dispose = render(root, { scope, mount, node: anchor })
      } catch (err) {
        console.error('[spindle] dom decorator render failed', err)
        root.remove()
        continue
      }
      record.applied.set(anchor, { root, dispose: typeof dispose === 'function' ? dispose : undefined })
    }
  }
}

export function removeDecoratorsByExtension(extensionId: string) {
  for (const record of [...decorators]) {
    if (record.ext.id !== extensionId) continue
    decorators.delete(record)
    for (const [anchor, applied] of record.applied) cleanupApplied(record, anchor, applied)
  }
}
