/**
 * Frontend preflight for the harness model route.
 *
 * Lumiverse stores both OpenKodo and RouterPlus as provider `custom`, so the
 * provider string cannot identify the route. The endpoint can: only the
 * explicit OpenKodo and RouterPlus origins are accepted here. The backend
 * remains authoritative and re-checks the connection record before every call;
 * this check only avoids sending a turn that is already known to be rejected.
 */

/** Origins the harness frontend accepts. Keep in sync with the backend policy. */
export const HARNESS_ALLOWED_ORIGINS: readonly string[] = Object.freeze([
  'https://api.openkodo.ai',
  'https://api.routerplus.com',
])

/** The endpoint an OpenKodo connection uses when it has no explicit api_url. */
export const OPENKODO_ENDPOINT = 'https://api.openkodo.ai/v1'

export interface HarnessRouteProfile {
  provider?: string | null
  api_url?: unknown
}

/** The URL the host would dial for this connection, or null when it has none. */
export function harnessRouteEndpoint(profile: HarnessRouteProfile): string | null {
  const apiUrl = typeof profile.api_url === 'string' ? profile.api_url.trim() : ''
  if (apiUrl.length > 0) return apiUrl
  if (profile.provider === 'openkodo') return OPENKODO_ENDPOINT
  return null
}

/** True when an endpoint is on an allowed origin and inside the `/v1` base. */
export function isAllowedHarnessEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint)
    const origin = `${url.protocol}//${url.hostname.toLowerCase()}${url.port === '' ? '' : `:${url.port}`}`
    if (!HARNESS_ALLOWED_ORIGINS.includes(origin)) return false
    const path = url.pathname.replace(/\/+$/, '')
    return path === '/v1'
  } catch {
    return false
  }
}

/** True when the connection resolves to an allowlisted harness endpoint. */
export function isAllowedHarnessRoute(profile: HarnessRouteProfile): boolean {
  const endpoint = harnessRouteEndpoint(profile)
  return endpoint !== null && isAllowedHarnessEndpoint(endpoint)
}

/**
 * The user-facing reason a connection cannot start a harness turn, or null when
 * it can. The draft is always preserved by the caller.
 */
export function harnessRouteRejection(profile: HarnessRouteProfile): string | null {
  if (isAllowedHarnessRoute(profile)) return null
  const endpoint = harnessRouteEndpoint(profile)
  const shown = endpoint ?? (profile.provider ? `provider "${profile.provider}"` : 'no endpoint')
  return `Harness mode requires an allowlisted connection endpoint (OpenKodo or RouterPlus). The active connection uses ${shown}. Your draft is preserved; select an OpenKodo or RouterPlus connection or switch to Normal mode.`
}
