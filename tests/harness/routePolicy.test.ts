/**
 * Harness route preflight: OpenKodo and RouterPlus are both stored as provider
 * `custom`, so the endpoint is the identity the frontend can check.
 */

import { describe, expect, test } from 'bun:test'
import {
  harnessRouteEndpoint,
  harnessRouteRejection,
  isAllowedHarnessEndpoint,
  isAllowedHarnessRoute,
} from '../../src/harness/routePolicy'

describe('harness route policy', () => {
  test('accepts the OpenKodo and RouterPlus endpoints', () => {
    expect(isAllowedHarnessEndpoint('https://api.openkodo.ai/v1')).toBe(true)
    expect(isAllowedHarnessEndpoint('https://api.routerplus.com/v1')).toBe(true)
    expect(isAllowedHarnessEndpoint('https://api.routerplus.com/v1/')).toBe(true)
  })

  test('rejects other custom endpoints', () => {
    expect(isAllowedHarnessEndpoint('https://api.example.com/v1')).toBe(false)
    expect(isAllowedHarnessEndpoint('http://api.routerplus.com/v1')).toBe(false)
    expect(isAllowedHarnessEndpoint('https://api.routerplus.com/v2')).toBe(false)
    expect(isAllowedHarnessEndpoint('https://api.routerplus.com.evil.test/v1')).toBe(false)
  })

  test('defaults an OpenKodo connection without api_url to the OpenKodo endpoint', () => {
    expect(harnessRouteEndpoint({ provider: 'openkodo' })).toBe('https://api.openkodo.ai/v1')
    expect(isAllowedHarnessRoute({ provider: 'openkodo' })).toBe(true)
  })

  test('rejects a custom connection without an api_url', () => {
    expect(isAllowedHarnessRoute({ provider: 'custom' })).toBe(false)
    expect(harnessRouteRejection({ provider: 'custom' })).toContain('allowlisted connection endpoint')
  })
})
