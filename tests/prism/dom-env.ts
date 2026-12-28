/**
 * Test environment: a real DOM for the sanitizer and renderer.
 *
 * `bun test` has no DOM. The markdown path needs one because DOMPurify requires
 * a document, so this helper installs jsdom before any module that imports it
 * is evaluated. Test files import this first.
 */

import { JSDOM } from 'jsdom'

declare global {
  // eslint-disable-next-line no-var
  var __prismTestDom: JSDOM | undefined
}

export function installDom(): JSDOM {
  if (globalThis.__prismTestDom) return globalThis.__prismTestDom
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' })
  const globals = globalThis as unknown as Record<string, unknown>
  globals.window = dom.window
  globals.document = dom.window.document
  globals.Element = dom.window.Element
  globals.HTMLElement = dom.window.HTMLElement
  globals.Node = dom.window.Node
  globals.NodeFilter = dom.window.NodeFilter
  globals.CSS = (dom.window as unknown as Record<string, unknown>).CSS ?? { escape: (value: string) => value }
  globalThis.__prismTestDom = dom
  return dom
}

installDom()
