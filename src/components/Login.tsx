import { useState } from 'preact/hooks'
import { appStore, login } from '../state/app'
import { useStore } from '../lib/store'

export function Login() {
  const bootError = useStore(appStore, (s) => s.bootError)
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: Event) {
    e.preventDefault()
    if (busy) return
    if (!identifier.trim() || !password) {
      setError('Enter your username and password.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await login(identifier.trim(), password)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div class="login-screen">
      <form class="login-card" onSubmit={submit}>
        <div class="login-brand">
          <span class="brand-mark">L</span>
          <div>
            <h1>Lumiverse</h1>
            <p class="login-sub">Sign in to continue your story</p>
          </div>
        </div>
        {(error || bootError) && <div class="login-error" role="alert">{error || bootError}</div>}
        <label class="field">
          <span>Username or email</span>
          <input
            type="text"
            name="username"
            autocomplete="username"
            value={identifier}
            onInput={(e) => setIdentifier((e.target as HTMLInputElement).value)}
            autoFocus
            disabled={busy}
          />
        </label>
        <label class="field">
          <span>Password</span>
          <input
            type="password"
            name="password"
            autocomplete="current-password"
            value={password}
            onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
            disabled={busy}
          />
        </label>
        <button class="btn primary login-submit" type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p class="login-foot">
          Your chats, characters, and extensions are shared with the main Lumiverse app.
        </p>
      </form>
    </div>
  )
}
