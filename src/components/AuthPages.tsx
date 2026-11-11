// Pages shown without a session: sign in, accept an invite, reset a password.

import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { api, authClient, authErrorMessage, passkeysSupported } from '../lib/auth'

export const inputCls =
  'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-accent/70 placeholder:text-faint'
export const primaryBtn =
  'w-full rounded-lg bg-accent-strong px-4 py-2 text-sm font-medium text-accent-fg hover:bg-accent disabled:bg-surface-2 disabled:text-faint'

export function Card({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-h-full place-items-center overflow-y-auto bg-bg p-4">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-sidebar p-6 shadow-xl">
        <div className="mb-5">
          <div className="text-xs font-semibold tracking-wide text-faint uppercase">qt-chat</div>
          <h1 className="mt-1 text-xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
        </div>
        {children}
      </div>
    </div>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm text-muted">{label}</span>
      {children}
    </label>
  )
}

export const ErrorText = ({ text }: { text: string | null }) => (text ? <p className="text-sm text-danger">{text}</p> : null)

export function LoginPage({ notice }: { notice?: string }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error } = await authClient.signIn.email({ email: email.trim(), password, rememberMe: true })
    setBusy(false)
    if (error) setError(authErrorMessage(error, 'Could not sign in'))
    // On success useSession() updates and the app renders.
  }

  const withPasskey = async () => {
    setBusy(true)
    setError(null)
    const res = await authClient.signIn.passkey()
    setBusy(false)
    if (res?.error) setError(/cancel|abort|not allowed/i.test(res.error.message ?? '') ? null : authErrorMessage(res.error, 'Passkey sign-in failed'))
    else window.location.reload()
  }

  return (
    <Card title="Sign in" subtitle={notice ?? 'Accounts are invite-only. Ask an admin for an invite link.'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email">
          <input className={inputCls} type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <input className={inputCls} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorText text={error} />
        <button className={primaryBtn} disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {passkeysSupported() && (
          <button
            type="button"
            onClick={withPasskey}
            disabled={busy}
            className="w-full rounded-lg border border-line bg-surface-2 px-4 py-2 text-sm hover:bg-surface-3 disabled:opacity-60"
          >
            Sign in with a passkey
          </button>
        )}
        <p className="text-xs text-faint">Forgot your password? An admin can give you a reset link.</p>
      </form>
    </Card>
  )
}

interface InviteInfo {
  valid: boolean
  email?: string | null
  role?: string
  minPasswordLength?: number
}

export function InvitePage({ token }: { token: string }) {
  const [info, setInfo] = useState<InviteInfo | null>(null)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api<InviteInfo>(`/api/invites/${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch(() => setInfo({ valid: false }))
  }, [token])

  if (!info) return <Card title="Checking your invite…">{null}</Card>
  if (!info.valid) {
    return (
      <Card title="Invite not valid" subtitle="This link was already used, revoked or has expired. Ask an admin for a new one.">
        <a href="/" className="text-sm text-accent hover:underline">
          Go to sign in
        </a>
      </Card>
    )
  }
  const min = info.minPasswordLength ?? 10

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (password !== confirm) return setError("The passwords don't match.")
    setBusy(true)
    setError(null)
    try {
      const r = await api<{ email: string }>(`/api/invites/${encodeURIComponent(token)}/accept`, { body: { name, email, password } })
      const { error } = await authClient.signIn.email({ email: r.email, password, rememberMe: true })
      if (error) throw new Error(authErrorMessage(error))
      window.location.replace('/')
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <Card title="Create your account" subtitle={info.role === 'admin' ? 'You have been invited as an admin.' : "You've been invited to qt-chat."}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name">
          <input className={inputCls} autoComplete="name" required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Email">
          {info.email ? (
            <input className={`${inputCls} opacity-70`} value={info.email} readOnly />
          ) : (
            <input className={inputCls} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          )}
        </Field>
        <Field label={`Password (at least ${min} characters)`}>
          <input className={inputCls} type="password" autoComplete="new-password" required minLength={min} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Confirm password">
          <input className={inputCls} type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        <ErrorText text={error} />
        <button className={primaryBtn} disabled={busy}>
          {busy ? 'Creating account…' : 'Create account'}
        </button>
      </form>
    </Card>
  )
}

export function ResetPasswordPage({ token }: { token: string | null }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  if (!token) {
    return (
      <Card title="Reset link incomplete" subtitle="Open the full link an admin sent you, or ask for a new one.">
        <a href="/" className="text-sm text-accent hover:underline">
          Go to sign in
        </a>
      </Card>
    )
  }
  if (done) {
    return (
      <Card title="Password changed" subtitle="You've been signed out of all devices. Sign in with your new password.">
        <a href="/" className="text-sm text-accent hover:underline">
          Go to sign in
        </a>
      </Card>
    )
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (password !== confirm) return setError("The passwords don't match.")
    setBusy(true)
    setError(null)
    const { error } = await authClient.resetPassword({ newPassword: password, token })
    setBusy(false)
    if (error) setError(error.code === 'INVALID_TOKEN' ? 'This reset link is invalid or has expired. Ask an admin for a new one.' : authErrorMessage(error))
    else setDone(true)
  }

  return (
    <Card title="Choose a new password">
      <form onSubmit={submit} className="space-y-4">
        <Field label="New password (at least 10 characters)">
          <input className={inputCls} type="password" autoComplete="new-password" required minLength={10} autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Confirm password">
          <input className={inputCls} type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        <ErrorText text={error} />
        <button className={primaryBtn} disabled={busy}>
          {busy ? 'Saving…' : 'Set password'}
        </button>
      </form>
    </Card>
  )
}
