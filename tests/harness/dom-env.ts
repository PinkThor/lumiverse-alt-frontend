/**
 * Test environment: a real DOM for the harness timeline component.
 *
 * `bun test` has no DOM. The component uses Preact hooks and renders buttons,
 * so the tests install jsdom before importing it.
 */

import { JSDOM } from 'jsdom'

declare global {
  // eslint-disable-next-line no-var
  var __harnessTestDom: JSDOM | undefined
}

export function installDom(): JSDOM {
  if (globalThis.__harnessTestDom) return globalThis.__harnessTestDom
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' })
  const globals = globalThis as unknown as Record<string, unknown>
  globals.window = dom.window
  globals.document = dom.window.document
  globals.Element = dom.window.Element
  globals.HTMLElement = dom.window.HTMLElement
  globals.Node = dom.window.Node
  globals.NodeFilter = dom.window.NodeFilter
  globals.CSS = (dom.window as unknown as Record<string, unknown>).CSS ?? { escape: (value: string) => value }
  globals.localStorage = dom.window.localStorage
  globals.Event = dom.window.Event
  globals.CustomEvent = dom.window.CustomEvent
  globals.KeyboardEvent = dom.window.KeyboardEvent
  globals.MouseEvent = dom.window.MouseEvent
  globals.HTMLInputElement = dom.window.HTMLInputElement
  globals.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
  globals.HTMLButtonElement = dom.window.HTMLButtonElement
  globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
  globals.requestAnimationFrame =
    dom.window.requestAnimationFrame?.bind(dom.window) ??
    ((callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0) as unknown as number)
  globals.cancelAnimationFrame =
    dom.window.cancelAnimationFrame?.bind(dom.window) ?? ((handle: number) => clearTimeout(handle))
  if (typeof dom.window.matchMedia !== 'function') {
    dom.window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof dom.window.matchMedia
  }
  globals.matchMedia = dom.window.matchMedia.bind(dom.window)
  if (typeof globals.ResizeObserver === 'undefined') {
    globals.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  globalThis.__harnessTestDom = dom
  return dom
}

installDom()
