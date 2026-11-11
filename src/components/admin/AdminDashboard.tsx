// Admin dashboard (/admin): organisation analytics, people, monthly bills, invites, pricing and limits.

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import type { CurrentUser } from '../../types'
import { api } from '../../lib/auth'
import { loadCachedSettings } from '../../lib/store'
import { useTheme } from '../../lib/theme'
import { ago, bytes, compact, dayLabel, delta, duration, monthLabel, num, tzOffset, usd, usdAxis } from '../../lib/format'
import { AdminTab, CopyLink, btn, primary } from '../AccountDialog'
import { inputCls } from '../AuthPages'
import { BarChart, Heatmap, Legend, ShareBars, type Series } from './charts'

// ----- API shapes -----

interface Totals {
  requests: number
  promptTokens: number
  completionTokens: number
  cost: number
  activeUsers: number
  newUsers: number
  newChats: number
  messages: number
  avgDurationMs: number | null
}
interface Day {
  day: string
  requests: number
  promptTokens: number
  completionTokens: number
  cost: number
  activeUsers?: number
  messages?: number
  newChats?: number
}
interface SourceRow {
  source: string
  requests: number
  promptTokens: number
  completionTokens: number
  cost: number
}
interface Pricing {
  currency: 'USD'
  inputPerMTok: number
  outputPerMTok: number
}
interface Overview {
  range: { from: number; to: number; days: number }
  pricing: Pricing
  totals: Totals
  previous: Totals
  snapshot: {
    users: number
    disabledUsers: number
    admins: number
    chats: number
    messages: number
    pendingInvites: number
    apiKeys: number
    liveSessions: number
    generatingNow: number
    dbBytes: number
    filesBytes: number
    lifetimeCost: number
  }
  daily: Day[]
  bySource: SourceRow[]
  heat: { dow: number; hour: number; n: number }[]
  topUsers: { id: string; name: string; email: string; requests: number; promptTokens: number; completionTokens: number; cost: number }[]
}
interface PersonRow {
  id: string
  name: string
  email: string
  role: 'admin' | 'member'
  disabled: boolean
  createdAt: number
  chats: number
  messages: number
  requests: number
  promptTokens: number
  completionTokens: number
  cost: number
  lifetimeCost: number
  lastActiveAt: number | null
  apiKeys: number
}
interface PersonDetail {
  user: { id: string; name: string; email: string; role: 'admin' | 'member'; disabled: boolean; createdAt: number }
  totals: { requests: number; promptTokens: number; completionTokens: number; inputCost: number; outputCost: number; cost: number }
  counts: { chats: number; messages: number; sessions: number; lifetimeCost: number }
  daily: Day[]
  bySource: SourceRow[]
  keys: { id: string; name: string; prefix: string; createdAt: number; lastUsedAt: number | null; revokedAt: number | null; requests: number; cost: number }[]
}
interface Statement {
  id: string
  name: string
  email: string
  role: string
  disabled: boolean
  requests: number
  promptTokens: number
  completionTokens: number
  inputCost: number
  outputCost: number
  cost: number
}
interface Billing {
  month: string
  months: string[]
  isCurrent: boolean
  pricing: Pricing
  statements: Statement[]
  total: Omit<Statement, 'id' | 'name' | 'email' | 'role' | 'disabled'>
}
interface SettingsData {
  pricing: Pricing
  limits: { maxOutputTokens: number | null }
  history: { at: number; actor: string | null; details: { before: Record<string, unknown>; after: Record<string, unknown> } }[]
}

// ----- Pieces -----

const TOKENS: Series[] = [
  { key: 'promptTokens', label: 'Input', color: 'var(--series-1)' },
  { key: 'completionTokens', label: 'Output', color: 'var(--series-2)' },
]
const one = (key: string, label: string): Series[] => [{ key, label, color: 'var(--series-1)' }]
const SOURCE_LABEL: Record<string, string> = { chat: 'Chat (app)', api: 'API keys (/v1)', agent: 'Coding agents (qt-code)', runner: 'Runner' }
const RANGES = [
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
  [365, '12 months'],
] as const
type TabId = 'overview' | 'people' | 'billing' | 'invites' | 'settings'
const TABS: [TabId, string][] = [
  ['overview', 'Overview'],
  ['people', 'People'],
  ['billing', 'Billing'],
  ['invites', 'Invites'],
  ['settings', 'Pricing & limits'],
]

function Card({ title, subtitle, action, children, className = '' }: { title?: string; subtitle?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-2xl border border-line bg-sidebar p-4 ${className}`}>
      {(title || action) && (
        <div className="mb-3 flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 basis-64">
            {title && <h3 className="text-sm font-medium">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-xs text-faint">{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

function Stat({ label, value, sub, d }: { label: string; value: string; sub?: ReactNode; d?: { text: string; up: boolean } | null }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-sidebar p-4">
      <div className="truncate text-xs text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
      <div className="mt-1 flex min-h-4 items-center gap-1.5 text-xs text-faint">
        {d && (
          <span className={`inline-flex items-center gap-0.5 font-medium ${d.text === 'new' || d.text === 'no change' ? 'text-muted' : d.up ? 'text-success' : 'text-danger'}`}>
            <span aria-hidden>{d.text === 'new' || d.text === 'no change' ? '' : d.up ? '▲' : '▼'}</span>
            {d.text}
          </span>
        )}
        {sub}
      </div>
    </div>
  )
}

function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-sm">
      {options.map(([v, label]) => (
        <button
          key={String(v)}
          onClick={() => onChange(v)}
          className={`rounded-md px-2.5 py-1 whitespace-nowrap ${v === value ? 'bg-bg font-medium text-fg shadow-sm' : 'text-muted hover:text-fg'}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function useLoad<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const reload = useCallback(async () => {
    if (!url) return
    setLoading(true)
    try {
      setData(await api<T>(url))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [url])
  useEffect(() => {
    reload()
  }, [reload])
  return { data, error, loading, reload }
}

const daysData = (rows: Day[], keys: (keyof Day)[]) => rows.map((d) => ({ key: d.day, values: Object.fromEntries(keys.map((k) => [k, Number(d[k] ?? 0)])) }))

function RoleBadge({ role, disabled }: { role: string; disabled?: boolean }) {
  return (
    <>
      {role === 'admin' && <span className="rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent uppercase">Admin</span>}
      {disabled && <span className="rounded-md bg-danger/15 px-1.5 py-0.5 text-[10px] font-medium text-danger uppercase">Disabled</span>}
    </>
  )
}

// ----- Overview -----

function OverviewTab({ days, openPerson }: { days: number; openPerson: (id: string) => void }) {
  const { data, error, reload } = useLoad<Overview>(`/api/admin/analytics?days=${days}&tz=${tzOffset()}`)
  useEffect(() => {
    const t = setInterval(reload, 60_000)
    return () => clearInterval(t)
  }, [reload])
  if (error) return <p className="text-sm text-danger">{error}</p>
  if (!data) return <p className="text-sm text-faint">Loading…</p>
  const { totals: t, previous: p, snapshot: s } = data
  const vs = `vs previous ${days === 365 ? '12 months' : `${days} days`}`
  const tokensTotal = t.promptTokens + t.completionTokens
  const sum = (k: keyof Day) => data.daily.reduce((a, d) => a + Number(d[k] ?? 0), 0)

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Revenue (billed usage)" value={usd(t.cost)} d={delta(t.cost, p.cost)} sub={vs} />
        <Stat label="Active people" value={num(t.activeUsers)} d={delta(t.activeUsers, p.activeUsers)} sub={`of ${num(s.users)} accounts`} />
        <Stat label="Messages sent" value={num(t.messages)} d={delta(t.messages, p.messages)} sub={`${num(t.newChats)} new chats`} />
        <Stat label="Model requests" value={num(t.requests)} d={delta(t.requests, p.requests)} sub={`avg reply ${duration(t.avgDurationMs)}`} />
        <Stat label="Input tokens" value={compact(t.promptTokens)} d={delta(t.promptTokens, p.promptTokens)} sub={usd((t.promptTokens * data.pricing.inputPerMTok) / 1e6)} />
        <Stat label="Output tokens" value={compact(t.completionTokens)} d={delta(t.completionTokens, p.completionTokens)} sub={usd((t.completionTokens * data.pricing.outputPerMTok) / 1e6)} />
        <Stat label="Tokens per active person" value={t.activeUsers ? compact(tokensTotal / t.activeUsers) : '—'} sub={t.activeUsers ? `${usd(t.cost / t.activeUsers)} each` : undefined} />
        <Stat label="New accounts" value={num(t.newUsers)} d={delta(t.newUsers, p.newUsers)} sub={`${num(s.pendingInvites)} invites pending`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Tokens per day" subtitle={`${compact(tokensTotal)} tokens in this period`}>
          <div className="mb-2">
            <Legend series={TOKENS} values={{ promptTokens: compact(t.promptTokens), completionTokens: compact(t.completionTokens) }} />
          </div>
          <BarChart data={daysData(data.daily, ['promptTokens', 'completionTokens'])} series={TOKENS} format={compact} labelOf={dayLabel} />
        </Card>
        <Card title="Revenue per day" subtitle={`${usd(sum('cost'))} in this period · ${usd(s.lifetimeCost)} all time`}>
          <BarChart data={daysData(data.daily, ['cost'])} series={one('cost', 'Revenue')} format={usdAxis} labelOf={dayLabel} height={196} />
        </Card>
        <Card title="Active people per day" subtitle="People who got at least one reply or API response">
          <BarChart data={daysData(data.daily, ['activeUsers'])} series={one('activeUsers', 'Active people')} format={compact} labelOf={dayLabel} />
        </Card>
        <Card title="Messages per day" subtitle="Messages people sent in chats">
          <BarChart data={daysData(data.daily, ['messages'])} series={one('messages', 'Messages')} format={compact} labelOf={dayLabel} />
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Top people" subtitle="By billed usage in this period" className="lg:col-span-2">
          {data.topUsers.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[480px] text-sm">
                <thead className="text-xs text-faint">
                  <tr>
                    <th className="pb-2 text-left font-normal">Person</th>
                    <th className="pb-2 text-right font-normal">Requests</th>
                    <th className="pb-2 text-right font-normal">Input</th>
                    <th className="pb-2 text-right font-normal">Output</th>
                    <th className="pb-2 text-right font-normal">Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line tabular-nums">
                  {data.topUsers.map((u) => (
                    <tr key={u.id} className="cursor-pointer hover:bg-surface/60" onClick={() => openPerson(u.id)}>
                      <td className="py-2 pr-2">
                        <div className="truncate">{u.name || u.email}</div>
                        <div className="truncate text-xs text-faint">{u.email}</div>
                      </td>
                      <td className="py-2 text-right">{num(u.requests)}</td>
                      <td className="py-2 text-right">{compact(u.promptTokens)}</td>
                      <td className="py-2 text-right">{compact(u.completionTokens)}</td>
                      <td className="py-2 text-right font-medium">{usd(u.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-faint">No usage in this period</p>
          )}
        </Card>
        <Card title="Where usage comes from" subtitle="Billed usage by source">
          <ShareBars
            rows={data.bySource.map((r) => ({ label: SOURCE_LABEL[r.source] ?? r.source, value: r.cost, note: `${num(r.requests)} req · ${compact(r.promptTokens + r.completionTokens)} tok` }))}
            format={usd}
          />
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="When people use it" subtitle="Model requests by weekday and hour, in your time zone" className="lg:col-span-2">
          <Heatmap cells={data.heat} />
        </Card>
        <Card title="Right now">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            {(
              [
                ['Replies being written', num(s.generatingNow)],
                ['People signed in', num(s.liveSessions)],
                ['Accounts', `${num(s.users)}${s.disabledUsers ? ` (${s.disabledUsers} disabled)` : ''}`],
                ['Admins', num(s.admins)],
                ['Chats', num(s.chats)],
                ['Messages', num(s.messages)],
                ['Active API keys', num(s.apiKeys)],
                ['Pending invites', num(s.pendingInvites)],
                ['Database', bytes(s.dbBytes)],
                ['Uploaded files', bytes(s.filesBytes)],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="truncate text-xs text-faint">{k}</dt>
                <dd className="font-medium tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-faint">
            Pricing: {usd(data.pricing.inputPerMTok)} / 1M input · {usd(data.pricing.outputPerMTok)} / 1M output tokens
          </p>
        </Card>
      </div>
    </div>
  )
}

// ----- People -----

type SortKey = 'name' | 'cost' | 'requests' | 'promptTokens' | 'completionTokens' | 'messages' | 'chats' | 'lastActiveAt' | 'createdAt'

function PeopleTab({ days, openPerson, version }: { days: number; openPerson: (id: string) => void; version: number }) {
  const { data, error, reload } = useLoad<{ users: PersonRow[] }>(`/api/admin/analytics/users?days=${days}&tz=${tzOffset()}`)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'cost', desc: true })
  useEffect(() => {
    if (version) reload()
  }, [version, reload])
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = (data?.users ?? []).filter((u) => !needle || u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle))
    const dir = sort.desc ? -1 : 1
    return [...list].sort((a, b) => {
      const x = a[sort.key] ?? 0
      const y = b[sort.key] ?? 0
      return (typeof x === 'string' ? x.localeCompare(String(y)) : Number(x) - Number(y)) * dir
    })
  }, [data, q, sort])
  if (error) return <p className="text-sm text-danger">{error}</p>
  if (!data) return <p className="text-sm text-faint">Loading…</p>

  const Th = ({ k, children, left }: { k: SortKey; children: ReactNode; left?: boolean }) => (
    <th className={`px-3 py-2 font-normal ${left ? 'text-left' : 'text-right'}`}>
      <button className={`inline-flex items-center gap-1 hover:text-fg ${sort.key === k ? 'text-fg' : ''}`} onClick={() => setSort((s) => ({ key: k, desc: s.key === k ? !s.desc : k !== 'name' }))}>
        {children}
        {sort.key === k && <span aria-hidden>{sort.desc ? '↓' : '↑'}</span>}
      </button>
    </th>
  )
  const total = rows.reduce((a, r) => a + r.cost, 0)

  return (
    <Card
      title={`People (${data.users.length})`}
      subtitle={`Usage columns cover the selected period · ${usd(total)} total${q ? ' for the filtered list' : ''}. Click someone for details and actions.`}
      action={
        <div className="w-full sm:w-64">
          <input className={inputCls} placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      }
    >
      <div className="-mx-4 overflow-x-auto">
        <table className="w-full min-w-[860px] text-sm">
          <thead className="border-y border-line text-xs text-faint">
            <tr>
              <Th k="name" left>
                Person
              </Th>
              <Th k="lastActiveAt">Last active</Th>
              <Th k="chats">Chats</Th>
              <Th k="messages">Messages</Th>
              <Th k="requests">Requests</Th>
              <Th k="promptTokens">Input tok</Th>
              <Th k="completionTokens">Output tok</Th>
              <Th k="cost">Cost</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line tabular-nums">
            {rows.map((u) => (
              <tr key={u.id} className="cursor-pointer hover:bg-surface/60" onClick={() => openPerson(u.id)}>
                <td className="px-3 py-2.5">
                  <div className={`flex items-center gap-1.5 ${u.disabled ? 'text-faint' : ''}`}>
                    <span className="truncate">{u.name || '—'}</span>
                    <RoleBadge role={u.role} disabled={u.disabled} />
                  </div>
                  <div className="truncate text-xs text-faint">{u.email}</div>
                </td>
                <td className="px-3 py-2.5 text-right text-muted">{ago(u.lastActiveAt)}</td>
                <td className="px-3 py-2.5 text-right">{num(u.chats)}</td>
                <td className="px-3 py-2.5 text-right">{num(u.messages)}</td>
                <td className="px-3 py-2.5 text-right">{num(u.requests)}</td>
                <td className="px-3 py-2.5 text-right">{compact(u.promptTokens)}</td>
                <td className="px-3 py-2.5 text-right">{compact(u.completionTokens)}</td>
                <td className="px-3 py-2.5 text-right">
                  <div className="font-medium">{usd(u.cost)}</div>
                  <div className="text-xs text-faint">{usd(u.lifetimeCost)} all time</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function PersonDrawer({ id, days, me, onClose, onChanged }: { id: string; days: number; me: CurrentUser; onClose: () => void; onChanged: () => void }) {
  const { data, error, reload } = useLoad<PersonDetail>(`/api/admin/analytics/users/${id}?days=${days}&tz=${tzOffset()}`)
  const [link, setLink] = useState<{ label: string; url: string } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const act = async (fn: () => Promise<unknown>) => {
    setActionError(null)
    try {
      await fn()
    } catch (e) {
      setActionError((e as Error).message)
    }
    reload()
    onChanged()
  }
  const u = data?.user
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={onClose}>
      <aside className="h-full w-full max-w-xl overflow-y-auto border-l border-line bg-bg p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-lg font-semibold">{u ? u.name || u.email : 'Loading…'}</h2>
              {u && <RoleBadge role={u.role} disabled={u.disabled} />}
            </div>
            {u && (
              <p className="truncate text-sm text-muted">
                {u.email} · joined {new Date(u.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
              </p>
            )}
          </div>
          <button className={btn} onClick={onClose}>
            Close
          </button>
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
        {data && u && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
              <Stat label={`Cost (${days} d)`} value={usd(data.totals.cost)} sub={`${usd(data.counts.lifetimeCost)} all time`} />
              <Stat label="Input tokens" value={compact(data.totals.promptTokens)} sub={usd(data.totals.inputCost)} />
              <Stat label="Output tokens" value={compact(data.totals.completionTokens)} sub={usd(data.totals.outputCost)} />
            </div>
            <Card title="Tokens per day">
              <div className="mb-2">
                <Legend series={TOKENS} />
              </div>
              <BarChart data={daysData(data.daily, ['promptTokens', 'completionTokens'])} series={TOKENS} format={compact} labelOf={dayLabel} height={150} />
            </Card>
            <div className="grid grid-cols-2 gap-4">
              <Card title="By source">
                <ShareBars rows={data.bySource.map((r) => ({ label: SOURCE_LABEL[r.source] ?? r.source, value: r.cost, note: `${num(r.requests)} req` }))} format={usd} />
              </Card>
              <Card title="Account">
                <dl className="space-y-1.5 text-sm">
                  {(
                    [
                      ['Chats', num(data.counts.chats)],
                      ['Messages (all time)', num(data.counts.messages)],
                      ['Requests (period)', num(data.totals.requests)],
                      ['Signed-in devices', num(data.counts.sessions)],
                    ] as const
                  ).map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-2">
                      <dt className="text-muted">{k}</dt>
                      <dd className="tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
              </Card>
            </div>
            <Card title={`API keys (${data.keys.filter((k) => !k.revokedAt).length} active)`}>
              {data.keys.length ? (
                <ul className="divide-y divide-line text-sm">
                  {data.keys.map((k) => (
                    <li key={k.id} className={`flex items-center gap-3 py-2 ${k.revokedAt ? 'text-faint' : ''}`}>
                      <div className="min-w-0 flex-1">
                        <div className="truncate">
                          {k.name} <span className="font-mono text-xs text-faint">{k.prefix}…</span>
                          {k.revokedAt ? ' · revoked' : ''}
                        </div>
                        <div className="text-xs text-faint">Last used {ago(k.lastUsedAt)}</div>
                      </div>
                      <div className="text-right tabular-nums">
                        <div>{usd(k.cost)}</div>
                        <div className="text-xs text-faint">{num(k.requests)} req</div>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-faint">No API keys</p>
              )}
            </Card>
            <Card title="Actions">
              <div className="flex flex-wrap gap-2">
                <button
                  className={btn}
                  onClick={() =>
                    act(async () => {
                      const r = await api<{ url: string }>(`/api/admin/users/${u.id}/reset-link`, { method: 'POST' })
                      setLink({ label: `Password reset link for ${u.email} (valid 24 hours):`, url: r.url })
                    })
                  }
                >
                  Password reset link
                </button>
                {u.id !== me.id && (
                  <>
                    <button className={btn} onClick={() => act(() => api(`/api/admin/users/${u.id}/role`, { body: { role: u.role === 'admin' ? 'member' : 'admin' } }))}>
                      {u.role === 'admin' ? 'Make member' : 'Make admin'}
                    </button>
                    <button
                      className={`${btn} ${u.disabled ? '' : 'text-danger'}`}
                      onClick={() => {
                        if (u.disabled || confirm(`Disable ${u.email}? They'll be signed out everywhere and their API keys stop working.`))
                          act(() => api(`/api/admin/users/${u.id}/${u.disabled ? 'enable' : 'disable'}`, { method: 'POST' }))
                      }}
                    >
                      {u.disabled ? 'Enable account' : 'Disable account'}
                    </button>
                  </>
                )}
              </div>
              {actionError && <p className="mt-2 text-sm text-danger">{actionError}</p>}
              {link && (
                <div className="mt-3">
                  <CopyLink {...link} />
                </div>
              )}
            </Card>
          </div>
        )}
      </aside>
    </div>
  )
}

// ----- Billing -----

function csvCell(v: string | number) {
  const s = String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function BillingTab() {
  const [month, setMonth] = useState<string | null>(null)
  const { data, error } = useLoad<Billing>(`/api/admin/billing?tz=${tzOffset()}${month ? `&month=${month}` : ''}`)
  const [hideZero, setHideZero] = useState(true)
  if (error) return <p className="text-sm text-danger">{error}</p>
  if (!data) return <p className="text-sm text-faint">Loading…</p>
  const rows = data.statements.filter((s) => !hideZero || s.requests > 0)

  const download = () => {
    const head = ['Name', 'Email', 'Requests', 'Input tokens', 'Output tokens', 'Input cost (USD)', 'Output cost (USD)', 'Total (USD)']
    const lines = [head, ...data.statements.map((s) => [s.name, s.email, s.requests, s.promptTokens, s.completionTokens, s.inputCost.toFixed(6), s.outputCost.toFixed(6), s.cost.toFixed(6)])]
    lines.push(['Total', '', data.total.requests, data.total.promptTokens, data.total.completionTokens, data.total.inputCost.toFixed(6), data.total.outputCost.toFixed(6), data.total.cost.toFixed(6)])
    const blob = new Blob([lines.map((l) => l.map(csvCell).join(',')).join('\n') + '\n'], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `qt-chat-bill-${data.month}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={`${monthLabel(data.month)}${data.isCurrent ? ' (so far)' : ''}`} value={usd(data.total.cost)} sub={`${rows.filter((r) => r.cost > 0).length} people billed`} />
        <Stat label="Input" value={compact(data.total.promptTokens)} sub={usd(data.total.inputCost)} />
        <Stat label="Output" value={compact(data.total.completionTokens)} sub={usd(data.total.outputCost)} />
        <Stat label="Requests" value={num(data.total.requests)} />
      </div>
      <Card
        title="Monthly statement"
        subtitle={
          <>
            Each request is charged at the prices in effect when it ran (currently {usd(data.pricing.inputPerMTok)} per 1M input and {usd(data.pricing.outputPerMTok)} per 1M
            output tokens). Months follow your time zone.
          </>
        }
        action={
          <div className="flex shrink-0 items-center gap-2">
            <select className={`${inputCls} w-auto`} value={data.month} onChange={(e) => setMonth(e.target.value)}>
              {data.months.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
            <button className={btn} onClick={download}>
              Download CSV
            </button>
          </div>
        }
      >
        <label className="mb-2 flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" checked={hideZero} onChange={(e) => setHideZero(e.target.checked)} /> Hide people with no usage
        </label>
        <div className="-mx-4 overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-y border-line text-xs text-faint">
              <tr>
                <th className="px-3 py-2 text-left font-normal">Person</th>
                <th className="px-3 py-2 text-right font-normal">Requests</th>
                <th className="px-3 py-2 text-right font-normal">Input tokens</th>
                <th className="px-3 py-2 text-right font-normal">Output tokens</th>
                <th className="px-3 py-2 text-right font-normal">Input cost</th>
                <th className="px-3 py-2 text-right font-normal">Output cost</th>
                <th className="px-3 py-2 text-right font-normal">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular-nums">
              {rows.map((s) => (
                <tr key={s.id}>
                  <td className="px-3 py-2.5">
                    <div className="truncate">{s.name || '—'}</div>
                    <div className="truncate text-xs text-faint">{s.email}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right">{num(s.requests)}</td>
                  <td className="px-3 py-2.5 text-right">{num(s.promptTokens)}</td>
                  <td className="px-3 py-2.5 text-right">{num(s.completionTokens)}</td>
                  <td className="px-3 py-2.5 text-right">{usd(s.inputCost)}</td>
                  <td className="px-3 py-2.5 text-right">{usd(s.outputCost)}</td>
                  <td className="px-3 py-2.5 text-right font-medium">{usd(s.cost)}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-xs text-faint">
                    No usage this month
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot className="border-t border-line font-medium tabular-nums">
              <tr>
                <td className="px-3 py-2.5">Total</td>
                <td className="px-3 py-2.5 text-right">{num(data.total.requests)}</td>
                <td className="px-3 py-2.5 text-right">{num(data.total.promptTokens)}</td>
                <td className="px-3 py-2.5 text-right">{num(data.total.completionTokens)}</td>
                <td className="px-3 py-2.5 text-right">{usd(data.total.inputCost)}</td>
                <td className="px-3 py-2.5 text-right">{usd(data.total.outputCost)}</td>
                <td className="px-3 py-2.5 text-right">{usd(data.total.cost)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>
    </div>
  )
}

// ----- Pricing & limits -----

function SettingsTab() {
  const { data, error, reload } = useLoad<SettingsData>('/api/admin/settings')
  const [inP, setInP] = useState('')
  const [outP, setOutP] = useState('')
  const [cap, setCap] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => {
    if (!data) return
    setInP(String(data.pricing.inputPerMTok))
    setOutP(String(data.pricing.outputPerMTok))
    setCap(data.limits.maxOutputTokens == null ? '' : String(data.limits.maxOutputTokens))
  }, [data])
  if (error) return <p className="text-sm text-danger">{error}</p>
  if (!data) return <p className="text-sm text-faint">Loading…</p>

  const save = async (body: unknown) => {
    setMsg(null)
    try {
      await api('/api/admin/settings', { method: 'PUT', body })
      setMsg({ ok: true, text: 'Saved. Applies to requests from now on.' })
      reload()
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    }
  }
  const savePricing = (e: FormEvent) => {
    e.preventDefault()
    save({ pricing: { inputPerMTok: Number(inP), outputPerMTok: Number(outP) } })
  }
  const saveLimits = (e: FormEvent) => {
    e.preventDefault()
    save({ limits: { maxOutputTokens: cap.trim() === '' ? null : Number(cap) } })
  }
  const i = Number(inP) || 0
  const o = Number(outP) || 0
  const example = (pin: number, pout: number) => usd((pin * i + pout * o) / 1e6)

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Pricing" subtitle="What people are charged, in US dollars per 1 million tokens. Changes apply to new requests; past usage keeps the price it was charged at.">
        <form onSubmit={savePricing} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1.5">
              <span className="text-sm text-muted">Input (prompt) · $ per 1M</span>
              <input className={inputCls} type="number" min={0} step="0.01" required value={inP} onChange={(e) => setInP(e.target.value)} />
            </label>
            <label className="space-y-1.5">
              <span className="text-sm text-muted">Output (reply) · $ per 1M</span>
              <input className={inputCls} type="number" min={0} step="0.01" required value={outP} onChange={(e) => setOutP(e.target.value)} />
            </label>
          </div>
          <div className="rounded-xl border border-line bg-surface/60 p-3 text-xs text-muted">
            <div className="mb-1 font-medium text-fg">At these prices</div>
            <div>A short question and answer (2k in, 500 out): {example(2000, 500)}</div>
            <div>A long chat turn with a document (30k in, 2k out): {example(30000, 2000)}</div>
            <div>1,000 typical replies (5k in, 1k out each): {example(5_000_000, 1_000_000)}</div>
          </div>
          <button className={primary}>Save pricing</button>
        </form>
      </Card>
      <Card title="Limits" subtitle="Applies to everyone, in the app and on the /v1 API.">
        <form onSubmit={saveLimits} className="space-y-3">
          <label className="block space-y-1.5">
            <span className="text-sm text-muted">Max output tokens per reply</span>
            <input className={inputCls} type="number" min={16} max={131072} step={1} placeholder="No cap (each person's own setting, up to 131,072)" value={cap} onChange={(e) => setCap(e.target.value)} />
          </label>
          <p className="text-xs text-faint">
            People still choose their own limit in Settings → Max tokens per answer; this caps it. Leave empty for no cap. Thinking counts toward output tokens, so very low caps can
            cut answers off.
          </p>
          <button className={primary}>Save limits</button>
        </form>
      </Card>
      {msg && <p className={`text-sm lg:col-span-2 ${msg.ok ? 'text-success' : 'text-danger'}`}>{msg.text}</p>}
      <Card title="Change history" className="lg:col-span-2">
        {data.history.length ? (
          <ul className="divide-y divide-line text-sm">
            {data.history.map((h, k) => (
              <li key={k} className="flex flex-wrap gap-x-3 py-2">
                <span className="text-muted">{new Date(h.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                <span>{h.actor ?? 'Someone'}</span>
                <span className="text-muted">
                  {Object.keys(h.details?.after ?? {})
                    .filter((key) => key !== 'currency' && h.details.before?.[key] !== h.details.after[key])
                    .map((key) => `${key}: ${h.details.before?.[key] ?? 'none'} → ${h.details.after[key] ?? 'none'}`)
                    .join(', ')}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-faint">No changes yet. Launch pricing: $0.15 per 1M input and $0.50 per 1M output tokens.</p>
        )}
      </Card>
    </div>
  )
}

// ----- Page -----

function readPref<T>(key: string, fallback: T, ok: (v: unknown) => boolean): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null')
    return ok(v) ? (v as T) : fallback
  } catch {
    return fallback
  }
}

export default function AdminDashboard({ user }: { user: CurrentUser }) {
  const initialTab = (window.location.hash.slice(1) as TabId) || 'overview'
  const [tab, setTabState] = useState<TabId>(TABS.some(([id]) => id === initialTab) ? initialTab : 'overview')
  const [days, setDaysState] = useState<number>(() => readPref('qt:admin-days', 30, (v) => RANGES.some(([d]) => d === v)))
  const [person, setPerson] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  useTheme(loadCachedSettings().theme)
  const setTab = (t: TabId) => {
    setTabState(t)
    history.replaceState(null, '', `#${t}`)
  }
  const setDays = (d: number) => {
    setDaysState(d)
    try {
      localStorage.setItem('qt:admin-days', JSON.stringify(d))
    } catch {
      // per-viewer convenience only
    }
  }
  useEffect(() => {
    document.title = 'Admin · qt-chat'
  }, [])

  if (user.role !== 'admin') {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div>
          <p className="text-sm text-muted">The admin dashboard is only for admins.</p>
          <a href="/" className="mt-2 inline-block text-sm text-accent hover:underline">
            Back to chats
          </a>
        </div>
      </div>
    )
  }

  const showRange = tab === 'overview' || tab === 'people'
  return (
    <div className="h-full overflow-y-auto bg-bg">
      <header className="sticky top-0 z-20 border-b border-line bg-bg/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 pt-3 sm:px-6">
          <a href="/" className="text-sm text-muted hover:text-fg">
            ← Chats
          </a>
          <h1 className="text-base font-semibold">Admin dashboard</h1>
          <div className="ml-auto">{showRange && <Segmented value={days} options={RANGES} onChange={setDays} />}</div>
        </div>
        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 sm:px-6">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`border-b-2 px-3 py-2.5 text-sm whitespace-nowrap ${tab === id ? 'border-accent font-medium text-fg' : 'border-transparent text-muted hover:text-fg'}`}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6">
        {tab === 'overview' && <OverviewTab days={days} openPerson={setPerson} />}
        {tab === 'people' && <PeopleTab days={days} openPerson={setPerson} version={version} />}
        {tab === 'billing' && <BillingTab />}
        {tab === 'invites' && (
          <div className="max-w-2xl">
            <AdminTab me={user} only="invites" />
          </div>
        )}
        {tab === 'settings' && <SettingsTab />}
      </main>
      {person && <PersonDrawer id={person} days={days} me={user} onClose={() => setPerson(null)} onChanged={() => setVersion((v) => v + 1)} />}
    </div>
  )
}
