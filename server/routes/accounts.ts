// Invites (public acceptance + admin management) and the minimal admin user controls Phase 1 needs.
//
//   GET  /api/invites/:token          is this invite valid? (public)
//   POST /api/invites/:token/accept   { name, email?, password } -> creates the account (public)
//   GET/POST /api/admin/invites, DELETE /api/admin/invites/:id
//   GET  /api/admin/users
//   POST /api/admin/users/:id/reset-link | disable | enable | role { role }

import { and, desc, eq, gt, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { auth, createResetLink, createUserWithPassword, MIN_PASSWORD_LENGTH, randomToken, sha256 } from '../auth.ts'
import { config } from '../config.ts'
import { db, schema } from '../db/index.ts'
import { jsonError } from '../model.ts'

const { invites, user, auditLog } = schema
const INVITE_DAYS = 7
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const clientIp = (req: Request) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null

export function audit(actorId: string | null, action: string, target: string | null, details: unknown, req?: Request) {
  db.insert(auditLog)
    .values({ actorId, action, target, details: details ?? null, ip: req ? clientIp(req) : null })
    .run()
}

function findValidInvite(token: string) {
  return db
    .select()
    .from(invites)
    .where(and(eq(invites.tokenHash, sha256(token)), isNull(invites.usedAt), isNull(invites.revokedAt), gt(invites.expiresAt, new Date())))
    .get()
}

// ----- Public -----

export const inviteRoutes = new Hono<AppEnv>()

inviteRoutes.get('/api/invites/:token', (c) => {
  const inv = findValidInvite(c.req.param('token'))
  if (!inv) return c.json({ valid: false })
  return c.json({ valid: true, email: inv.email, role: inv.role, expiresAt: inv.expiresAt.getTime(), minPasswordLength: MIN_PASSWORD_LENGTH })
})

inviteRoutes.post('/api/invites/:token/accept', async (c) => {
  const token = c.req.param('token')
  const inv = findValidInvite(token)
  if (!inv) return jsonError(410, 'forbidden', 'This invite link is invalid, used or expired. Ask an admin for a new one.')
  let body: { name?: string; email?: string; password?: string }
  try {
    body = await c.req.json()
  } catch {
    return jsonError(400, 'upstream', 'Invalid JSON')
  }
  const email = (inv.email ?? body.email ?? '').trim().toLowerCase()
  if (!EMAIL_RE.test(email)) return jsonError(400, 'upstream', 'Enter a valid email address.')
  const name = String(body.name ?? '').trim().slice(0, 100)
  if (!name) return jsonError(400, 'upstream', 'Enter your name.')
  const password = String(body.password ?? '')
  if (password.length < MIN_PASSWORD_LENGTH) return jsonError(400, 'upstream', `Use at least ${MIN_PASSWORD_LENGTH} characters for your password.`)

  // Claim the invite first so two simultaneous submissions can't both create accounts.
  const claimed = db
    .update(invites)
    .set({ usedAt: new Date() })
    .where(and(eq(invites.id, inv.id), isNull(invites.usedAt)))
    .run()
  if (claimed.changes !== 1) return jsonError(410, 'forbidden', 'This invite link has already been used.')
  try {
    const u = await createUserWithPassword({ email, name, password, role: inv.role === 'admin' ? 'admin' : 'member' })
    db.update(invites).set({ usedBy: u.id }).where(eq(invites.id, inv.id)).run()
    audit(u.id, 'invite.accept', inv.id, { email, role: inv.role }, c.req.raw)
    return c.json({ ok: true, email })
  } catch (e) {
    db.update(invites).set({ usedAt: null }).where(eq(invites.id, inv.id)).run() // release it again
    return jsonError(400, 'upstream', (e as Error).message)
  }
})

// ----- Admin -----

export const adminRoutes = new Hono<AppEnv>()

adminRoutes.use('/api/admin/*', async (c, next) => {
  if (c.get('user')?.role !== 'admin') return jsonError(403, 'forbidden', 'Admins only')
  await next()
})

adminRoutes.get('/api/admin/invites', (c) => {
  const rows = db.select().from(invites).orderBy(desc(invites.createdAt)).limit(200).all()
  const now = Date.now()
  return c.json(
    rows.map((r) => ({
      id: r.id,
      email: r.email,
      role: r.role,
      createdAt: r.createdAt.getTime(),
      expiresAt: r.expiresAt.getTime(),
      status: r.usedAt ? 'used' : r.revokedAt ? 'revoked' : r.expiresAt.getTime() < now ? 'expired' : 'pending',
    })),
  )
})

adminRoutes.post('/api/admin/invites', async (c) => {
  const admin = c.get('user')!
  const body = (await c.req.json().catch(() => ({}))) as { email?: string; role?: string }
  const email = body.email?.trim().toLowerCase() || null
  if (email && !EMAIL_RE.test(email)) return jsonError(400, 'upstream', 'Invalid email')
  const role = body.role === 'admin' ? 'admin' : 'member'
  const token = randomToken()
  const id = randomToken(9)
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 3600 * 1000)
  db.insert(invites).values({ id, tokenHash: sha256(token), email, role, createdBy: admin.id, expiresAt }).run()
  audit(admin.id, 'invite.create', id, { email, role }, c.req.raw)
  return c.json({ id, url: `${config.publicUrl}/invite/${token}`, email, role, expiresAt: expiresAt.getTime() })
})

adminRoutes.delete('/api/admin/invites/:id', (c) => {
  const id = c.req.param('id')
  db.update(invites).set({ revokedAt: new Date() }).where(and(eq(invites.id, id), isNull(invites.usedAt))).run()
  audit(c.get('user')!.id, 'invite.revoke', id, null, c.req.raw)
  return c.json({ ok: true })
})

adminRoutes.get('/api/admin/users', (c) => {
  const rows = db.select().from(user).orderBy(user.createdAt).all()
  return c.json(
    rows.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role ?? 'member',
      disabled: Boolean(u.banned),
      createdAt: u.createdAt.getTime(),
    })),
  )
})

adminRoutes.post('/api/admin/users/:id/:action', async (c) => {
  const admin = c.get('user')!
  const id = c.req.param('id')
  const action = c.req.param('action')
  const target = db.select().from(user).where(eq(user.id, id)).get()
  if (!target) return jsonError(404, 'forbidden', 'User not found')
  const ctx = await auth.$context

  if (action === 'reset-link') {
    const url = await createResetLink(id)
    audit(admin.id, 'user.reset_link', id, null, c.req.raw)
    return c.json({ url, expiresInHours: 24 })
  }
  if (id === admin.id && (action === 'disable' || action === 'role')) {
    return jsonError(400, 'forbidden', "You can't disable yourself or change your own role.")
  }
  if (action === 'disable') {
    db.update(user).set({ banned: true, banReason: 'Disabled by an admin' }).where(eq(user.id, id)).run()
    await ctx.internalAdapter.deleteUserSessions(id) // sign them out everywhere
    audit(admin.id, 'user.disable', id, null, c.req.raw)
    return c.json({ ok: true })
  }
  if (action === 'enable') {
    db.update(user).set({ banned: false, banReason: null, banExpires: null }).where(eq(user.id, id)).run()
    audit(admin.id, 'user.enable', id, null, c.req.raw)
    return c.json({ ok: true })
  }
  if (action === 'role') {
    const body = (await c.req.json().catch(() => ({}))) as { role?: string }
    if (body.role !== 'admin' && body.role !== 'member') return jsonError(400, 'upstream', 'role must be admin or member')
    db.update(user).set({ role: body.role }).where(eq(user.id, id)).run()
    audit(admin.id, 'user.role', id, { role: body.role }, c.req.raw)
    return c.json({ ok: true })
  }
  return jsonError(404, 'forbidden', 'Unknown action')
})
