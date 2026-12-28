// Extensions (and parts of the app) assume crypto.randomUUID exists, but
// browsers only expose it in secure contexts. When this frontend is reached
// over plain HTTP on a LAN/tailnet address (http://100.x.y.z:8787) it is not
// a secure context, so provide an RFC 4122 v4 implementation backed by
// crypto.getRandomValues (which is available everywhere).
function uuidv4(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`
}

if (typeof crypto !== 'undefined' && typeof (crypto as any).randomUUID !== 'function') {
  try {
    Object.defineProperty(Crypto.prototype, 'randomUUID', {
      value: uuidv4,
      configurable: true,
      writable: true,
    })
  } catch {
    /* ignore */
  }
  try {
    if (typeof (crypto as any).randomUUID !== 'function') {
      Object.defineProperty(crypto, 'randomUUID', { value: uuidv4 })
    }
  } catch {
    /* ignore */
  }
}

export {}

// Capture the real OS preference before the Spindle host emulates reduced motion
// for extensions in Lean mode. The app's own keyboard scrolling should follow
// the actual system setting, not the extension-effects policy.
try {
  ;(window as any).__lvRealReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
} catch {
  /* ignore */
}
