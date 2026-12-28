import type { User } from '../lib/types'

export interface SessionInfo {
  user: User
  session: {
    id: string
    token: string
    expiresAt: string
    createdAt: string
    updatedAt: string
    [key: string]: unknown
  }
}

async function authJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: 'include', ...init })
  const text = await res.text()
  let body: any = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  if (!res.ok) {
    const message =
      (body && typeof body === 'object' && (body.message || body.error)) ||
      `Authentication failed (${res.status})`
    const err = new Error(typeof message === 'string' ? message : JSON.stringify(message)) as Error & {
      status?: number
      body?: unknown
    }
    err.status = res.status
    err.body = body
    throw err
  }
  return body as T
}

export async function getSession(): Promise<SessionInfo | null> {
  try {
    const data = await authJson<SessionInfo | null>('/api/auth/get-session')
    return data && data.user ? data : null
  } catch {
    return null
  }
}

export async function signIn(identifier: string, password: string): Promise<SessionInfo> {
  const isEmail = identifier.includes('@')
  return authJson<SessionInfo>(isEmail ? '/api/auth/sign-in/email' : '/api/auth/sign-in/username', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(isEmail ? { email: identifier, password } : { username: identifier, password }),
  })
}

export async function signOut(): Promise<void> {
  try {
    await authJson('/api/auth/sign-out', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
  } catch {
    /* already signed out */
  }
}

export async function listAuthProviders(): Promise<Array<Record<string, unknown>>> {
  try {
    const res = await fetch('/api/auth/ok', { credentials: 'include' })
    if (!res.ok) return []
    return []
  } catch {
    return []
  }
}
