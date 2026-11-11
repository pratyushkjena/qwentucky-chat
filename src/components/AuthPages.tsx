// Pages shown without a session: sign in, accept an invite, reset a password.

import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { api, authClient, authErrorMessage, passkeysSupported } from '../lib/auth'
import { AURORA_PHOTO } from '../lib/space'
import { MarsTelemetry, PhotoBackdrop } from './Space'

export const inputCls =
  'h-11 w-full border border-fg/25 bg-surface/60 px-3 text-[15px] outline-none transition-colors focus:border-earth placeholder:text-faint'
export const primaryBtn =
  'h-12 w-full border-2 border-fg bg-transparent px-4 text-sm font-semibold tracking-[0.24em] text-fg uppercase transition-colors hover:bg-fg hover:text-bg disabled:border-line disabled:text-faint disabled:hover:bg-transparent'

/** Full-screen aurora photo with the wordmark on top; always dark. */
function SpaceShell({ children, quote = false }: { children: ReactNode; quote?: boolean }) {
  return (
    <div className="dark relative isolate flex min-h-full flex-col overflow-y-auto bg-bg text-fg">
      <div className="fixed inset-0 -z-10">
        <PhotoBackdrop src={AURORA_PHOTO} alt="" position="50% 100%" />
      </div>
      <header className="flex items-center justify-between gap-4 px-5 py-5 sm:px-12">
        <span className="font-display text-2xl font-semibold tracking-[0.26em]">QWENTUCKY</span>
        <MarsTelemetry compact className="hidden text-fg/80 sm:flex" />
      </header>
      {children}
      <footer className="mt-auto flex flex-wrap items-end justify-between gap-4 px-5 pt-10 pb-6 sm:px-12">
        {quote ? (
          <blockquote className="max-w-xl space-y-2">
            <p className="font-display text-xl font-medium tracking-[0.04em] uppercase">“Earth is the cradle of humanity, but one cannot live in the cradle forever.”</p>
            <footer className="label-mono text-fg/80">— Konstantin Tsiolkovsky, 1911</footer>
          </blockquote>
        ) : (
          <span />
        )}
        <span className="label-mono text-[10px] text-fg/75">Photo · Aurora australis from the ISS · 13 Apr 2020 · NASA</span>
      </footer>
    </div>
  )
}

const panelCls = 'w-full max-w-sm border border-fg/20 bg-black/70 p-7 backdrop-blur-md'

export function Card({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <SpaceShell>
      <div className="grid place-items-center px-4 pt-6 sm:pt-12">
        <div className={panelCls}>
          <div className="mb-6">
            <h1 className="font-display text-[26px] leading-tight font-semibold tracking-[0.12em] uppercase">{title}</h1>
            {subtitle && <p className="mt-2 text-sm text-muted">{subtitle}</p>}
          </div>
          {children}
        </div>
      </div>
    </SpaceShell>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-2">
      <span className="label-mono text-muted">{label}</span>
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
    <SpaceShell quote>
      <div className="flex w-full flex-wrap items-center justify-between gap-x-14 gap-y-10 px-5 pt-4 sm:px-12 lg:pt-14">
        <div className="max-w-2xl flex-[1_1_480px] space-y-6">
          <p className="label-mono text-fg/80">Self-hosted intelligence · for the crew</p>
          <h1 className="font-display text-[52px] leading-[0.96] font-semibold uppercase sm:text-7xl lg:text-[88px]">The next giant leap starts with a question</h1>
          <p className="max-w-lg text-lg leading-relaxed text-fg/85">Chat in the browser. Code in your terminal with qt-code. One model, running on our own hardware.</p>
        </div>
        <form onSubmit={submit} className={`${panelCls} flex-[0_1_384px] space-y-5`} aria-label="Sign in">
          <div>
            <h2 className="font-display text-[26px] font-semibold tracking-[0.14em] uppercase">Sign in</h2>
            <p className="mt-1.5 text-sm text-muted">{notice ?? 'Accounts are invite-only. Ask an admin for an invite link.'}</p>
          </div>
          <Field label="Email">
            <input className={inputCls} type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Password">
            <input className={inputCls} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <ErrorText text={error} />
          <button className={primaryBtn} disabled={busy}>
            {busy ? 'Launching…' : 'Launch'}
          </button>
          {passkeysSupported() && (
            <button
              type="button"
              onClick={withPasskey}
              disabled={busy}
              className="h-11 w-full border border-fg/30 px-4 text-sm transition-colors hover:bg-fg/10 disabled:opacity-60"
            >
              Sign in with a passkey
            </button>
          )}
          <p className="text-xs text-muted">Forgot your password? An admin can give you a reset link.</p>
        </form>
      </div>
    </SpaceShell>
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
        <a href="/" className="label-mono text-accent hover:underline">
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
    <Card title="Create your account" subtitle={info.role === 'admin' ? 'You have been invited as an admin.' : "You've been invited to Qwentucky."}>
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
        <a href="/" className="label-mono text-accent hover:underline">
          Go to sign in
        </a>
      </Card>
    )
  }
  if (done) {
    return (
      <Card title="Password changed" subtitle="You've been signed out of all devices. Sign in with your new password.">
        <a href="/" className="label-mono text-accent hover:underline">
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
