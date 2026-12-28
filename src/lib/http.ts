export class HttpError extends Error {
  status: number
  body: any

  constructor(status: number, body: any) {
    const message =
      (body && typeof body === 'object' && (body.error || body.message)) ||
      `Request failed with status ${status}`
    super(typeof message === 'string' ? message : JSON.stringify(message))
    this.name = 'HttpError'
    this.status = status
    this.body = body
  }
}

export interface RequestOptions {
  method?: string
  body?: unknown
  signal?: AbortSignal
  headers?: Record<string, string>
  /** Return the raw Response instead of parsing JSON. */
  raw?: boolean
}

export async function rawRequest(path: string, opts: RequestOptions = {}): Promise<Response> {
  const init: RequestInit = {
    method: opts.method ?? 'GET',
    credentials: 'include',
    signal: opts.signal,
    headers: { ...(opts.headers ?? {}) },
  }
  if (opts.body !== undefined) {
    if (opts.body instanceof FormData) {
      init.body = opts.body
    } else {
      ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
      init.body = JSON.stringify(opts.body)
    }
  }
  let res: Response
  try {
    res = await fetch(path, init)
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    throw new HttpError(0, { error: 'Network error — is the backend reachable?' })
  }
  if (!res.ok) {
    let body: any = null
    const text = await res.text().catch(() => '')
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = text
    }
    if (res.status === 401 && path.startsWith('/api/v1')) {
      window.dispatchEvent(new CustomEvent('lv:unauthorized'))
    }
    throw new HttpError(res.status, body)
  }
  return res
}

export async function api<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await rawRequest(path.startsWith('/api/') || path.startsWith('http') ? path : `/api/v1${path}`, opts)
  if (opts.raw) return res as unknown as T
  if (res.status === 204) return undefined as T
  const text = await res.text()
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch {
    return text as unknown as T
  }
}

export function apiGet<T = unknown>(path: string, signal?: AbortSignal): Promise<T> {
  return api<T>(path, { signal })
}

export function apiPost<T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return api<T>(path, { method: 'POST', body: body ?? {}, signal })
}

export function apiPut<T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return api<T>(path, { method: 'PUT', body: body ?? {}, signal })
}

export function apiPatch<T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return api<T>(path, { method: 'PATCH', body: body ?? {}, signal })
}

export function apiDelete<T = unknown>(path: string, signal?: AbortSignal): Promise<T> {
  return api<T>(path, { method: 'DELETE', signal })
}

export function errText(err: unknown): string {
  if (err instanceof HttpError) return err.message || `HTTP ${err.status}`
  if (err instanceof Error) return err.message
  return String(err)
}
