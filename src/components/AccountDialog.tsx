// Account: profile, password, signed-in devices, importing old chats, and (for admins) invites + users.

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { Conversation, CurrentUser } from '../types'
import { api, authClient, authErrorMessage, passkeysSupported, signOut } from '../lib/auth'
import { clearLegacyConversations, loadLegacyConversations, parseExport, uploadConversation } from '../lib/store'
import { uid } from '../lib/util'
import { compact, monthLabel, tzOffset, usd } from '../lib/format'
import { inputCls } from './AuthPages'
import { XIcon } from './icons'

type Tab = 'profile' | 'devices' | 'keys' | 'import' | 'admin'

export const btn = 'rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm hover:bg-surface-3 disabled:opacity-60'
export const primary = 'rounded-lg bg-accent-strong px-3 py-1.5 text-sm font-medium text-accent-fg hover:bg-accent disabled:bg-surface-2 disabled:text-faint'
const fmtDate = (t: number | string | Date) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-semibold tracking-wide text-faint uppercase">{title}</h3>
      {children}
    </section>
  )
}

const Msg = ({ m }: { m: { ok: boolean; text: string } | null }) =>
  m ? <p className={`text-sm ${m.ok ? 'text-success' : 'text-danger'}`}>{m.text}</p> : null

// ----- Passkeys -----

interface PasskeyRow {
  id: string
  name?: string | null
  createdAt?: string | Date | null
  deviceType?: string
}

function PasskeysSection() {
  const [rows, setRows] = useState<PasskeyRow[] | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const supported = passkeysSupported()

  const load = useCallback(async () => {
    const { data } = await authClient.passkey.listUserPasskeys()
    setRows((data as PasskeyRow[] | null) ?? [])
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const add = async () => {
    setMsg(null)
    const ua = navigator.userAgent
    const device = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'This device'
    const res = await authClient.passkey.addPasskey({ name: device })
    if (res?.error) {
      if (!/cancel|abort|not allowed/i.test(res.error.message ?? '')) setMsg({ ok: false, text: authErrorMessage(res.error, 'Could not add the passkey') })
    } else setMsg({ ok: true, text: 'Passkey added. You can now sign in with it.' })
    load()
  }

  return (
    <Section title="Passkeys">
      <p className="text-sm text-muted">Sign in with Face ID, Touch ID, Windows Hello or a security key instead of your password.</p>
      {rows && rows.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line text-sm">
          {rows.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                {p.name || 'Passkey'}
                {p.createdAt && <div className="text-xs text-faint">Added {fmtDate(p.createdAt)}</div>}
              </div>
              <button
                className={btn}
                onClick={async () => {
                  if (!confirm(`Remove the passkey "${p.name || 'Passkey'}"?`)) return
                  await authClient.passkey.deletePasskey({ id: p.id })
                  load()
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {supported ? (
        <button className={btn} onClick={add}>
          Add a passkey on this device
        </button>
      ) : (
        <p className="text-xs text-faint">This browser can't use passkeys here.</p>
      )}
      <Msg m={msg} />
    </Section>
  )
}

// ----- Profile + password -----

function ProfileTab({ user, onRenamed }: { user: CurrentUser; onRenamed: () => void }) {
  const [name, setName] = useState(user.name)
  const [nameMsg, setNameMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const saveName = async (e: FormEvent) => {
    e.preventDefault()
    const { error } = await authClient.updateUser({ name: name.trim() })
    setNameMsg(error ? { ok: false, text: authErrorMessage(error) } : { ok: true, text: 'Saved.' })
    if (!error) onRenamed()
  }

  const changePassword = async (e: FormEvent) => {
    e.preventDefault()
    if (next !== confirm) return setPwMsg({ ok: false, text: "The new passwords don't match." })
    setBusy(true)
    const { error } = await authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true })
    setBusy(false)
    if (error) return setPwMsg({ ok: false, text: error.code === 'INVALID_PASSWORD' ? 'Current password is wrong.' : authErrorMessage(error) })
    setCurrent('')
    setNext('')
    setConfirm('')
    setPwMsg({ ok: true, text: 'Password changed. Other devices were signed out.' })
  }

  return (
    <div className="space-y-7">
      <Section title="Profile">
        <form onSubmit={saveName} className="space-y-3">
          <div className="text-sm text-muted">
            {user.email} · <span className="capitalize">{user.role}</span>
          </div>
          <div className="flex gap-2">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" required />
            <button className={primary} disabled={!name.trim() || name.trim() === user.name}>
              Save
            </button>
          </div>
          <Msg m={nameMsg} />
        </form>
      </Section>
      <Section title="Change password">
        <form onSubmit={changePassword} className="space-y-2.5">
          <input className={inputCls} type="password" autoComplete="current-password" placeholder="Current password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          <input className={inputCls} type="password" autoComplete="new-password" placeholder="New password (at least 10 characters)" minLength={10} required value={next} onChange={(e) => setNext(e.target.value)} />
          <input className={inputCls} type="password" autoComplete="new-password" placeholder="Confirm new password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <Msg m={pwMsg} />
          <button className={primary} disabled={busy}>
            {busy ? 'Changing…' : 'Change password'}
          </button>
        </form>
      </Section>
      <PasskeysSection />
      <Section title="Sign out">
        <button className={btn} onClick={() => signOut()}>
          Sign out of this device
        </button>
      </Section>
    </div>
  )
}

// ----- Signed-in devices -----

interface SessionRow {
  id: string
  token: string
  createdAt: string | Date
  updatedAt: string | Date
  ipAddress?: string | null
  userAgent?: string | null
}

function describeAgent(ua?: string | null): string {
  if (!ua) return 'Unknown device'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|node|python/i.test(ua) ? 'Script' : 'Browser'
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${browser} on ${os}` : browser
}

function DevicesTab({ currentToken }: { currentToken?: string }) {
  const [rows, setRows] = useState<SessionRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await authClient.listSessions()
    if (error) setError(authErrorMessage(error))
    else setRows((data as SessionRow[]).sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt)))
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const revoke = async (token: string) => {
    await authClient.revokeSession({ token })
    load()
  }
  const revokeOthers = async () => {
    await authClient.revokeOtherSessions()
    load()
  }

  return (
    <Section title="Signed in on">
      {error && <p className="text-sm text-danger">{error}</p>}
      {!rows ? (
        <p className="text-sm text-faint">Loading…</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {rows.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <div>
                  {describeAgent(s.userAgent)}
                  {s.token === currentToken && <span className="ml-2 text-xs text-success">this device</span>}
                </div>
                <div className="text-xs text-faint">
                  Last active {fmtDate(s.updatedAt)}
                  {s.ipAddress ? ` · ${s.ipAddress}` : ''}
                </div>
              </div>
              {s.token !== currentToken && (
                <button className={btn} onClick={() => revoke(s.token)}>
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {rows && rows.length > 1 && (
        <button className={btn} onClick={revokeOthers}>
          Sign out all other devices
        </button>
      )}
    </Section>
  )
}

// ----- Import -----

/** Fresh ids so an imported file can't collide with chats that already exist (yours or anyone else's). */
function withNewIds(c: Conversation): Conversation {
  const msgIds = new Map(c.messages.map((m) => [m.id, uid()]))
  return {
    ...c,
    id: uid(),
    autoTitle: c.autoTitle ?? false,
    systemPrompt: c.systemPrompt ?? '',
    messages: c.messages.map((m) => ({
      ...m,
      id: msgIds.get(m.id)!,
      ...(m.attachments ? { attachments: m.attachments.map((a) => ({ ...a, id: uid() })) } : {}),
    })),
    ...(c.summary ? { summary: { ...c.summary, upToId: msgIds.get(c.summary.upToId) ?? c.summary.upToId } } : {}),
  }
}

async function importAll(list: Conversation[], onProgress: (done: number) => void) {
  let done = 0
  const failed: string[] = []
  for (const c of list) {
    try {
      await uploadConversation(c)
    } catch (e) {
      failed.push(`${c.title}: ${(e as Error).message}`)
    }
    onProgress(++done)
  }
  return failed
}

function ImportTab({ onImported }: { onImported: () => void }) {
  const [legacy, setLegacy] = useState<Conversation[] | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    loadLegacyConversations().then(setLegacy)
  }, [])

  const run = async (list: Conversation[], fromBrowser: boolean) => {
    setMsg(null)
    setProgress({ done: 0, total: list.length })
    const failed = await importAll(list, (done) => setProgress({ done, total: list.length }))
    setProgress(null)
    if (failed.length) setMsg({ ok: false, text: `Imported ${list.length - failed.length} of ${list.length}. Failed: ${failed.join('; ')}` })
    else {
      setMsg({ ok: true, text: `Imported ${list.length} chat${list.length === 1 ? '' : 's'}.` })
      if (fromBrowser) {
        await clearLegacyConversations()
        setLegacy([])
      }
    }
    onImported()
  }

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return
    const list: Conversation[] = []
    for (const f of Array.from(files)) {
      try {
        list.push(...parseExport(await f.text()).map(withNewIds))
      } catch {
        setMsg({ ok: false, text: `${f.name} isn't a qt-chat JSON export.` })
        return
      }
    }
    if (list.length) run(list, false)
  }

  return (
    <div className="space-y-7">
      <Section title="Chats saved in this browser">
        <p className="text-sm text-muted">
          Before accounts, qt-chat kept chats in each browser. Upload them to your account so they show up on all your devices.
        </p>
        {legacy === null ? (
          <p className="text-sm text-faint">Looking…</p>
        ) : legacy.length === 0 ? (
          <p className="text-sm text-faint">No old chats in this browser.</p>
        ) : (
          <button className={primary} disabled={Boolean(progress)} onClick={() => run(legacy, true)}>
            Import {legacy.length} chat{legacy.length === 1 ? '' : 's'} from this browser
          </button>
        )}
      </Section>
      <Section title="From exported files">
        <p className="text-sm text-muted">Pick one or more JSON files saved with Export → JSON.</p>
        <input ref={fileRef} type="file" accept=".json,application/json" multiple hidden onChange={(e) => onFiles(e.target.files)} />
        <button className={btn} disabled={Boolean(progress)} onClick={() => fileRef.current?.click()}>
          Choose files…
        </button>
      </Section>
      {progress && (
        <p className="text-sm text-muted">
          Importing {progress.done} / {progress.total}…
        </p>
      )}
      <Msg m={msg} />
    </div>
  )
}

// ----- API keys -----

interface KeyRow {
  id: string
  name: string
  prefix: string
  createdAt: number
  lastUsedAt: number | null
}
interface UsageTotals {
  requests: number
  promptTokens: number
  completionTokens: number
  cost: number
}
interface Usage {
  days: number
  total: UsageTotals
  bySource: Record<string, UsageTotals>
  months: (UsageTotals & { month: string })[]
  pricing: { inputPerMTok: number; outputPerMTok: number }
  limits: { maxOutputTokens: number | null }
}

function KeysTab() {
  const [keys, setKeys] = useState<KeyRow[]>([])
  const [usage, setUsage] = useState<Usage | null>(null)
  const [name, setName] = useState('')
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const baseUrl = `${window.location.origin}/v1`

  const load = useCallback(async () => {
    try {
      const [k, u] = await Promise.all([api<KeyRow[]>('/api/me/keys'), api<Usage>(`/api/me/usage?tz=${tzOffset()}`)])
      setKeys(k)
      setUsage(u)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const create = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    try {
      const r = await api<{ name: string; key: string }>('/api/me/keys', { body: { name: name.trim() || 'API key' } })
      setCreated(r)
      setName('')
      load()
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const fmt = (n: number) => n.toLocaleString('en-US')

  return (
    <div className="space-y-7">
      <Section title="Use the model from other apps">
        <p className="text-sm text-muted">
          Any OpenAI-compatible client works (VS Code extensions like Continue, scripts, the OpenAI SDKs). Use this base URL with a personal key:
        </p>
        <input className={`${inputCls} font-mono text-xs`} value={baseUrl} readOnly onFocus={(e) => e.target.select()} />
      </Section>
      <Section title="Your keys">
        {error && <p className="text-sm text-danger">{error}</p>}
        <form onSubmit={create} className="flex gap-2">
          <input className={inputCls} placeholder="Name, e.g. VS Code on my laptop" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          <button className={primary}>Create key</button>
        </form>
        {created && <CopyLink label={`New key "${created.name}". Copy it now: it won't be shown again.`} url={created.key} note="Keep it secret. Anyone with it can use the model as you." />}
        {keys.length > 0 && (
          <ul className="divide-y divide-line rounded-xl border border-line text-sm">
            {keys.map((k) => (
              <li key={k.id} className="flex items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  {k.name} <span className="font-mono text-xs text-faint">{k.prefix}…</span>
                  <div className="text-xs text-faint">
                    Created {fmtDate(k.createdAt)} · {k.lastUsedAt ? `last used ${fmtDate(k.lastUsedAt)}` : 'never used'}
                  </div>
                </div>
                <button
                  className={btn}
                  onClick={async () => {
                    if (!confirm(`Revoke "${k.name}"? Apps using it will stop working.`)) return
                    await api(`/api/me/keys/${k.id}`, { method: 'DELETE' }).catch((e) => setError((e as Error).message))
                    load()
                  }}
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {usage && (
        <Section title="Your usage and cost">
          <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            {(
              [
                ['This month', usd(usage.months[0]?.cost ?? 0)],
                [`Last ${usage.days} days`, usd(usage.total.cost)],
                ['Input tokens (30 d)', fmt(usage.total.promptTokens)],
                ['Output tokens (30 d)', fmt(usage.total.completionTokens)],
              ] as const
            ).map(([label, v]) => (
              <div key={label} className="rounded-xl border border-line bg-surface/60 p-3">
                <div className="text-xs text-faint">{label}</div>
                <div className="mt-0.5 text-lg font-semibold tabular-nums">{v}</div>
              </div>
            ))}
          </div>
          <p className="text-xs text-faint">
            Chat: {fmt(usage.bySource.chat?.requests ?? 0)} replies ({usd(usage.bySource.chat?.cost ?? 0)}) · API: {fmt(usage.bySource.api?.requests ?? 0)} requests (
            {usd(usage.bySource.api?.cost ?? 0)}) · Pricing: {usd(usage.pricing.inputPerMTok)} per 1M input tokens, {usd(usage.pricing.outputPerMTok)} per 1M output
            tokens{usage.limits.maxOutputTokens ? ` · replies are capped at ${fmt(usage.limits.maxOutputTokens)} output tokens` : ''}.
          </p>
          {usage.months.some((m) => m.requests > 0) && (
            <table className="w-full text-sm">
              <thead className="text-xs text-faint">
                <tr>
                  <th className="py-1 text-left font-normal">Month</th>
                  <th className="py-1 text-right font-normal">Requests</th>
                  <th className="py-1 text-right font-normal">Input</th>
                  <th className="py-1 text-right font-normal">Output</th>
                  <th className="py-1 text-right font-normal">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular-nums">
                {usage.months
                  .filter((m, i) => i === 0 || m.requests > 0)
                  .map((m) => (
                    <tr key={m.month}>
                      <td className="py-1.5">{monthLabel(m.month)}</td>
                      <td className="py-1.5 text-right">{fmt(m.requests)}</td>
                      <td className="py-1.5 text-right">{compact(m.promptTokens)}</td>
                      <td className="py-1.5 text-right">{compact(m.completionTokens)}</td>
                      <td className="py-1.5 text-right font-medium">{usd(m.cost)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </Section>
      )}
    </div>
  )
}

// ----- Admin -----

interface InviteRow {
  id: string
  email: string | null
  role: string
  createdAt: number
  expiresAt: number
  status: 'pending' | 'used' | 'revoked' | 'expired'
}
interface UserRow {
  id: string
  name: string
  email: string
  role: 'admin' | 'member'
  disabled: boolean
  createdAt: number
}

export function CopyLink({ label, url, note = 'Send it privately. It works once.' }: { label: string; url: string; note?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="space-y-1.5 rounded-xl border border-accent/40 bg-surface/60 p-3">
      <div className="text-sm">{label}</div>
      <div className="flex gap-2">
        <input className={`${inputCls} font-mono text-xs`} value={url} readOnly onFocus={(e) => e.target.select()} />
        <button
          className={btn}
          onClick={async () => {
            await navigator.clipboard?.writeText(url).catch(() => {})
            setCopied(true)
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="text-xs text-faint">{note}</p>
    </div>
  )
}

export function AdminTab({ me, only }: { me: CurrentUser; only?: 'invites' }) {
  const [invites, setInvites] = useState<InviteRow[]>([])
  const [users, setUsers] = useState<UserRow[]>([])
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [link, setLink] = useState<{ label: string; url: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [i, u] = await Promise.all([api<InviteRow[]>('/api/admin/invites'), api<UserRow[]>('/api/admin/users')])
      setInvites(i)
      setUsers(u)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    }
    load()
  }

  const createInvite = (e: FormEvent) => {
    e.preventDefault()
    act(async () => {
      const r = await api<{ url: string; email: string | null }>('/api/admin/invites', { body: { email: email.trim() || undefined, role } })
      setLink({ label: `Invite link${r.email ? ` for ${r.email}` : ''} (expires in 7 days):`, url: r.url })
      setEmail('')
    })
  }

  return (
    <div className="space-y-7">
      {!only && (
        <a
          href="/admin"
          className="flex items-center justify-between gap-3 rounded-xl border border-accent/40 bg-accent/10 px-4 py-3 text-sm hover:bg-accent/15"
        >
          <span>
            <span className="font-medium">Admin dashboard</span>
            <span className="block text-xs text-muted">Usage and cost analytics, people, monthly bills, pricing and limits.</span>
          </span>
          <span aria-hidden>→</span>
        </a>
      )}
      {error && <p className="text-sm text-danger">{error}</p>}
      <Section title="Invite someone">
        <form onSubmit={createInvite} className="flex flex-wrap gap-2">
          <input className={`${inputCls} min-w-0 flex-1`} type="email" placeholder="Email (optional, locks the invite to it)" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select className={`${inputCls} w-auto`} value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')}>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
          <button className={primary}>Create link</button>
        </form>
        {link && <CopyLink {...link} />}
        {invites.some((i) => i.status === 'pending') && (
          <ul className="divide-y divide-line rounded-xl border border-line text-sm">
            {invites
              .filter((i) => i.status === 'pending')
              .map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    {i.email ?? 'Anyone with the link'} · <span className="capitalize">{i.role}</span>
                    <div className="text-xs text-faint">Expires {fmtDate(i.expiresAt)}</div>
                  </div>
                  <button className={btn} onClick={() => act(() => api(`/api/admin/invites/${i.id}`, { method: 'DELETE' }))}>
                    Revoke
                  </button>
                </li>
              ))}
          </ul>
        )}
      </Section>
      {only === 'invites' && invites.some((i) => i.status !== 'pending') && (
        <Section title="Earlier invites">
          <ul className="divide-y divide-line rounded-xl border border-line text-sm">
            {invites
              .filter((i) => i.status !== 'pending')
              .slice(0, 30)
              .map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    {i.email ?? 'Anyone with the link'} · <span className="capitalize">{i.role}</span>
                    <div className="text-xs text-faint">Created {fmtDate(i.createdAt)}</div>
                  </div>
                  <span className="text-xs text-muted capitalize">{i.status}</span>
                </li>
              ))}
          </ul>
        </Section>
      )}
      {!only && <Section title={`People (${users.length})`}>
        <ul className="divide-y divide-line rounded-xl border border-line text-sm">
          {users.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className={u.disabled ? 'text-faint line-through' : ''}>
                  {u.name} <span className="text-faint">· {u.email}</span>
                </div>
                <div className="text-xs text-faint">
                  <span className="capitalize">{u.role}</span>
                  {u.disabled ? ' · disabled' : ''} · joined {fmtDate(u.createdAt)}
                </div>
              </div>
              <button
                className={btn}
                onClick={() =>
                  act(async () => {
                    const r = await api<{ url: string }>(`/api/admin/users/${u.id}/reset-link`, { method: 'POST' })
                    setLink({ label: `Password reset link for ${u.email} (valid 24 hours):`, url: r.url })
                  })
                }
              >
                Reset link
              </button>
              {u.id !== me.id && (
                <>
                  <button className={btn} onClick={() => act(() => api(`/api/admin/users/${u.id}/role`, { body: { role: u.role === 'admin' ? 'member' : 'admin' } }))}>
                    {u.role === 'admin' ? 'Make member' : 'Make admin'}
                  </button>
                  <button
                    className={btn}
                    onClick={() => {
                      if (u.disabled || confirm(`Disable ${u.email}? They'll be signed out everywhere.`))
                        act(() => api(`/api/admin/users/${u.id}/${u.disabled ? 'enable' : 'disable'}`, { method: 'POST' }))
                    }}
                  >
                    {u.disabled ? 'Enable' : 'Disable'}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      </Section>}
    </div>
  )
}

// ----- Dialog -----

export function AccountDialog({
  user,
  sessionToken,
  initialTab = 'profile',
  onImported,
  onRenamed,
  onClose,
}: {
  user: CurrentUser
  sessionToken?: string
  initialTab?: Tab
  onImported: () => void
  onRenamed: () => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<Tab>(initialTab)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const tabs: [Tab, string][] = [
    ['profile', 'Profile'],
    ['devices', 'Devices'],
    ['keys', 'API keys'],
    ['import', 'Import'],
    ...(user.role === 'admin' ? ([['admin', 'Admin']] as [Tab, string][]) : []),
  ]

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/55 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="account-title" className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-bg shadow-2xl">
        <header className="flex items-center border-b border-line px-5 py-3.5">
          <h2 id="account-title" className="font-semibold">
            Account
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="ml-auto rounded-md p-1.5 text-faint hover:bg-surface hover:text-fg">
            <XIcon />
          </button>
        </header>
        <nav className="flex gap-1 border-b border-line px-3 pt-2">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`rounded-t-lg px-3 py-1.5 text-sm ${tab === id ? 'border border-b-0 border-line bg-surface text-fg' : 'text-muted hover:text-fg'}`}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="overflow-y-auto px-5 py-5">
          {tab === 'profile' && <ProfileTab user={user} onRenamed={onRenamed} />}
          {tab === 'devices' && <DevicesTab currentToken={sessionToken} />}
          {tab === 'keys' && <KeysTab />}
          {tab === 'import' && <ImportTab onImported={onImported} />}
          {tab === 'admin' && user.role === 'admin' && <AdminTab me={user} />}
        </div>
      </div>
    </div>
  )
}
