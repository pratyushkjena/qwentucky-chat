// Admin dashboard data: organisation analytics, per-person usage, monthly bills, pricing and limits.
//
//   GET /api/admin/analytics?days=30&tz=-330         overview for the last N days (tz = Date#getTimezoneOffset())
//   GET /api/admin/analytics/users?days=30&tz=-330   everyone, with usage in the range and lifetime cost
//   GET /api/admin/analytics/users/:id?days=30&tz=   one person: daily usage, by source, by API key
//   GET /api/admin/billing?month=2026-11&tz=-330     what each person owes for a calendar month
//   GET /api/admin/settings, PUT /api/admin/settings pricing + limits (changes are audited)
//   GET /api/admin/qt-code?days=30&tz=               qt-code: paired computers, who uses it, daily agent usage
//   GET /api/admin/active                            who is active right now: qt-work sessions, coding agents,
//                                                    chat replies, and usage in the last 15 minutes
//   GET /api/me/usage?tz=-330                        a person's own usage and cost (any signed-in user)
//
// Days and months are counted in the viewer's time zone. Costs use the prices stored on each usage event.

import fs from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { config } from '../config.ts'
import { sqlite } from '../db/index.ts'
import { agentGateStats } from '../agentGate.ts'
import { activeGenerationCount, activeGenerationsByUser } from '../generate.ts'
import { jsonError } from '../model.ts'
import { getLimits, getPricing, setLimits, setPricing } from '../usage.ts'
import { audit } from './accounts.ts'
import { workSessionsOverview } from './work.ts'

const DAY = 86_400_000
const COST = '(coalesce(prompt_tokens,0) * price_in + coalesce(completion_tokens,0) * price_out) / 1e6'

/** Viewer's offset in minutes, as Date#getTimezoneOffset() returns it (UTC+5:30 = -330). */
const tzOf = (v: string | undefined) => {
  const n = Number(v)
  return Number.isFinite(n) && Math.abs(n) <= 14 * 60 ? Math.round(n) : 0
}
const daysOf = (v: string | undefined) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(731, Math.max(1, Math.round(n))) : 30
}
/** UTC ms of local midnight that starts the day containing `t`. */
const localMidnight = (t: number, tz: number) => Math.floor((t - tz * 60_000) / DAY) * DAY + tz * 60_000
/** SQLite expression: local calendar day (YYYY-MM-DD) of a ms timestamp column. */
const dayExpr = (col: string) => `strftime('%Y-%m-%d', (${col} / 1000) - (@tz * 60), 'unixepoch')`
const dayKey = (t: number, tz: number) => new Date(t - tz * 60_000).toISOString().slice(0, 10)

function range(days: number, tz: number) {
  const to = Date.now()
  const from = localMidnight(to, tz) - (days - 1) * DAY
  return { from, to, prevFrom: from - days * DAY, prevTo: from, days }
}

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

function totals(from: number, to: number): Totals {
  const u = sqlite
    .prepare(
      `select count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens, coalesce(sum(completion_tokens),0) completionTokens,
              coalesce(sum(${COST}),0) cost, count(distinct user_id) activeUsers,
              avg(case when source = 'chat' then duration_ms end) avgDurationMs
       from usage_events where at >= ? and at < ?`,
    )
    .get(from, to) as Omit<Totals, 'newUsers' | 'newChats' | 'messages'>
  const one = (q: string) => (sqlite.prepare(q).get(from, to) as { n: number }).n
  return {
    ...u,
    avgDurationMs: u.avgDurationMs == null ? null : Math.round(u.avgDurationMs),
    newUsers: one(`select count(*) n from user where created_at >= ? and created_at < ?`),
    newChats: one(`select count(*) n from conversations where created_at >= ? and created_at < ?`),
    messages: one(`select count(*) n from messages where role = 'user' and created_at >= ? and created_at < ?`),
  }
}

function dirBytes(dir: string): number {
  let n = 0
  const walk = (d: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) n += fs.statSync(p).size
    }
  }
  walk(dir)
  return n
}
const fileBytes = (p: string) => {
  try {
    return fs.statSync(p).size
  } catch {
    return 0
  }
}

export const analyticsRoutes = new Hono<AppEnv>()

analyticsRoutes.use('/api/admin/*', async (c, next) => {
  if (c.get('user')?.role !== 'admin') return jsonError(403, 'forbidden', 'Admins only')
  await next()
})

/** API keys created by `qt-code login` are named "qt-code · <computer>". */
const QT_KEY_PREFIX = 'qt-code · '

analyticsRoutes.get('/api/admin/qt-code', (c) => {
  const tz = tzOf(c.req.query('tz'))
  const r = range(daysOf(c.req.query('days')), tz)
  const p = { tz, from: r.from, to: r.to }
  const agent = `source = 'agent'`

  const sumRange = (from: number, to: number) =>
    sqlite
      .prepare(
        `select count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens, coalesce(sum(completion_tokens),0) completionTokens,
                coalesce(sum(${COST}),0) cost, count(distinct user_id) people
         from usage_events where ${agent} and at >= ? and at < ?`,
      )
      .get(from, to) as { requests: number; promptTokens: number; completionTokens: number; cost: number; people: number }
  const work = (from: number, to: number) =>
    (sqlite.prepare(`select count(*) n from work_sessions where created_at >= ? and created_at < ?`).get(from, to) as { n: number }).n

  const days = sqlite
    .prepare(
      `select ${dayExpr('at')} day, count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens,
              coalesce(sum(completion_tokens),0) completionTokens, count(distinct user_id) people
       from usage_events where ${agent} and at >= @from and at < @to group by day`,
    )
    .all(p) as { day: string; requests: number; promptTokens: number; completionTokens: number; people: number }[]
  const byDay = new Map(days.map((d) => [d.day, d]))
  const daily = Array.from({ length: r.days }, (_, i) => {
    const day = dayKey(r.from + i * DAY + DAY / 2, tz)
    const d = byDay.get(day)
    return { day, requests: d?.requests ?? 0, promptTokens: d?.promptTokens ?? 0, completionTokens: d?.completionTokens ?? 0, people: d?.people ?? 0 }
  })

  // Every paired computer, with its usage in the range.
  const devices = (
    sqlite
      .prepare(
        `select k.id, k.name, k.prefix, k.created_at createdAt, k.last_used_at lastUsedAt, k.revoked_at revokedAt,
                u.id userId, u.name userName, u.email userEmail,
                coalesce(e.requests,0) requests, coalesce(e.tokens,0) tokens, coalesce(e.cost,0) cost
         from api_keys k join user u on u.id = k.user_id
         left join (select api_key_id, count(*) requests, coalesce(sum(prompt_tokens),0) + coalesce(sum(completion_tokens),0) tokens,
                           coalesce(sum(${COST}),0) cost
                    from usage_events where ${agent} and at >= @from and at < @to group by api_key_id) e on e.api_key_id = k.id
         where k.name like @prefix
         order by (k.revoked_at is not null), coalesce(k.last_used_at, k.created_at) desc`,
      )
      .all({ ...p, prefix: `${QT_KEY_PREFIX}%` }) as {
      id: string
      name: string
      prefix: string
      createdAt: number
      lastUsedAt: number | null
      revokedAt: number | null
      userId: string
      userName: string
      userEmail: string
      requests: number
      tokens: number
      cost: number
    }[]
  ).map(({ name, ...d }) => ({ ...d, computer: name.slice(QT_KEY_PREFIX.length) || name }))

  // Who uses it most, across all their computers (and other agent clients on their personal keys).
  const people = sqlite
    .prepare(
      `select u.id, u.name, u.email, count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens,
              coalesce(sum(completion_tokens),0) completionTokens, coalesce(sum(${COST}),0) cost, max(e.at) lastAt,
              count(distinct e.api_key_id) devices
       from usage_events e join user u on u.id = e.user_id
       where ${agent} and e.at >= @from and e.at < @to group by u.id order by cost desc limit 50`,
    )
    .all(p) as { id: string; name: string; email: string; requests: number; promptTokens: number; completionTokens: number; cost: number; lastAt: number; devices: number }[]
  const remote = new Map(
    (sqlite.prepare(`select user_id userId, count(*) n from work_sessions where created_at >= @from and created_at < @to group by user_id`).all(p) as { userId: string; n: number }[]).map(
      (x) => [x.userId, x.n],
    ),
  )

  const live = workSessionsOverview(0).filter((s) => s.status !== 'ended')
  const otherClients = (
    sqlite
      .prepare(
        `select count(*) n from usage_events e left join api_keys k on k.id = e.api_key_id
         where e.${agent} and e.at >= @from and e.at < @to and (k.name is null or k.name not like @prefix)`,
      )
      .get({ ...p, prefix: `${QT_KEY_PREFIX}%` }) as { n: number }
  ).n

  return c.json({
    totals: { ...sumRange(r.from, r.to), remoteSessions: work(r.from, r.to) },
    previous: { ...sumRange(r.prevFrom, r.prevTo), remoteSessions: work(r.prevFrom, r.prevTo) },
    devicesActive: devices.filter((d) => !d.revokedAt).length,
    devicesUsed: devices.filter((d) => d.requests > 0).length,
    otherClientRequests: otherClients,
    daily,
    // A computer paired twice has two keys; only its most recently used one is marked live.
    devices: devices.map((d) => {
      const newest = devices
        .filter((o) => o.userId === d.userId && o.computer === d.computer && !o.revokedAt)
        .sort((x, y) => (y.lastUsedAt ?? y.createdAt) - (x.lastUsedAt ?? x.createdAt))[0]
      return { ...d, live: newest?.id === d.id && live.some((s) => s.userId === d.userId && s.hostname === d.computer) }
    }),
    people: people.map((x) => ({ ...x, remoteSessions: remote.get(x.id) ?? 0 })),
  })
})

const ACTIVE_WINDOW_MS = 15 * 60_000

analyticsRoutes.get('/api/admin/active', (c) => {
  const now = Date.now()
  const sessions = workSessionsOverview(60 * 60_000)
  const gate = agentGateStats()
  const generating = activeGenerationsByUser()
  const recent = sqlite
    .prepare(
      `select user_id userId, source, count(*) requests, coalesce(sum(prompt_tokens),0) + coalesce(sum(completion_tokens),0) tokens,
              max(at) lastAt
       from usage_events where at >= ? group by user_id, source`,
    )
    .all(now - ACTIVE_WINDOW_MS) as { userId: string; source: string; requests: number; tokens: number; lastAt: number }[]
  const signedIn = sqlite
    .prepare(`select user_id userId, max(updated_at) lastAt from session where expires_at > ? and updated_at >= ? group by user_id`)
    .all(now, now - ACTIVE_WINDOW_MS) as { userId: string; lastAt: number }[]

  type Person = {
    id: string
    chatGenerating: number
    agentRunning: number
    agentQueued: number
    workSessions: number
    requests: Record<string, number>
    tokens: number
    lastActiveAt: number | null
  }
  const people = new Map<string, Person>()
  const person = (id: string) => {
    let p = people.get(id)
    if (!p) {
      p = { id, chatGenerating: 0, agentRunning: 0, agentQueued: 0, workSessions: 0, requests: {}, tokens: 0, lastActiveAt: null }
      people.set(id, p)
    }
    return p
  }
  const seen = (p: Person, at: number | null | undefined) => {
    if (at && (!p.lastActiveAt || at > p.lastActiveAt)) p.lastActiveAt = at
  }
  for (const [id, n] of generating) person(id).chatGenerating = n
  for (const [id, n] of Object.entries(gate.perUser)) person(id).agentRunning = n
  for (const [id, n] of Object.entries(gate.waitingPerUser)) person(id).agentQueued = n
  for (const s of sessions) {
    if (s.status === 'ended') continue
    const p = person(s.userId)
    p.workSessions++
    seen(p, s.lastSeenAt)
  }
  for (const r of recent) {
    const p = person(r.userId)
    p.requests[r.source] = (p.requests[r.source] ?? 0) + r.requests
    p.tokens += r.tokens
    seen(p, r.lastAt)
  }
  for (const s of signedIn) seen(person(s.userId), s.lastAt)

  const ids = [...people.keys()]
  const names = new Map(
    ids.length
      ? (sqlite.prepare(`select id, name, email from user where id in (${ids.map(() => '?').join(',')})`).all(...ids) as { id: string; name: string; email: string }[]).map(
          (u) => [u.id, u],
        )
      : [],
  )
  return c.json({
    at: now,
    windowMinutes: ACTIVE_WINDOW_MS / 60_000,
    totals: {
      workSessionsLive: sessions.filter((s) => s.status !== 'ended').length,
      workSessionsWaiting: sessions.filter((s) => s.status === 'waiting').length,
      chatGenerating: activeGenerationCount(),
      agentRunning: gate.active,
      agentQueued: gate.waiting,
      peopleActive: people.size,
    },
    limits: gate.limits,
    sessions,
    people: [...people.values()]
      .map((p) => ({ ...p, name: names.get(p.id)?.name ?? '', email: names.get(p.id)?.email ?? '' }))
      .sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0)),
  })
})

analyticsRoutes.get('/api/admin/analytics', (c) => {
  const tz = tzOf(c.req.query('tz'))
  const r = range(daysOf(c.req.query('days')), tz)
  const p = { tz, from: r.from, to: r.to }

  const usageDays = sqlite
    .prepare(
      `select ${dayExpr('at')} day, count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens,
              coalesce(sum(completion_tokens),0) completionTokens, coalesce(sum(${COST}),0) cost, count(distinct user_id) activeUsers
       from usage_events where at >= @from and at < @to group by day`,
    )
    .all(p) as { day: string; requests: number; promptTokens: number; completionTokens: number; cost: number; activeUsers: number }[]
  const msgDays = sqlite
    .prepare(`select ${dayExpr('created_at')} day, count(*) n from messages where role = 'user' and created_at >= @from and created_at < @to group by day`)
    .all(p) as { day: string; n: number }[]
  const chatDays = sqlite
    .prepare(`select ${dayExpr('created_at')} day, count(*) n from conversations where created_at >= @from and created_at < @to group by day`)
    .all(p) as { day: string; n: number }[]
  const byDay = new Map(usageDays.map((d) => [d.day, d]))
  const msgs = new Map(msgDays.map((d) => [d.day, d.n]))
  const chats = new Map(chatDays.map((d) => [d.day, d.n]))
  const daily = Array.from({ length: r.days }, (_, i) => {
    const day = dayKey(r.from + i * DAY + DAY / 2, tz)
    const u = byDay.get(day)
    return {
      day,
      requests: u?.requests ?? 0,
      promptTokens: u?.promptTokens ?? 0,
      completionTokens: u?.completionTokens ?? 0,
      cost: u?.cost ?? 0,
      activeUsers: u?.activeUsers ?? 0,
      messages: msgs.get(day) ?? 0,
      newChats: chats.get(day) ?? 0,
    }
  })

  const bySource = sqlite
    .prepare(
      `select source, count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens, coalesce(sum(completion_tokens),0) completionTokens,
              coalesce(sum(${COST}),0) cost from usage_events where at >= @from and at < @to group by source order by cost desc`,
    )
    .all(p)

  // When people use it: requests by local weekday (0 = Sunday) and hour.
  const heat = sqlite
    .prepare(
      `select cast(strftime('%w', (at / 1000) - (@tz * 60), 'unixepoch') as integer) dow,
              cast(strftime('%H', (at / 1000) - (@tz * 60), 'unixepoch') as integer) hour, count(*) n
       from usage_events where at >= @from and at < @to group by dow, hour`,
    )
    .all(p) as { dow: number; hour: number; n: number }[]

  const topUsers = sqlite
    .prepare(
      `select u.id, u.name, u.email, count(*) requests, coalesce(sum(e.prompt_tokens),0) promptTokens,
              coalesce(sum(e.completion_tokens),0) completionTokens, coalesce(sum(${COST.replace(/(prompt_tokens|completion_tokens|price_in|price_out)/g, 'e.$1')}),0) cost
       from usage_events e join user u on u.id = e.user_id where e.at >= @from and e.at < @to
       group by u.id order by cost desc limit 8`,
    )
    .all(p)

  const count = (q: string) => (sqlite.prepare(q).get() as { n: number }).n
  const now = Date.now()
  return c.json({
    range: { from: r.from, to: r.to, days: r.days },
    pricing: getPricing(),
    totals: totals(r.from, r.to),
    previous: totals(r.prevFrom, r.prevTo),
    snapshot: {
      users: count(`select count(*) n from user`),
      disabledUsers: count(`select count(*) n from user where banned = 1`),
      admins: count(`select count(*) n from user where role = 'admin'`),
      chats: count(`select count(*) n from conversations`),
      messages: count(`select count(*) n from messages`),
      pendingInvites: (sqlite.prepare(`select count(*) n from invites where used_at is null and revoked_at is null and expires_at > ?`).get(now) as { n: number }).n,
      apiKeys: count(`select count(*) n from api_keys where revoked_at is null`),
      liveSessions: (sqlite.prepare(`select count(distinct user_id) n from session where expires_at > ?`).get(now) as { n: number }).n,
      generatingNow: activeGenerationCount(),
      dbBytes: fileBytes(config.databasePath) + fileBytes(`${config.databasePath}-wal`),
      filesBytes: dirBytes(config.filesDir),
      lifetimeCost: (sqlite.prepare(`select coalesce(sum(${COST}),0) n from usage_events`).get() as { n: number }).n,
    },
    daily,
    bySource,
    heat,
    topUsers,
  })
})

analyticsRoutes.get('/api/admin/analytics/users', (c) => {
  const tz = tzOf(c.req.query('tz'))
  const r = range(daysOf(c.req.query('days')), tz)
  const rows = sqlite
    .prepare(
      `select u.id, u.name, u.email, coalesce(u.role,'member') role, coalesce(u.banned,0) disabled, u.created_at createdAt,
         (select count(*) from conversations c where c.user_id = u.id) chats,
         (select count(*) from messages m join conversations c on c.id = m.conversation_id
            where c.user_id = u.id and m.role = 'user' and m.created_at >= @from and m.created_at < @to) messages,
         coalesce(e.requests,0) requests, coalesce(e.promptTokens,0) promptTokens, coalesce(e.completionTokens,0) completionTokens,
         coalesce(e.cost,0) cost,
         (select coalesce(sum(${COST}),0) from usage_events x where x.user_id = u.id) lifetimeCost,
         max(coalesce((select max(at) from usage_events x where x.user_id = u.id),0),
             coalesce((select max(updated_at) from session s where s.user_id = u.id),0)) lastActiveAt,
         (select count(*) from api_keys k where k.user_id = u.id and k.revoked_at is null) apiKeys
       from user u
       left join (select user_id, count(*) requests, sum(prompt_tokens) promptTokens, sum(completion_tokens) completionTokens,
                         sum(${COST}) cost
                  from usage_events where at >= @from and at < @to group by user_id) e on e.user_id = u.id
       order by cost desc, u.created_at`,
    )
    .all({ from: r.from, to: r.to }) as Record<string, unknown>[]
  return c.json({
    range: { from: r.from, to: r.to, days: r.days },
    users: rows.map((u) => ({ ...u, disabled: Boolean(u.disabled), lastActiveAt: (u.lastActiveAt as number) || null })),
  })
})

analyticsRoutes.get('/api/admin/analytics/users/:id', (c) => {
  const tz = tzOf(c.req.query('tz'))
  const r = range(daysOf(c.req.query('days')), tz)
  const id = c.req.param('id')
  const who = sqlite.prepare(`select id, name, email, coalesce(role,'member') role, coalesce(banned,0) disabled, created_at createdAt from user where id = ?`).get(id) as
    | Record<string, unknown>
    | undefined
  if (!who) return jsonError(404, 'forbidden', 'User not found')
  const p = { tz, from: r.from, to: r.to, id }
  const rows = sqlite
    .prepare(
      `select ${dayExpr('at')} day, count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens,
              coalesce(sum(completion_tokens),0) completionTokens, coalesce(sum(${COST}),0) cost
       from usage_events where user_id = @id and at >= @from and at < @to group by day`,
    )
    .all(p) as { day: string; requests: number; promptTokens: number; completionTokens: number; cost: number }[]
  const byDay = new Map(rows.map((d) => [d.day, d]))
  const daily = Array.from({ length: r.days }, (_, i) => {
    const day = dayKey(r.from + i * DAY + DAY / 2, tz)
    const u = byDay.get(day)
    return { day, requests: u?.requests ?? 0, promptTokens: u?.promptTokens ?? 0, completionTokens: u?.completionTokens ?? 0, cost: u?.cost ?? 0 }
  })
  const bySource = sqlite
    .prepare(
      `select source, count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens, coalesce(sum(completion_tokens),0) completionTokens,
              coalesce(sum(${COST}),0) cost from usage_events where user_id = @id and at >= @from and at < @to group by source order by cost desc`,
    )
    .all(p)
  const keys = sqlite
    .prepare(
      `select k.id, k.name, k.prefix, k.created_at createdAt, k.last_used_at lastUsedAt, k.revoked_at revokedAt,
              count(e.id) requests, coalesce(sum(${COST.replace(/(prompt_tokens|completion_tokens|price_in|price_out)/g, 'e.$1')}),0) cost
       from api_keys k left join usage_events e on e.api_key_id = k.id and e.at >= @from and e.at < @to
       where k.user_id = @id group by k.id order by k.created_at desc`,
    )
    .all(p)
  const counts = sqlite
    .prepare(
      `select (select count(*) from conversations where user_id = @id) chats,
              (select count(*) from messages m join conversations c on c.id = m.conversation_id where c.user_id = @id) messages,
              (select count(*) from session where user_id = @id and expires_at > @now) sessions,
              (select coalesce(sum(${COST}),0) from usage_events where user_id = @id) lifetimeCost`,
    )
    .get({ id, now: Date.now() })
  return c.json({ user: { ...who, disabled: Boolean(who.disabled) }, range: { from: r.from, to: r.to, days: r.days }, totals: totalsFor(id, r.from, r.to), counts, daily, bySource, keys })
})

function totalsFor(userId: string, from: number, to: number) {
  return sqlite
    .prepare(
      `select count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens, coalesce(sum(completion_tokens),0) completionTokens,
              coalesce(sum(prompt_tokens * price_in) / 1e6, 0) inputCost, coalesce(sum(completion_tokens * price_out) / 1e6, 0) outputCost,
              coalesce(sum(${COST}),0) cost
       from usage_events where user_id = ? and at >= ? and at < ?`,
    )
    .get(userId, from, to) as { requests: number; promptTokens: number; completionTokens: number; inputCost: number; outputCost: number; cost: number }
}

/** [from, to) in UTC ms for a local calendar month 'YYYY-MM'. */
function monthRange(month: string, tz: number) {
  const [y, m] = month.split('-').map(Number)
  return { from: Date.UTC(y, m - 1, 1) + tz * 60_000, to: Date.UTC(y, m, 1) + tz * 60_000 }
}
const monthKey = (t: number, tz: number) => new Date(t - tz * 60_000).toISOString().slice(0, 7)

analyticsRoutes.get('/api/admin/billing', (c) => {
  const tz = tzOf(c.req.query('tz'))
  const current = monthKey(Date.now(), tz)
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(c.req.query('month') ?? '') ? c.req.query('month')! : current
  const { from, to } = monthRange(month, tz)
  const first = (sqlite.prepare(`select min(at) t from usage_events`).get() as { t: number | null }).t ?? Date.now()
  const months: string[] = []
  for (let k = current; k >= monthKey(first, tz) && months.length < 36; ) {
    months.push(k)
    const [y, m] = k.split('-').map(Number)
    k = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
  }
  const rows = sqlite
    .prepare(
      `select u.id, u.name, u.email, coalesce(u.role,'member') role, coalesce(u.banned,0) disabled,
              count(e.id) requests, coalesce(sum(e.prompt_tokens),0) promptTokens, coalesce(sum(e.completion_tokens),0) completionTokens,
              coalesce(sum(e.prompt_tokens * e.price_in) / 1e6, 0) inputCost, coalesce(sum(e.completion_tokens * e.price_out) / 1e6, 0) outputCost
       from user u left join usage_events e on e.user_id = u.id and e.at >= ? and e.at < ?
       group by u.id order by (inputCost + outputCost) desc, u.name`,
    )
    .all(from, to) as { inputCost: number; outputCost: number; disabled: number }[]
  const statements = rows.map((r) => ({ ...r, disabled: Boolean(r.disabled), cost: r.inputCost + r.outputCost }))
  const sum = (k: 'requests' | 'promptTokens' | 'completionTokens' | 'inputCost' | 'outputCost' | 'cost') =>
    statements.reduce((a, r) => a + ((r as unknown as Record<string, number>)[k] ?? 0), 0)
  return c.json({
    month,
    months: months.length ? months : [current],
    isCurrent: month === current,
    from,
    to,
    pricing: getPricing(),
    statements,
    total: {
      requests: sum('requests'),
      promptTokens: sum('promptTokens'),
      completionTokens: sum('completionTokens'),
      inputCost: sum('inputCost'),
      outputCost: sum('outputCost'),
      cost: sum('cost'),
    },
  })
})

analyticsRoutes.get('/api/admin/settings', (c) => {
  const history = sqlite
    .prepare(
      `select a.at, a.details, u.name actor from audit_log a left join user u on u.id = a.actor_id
       where a.action in ('pricing.update', 'limits.update') order by a.id desc limit 20`,
    )
    .all() as { at: number; details: string; actor: string | null }[]
  return c.json({
    pricing: getPricing(),
    limits: getLimits(),
    history: history.map((h) => ({ ...h, details: JSON.parse(h.details ?? 'null') })),
  })
})

analyticsRoutes.put('/api/admin/settings', async (c) => {
  const admin = c.get('user')!
  const body = (await c.req.json().catch(() => ({}))) as { pricing?: Record<string, unknown>; limits?: Record<string, unknown> }
  try {
    if (body.pricing) {
      const before = getPricing()
      const after = setPricing(body.pricing)
      if (before.inputPerMTok !== after.inputPerMTok || before.outputPerMTok !== after.outputPerMTok)
        audit(admin.id, 'pricing.update', null, { before, after }, c.req.raw)
    }
    if (body.limits) {
      const before = getLimits()
      const after = setLimits(body.limits)
      if (before.maxOutputTokens !== after.maxOutputTokens) audit(admin.id, 'limits.update', null, { before, after }, c.req.raw)
    }
  } catch (e) {
    return jsonError(400, 'upstream', (e as Error).message)
  }
  return c.json({ pricing: getPricing(), limits: getLimits() })
})

// ----- A person's own usage -----

export const myUsageRoutes = new Hono<AppEnv>()

myUsageRoutes.get('/api/me/usage', (c) => {
  const me = c.get('user')!.id
  const tz = tzOf(c.req.query('tz'))
  const now = Date.now()
  const r = range(30, tz)
  const rows = sqlite
    .prepare(
      `select source, count(*) requests, coalesce(sum(prompt_tokens),0) promptTokens, coalesce(sum(completion_tokens),0) completionTokens,
              coalesce(sum(${COST}),0) cost from usage_events where user_id = ? and at >= ? and at < ? group by source`,
    )
    .all(me, r.from, r.to) as { source: string; requests: number; promptTokens: number; completionTokens: number; cost: number }[]
  const total = { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 }
  const bySource: Record<string, typeof total> = {}
  for (const s of rows) {
    bySource[s.source] = { requests: s.requests, promptTokens: s.promptTokens, completionTokens: s.completionTokens, cost: s.cost }
    for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += s[k]
  }
  // This month and the five before it.
  const months: { month: string; requests: number; promptTokens: number; completionTokens: number; cost: number }[] = []
  let k = monthKey(now, tz)
  for (let i = 0; i < 6; i++) {
    const { from, to } = monthRange(k, tz)
    const t = totalsFor(me, from, to)
    months.push({ month: k, requests: t.requests, promptTokens: t.promptTokens, completionTokens: t.completionTokens, cost: t.cost })
    const [y, m] = k.split('-').map(Number)
    k = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
  }
  return c.json({ days: 30, total, bySource, months, pricing: getPricing(), limits: getLimits() })
})
