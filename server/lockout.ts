// Per-account lockout: after too many failed sign-ins for one email (from any IP), refuse further attempts for a
// while. Complements Better Auth's per-IP rate limit, which can't stop guesses spread over many addresses.
// In memory: a restart clears it, which is acceptable for a single-process server.

import { createMiddleware } from 'hono/factory'
import type { AppEnv } from './app.ts'
import { jsonError } from './model.ts'

const MAX_FAILURES = 10
const WINDOW_MS = 15 * 60 * 1000
const LOCK_MS = 15 * 60 * 1000

const failures = new Map<string, { count: number; first: number; lockedUntil: number }>()

export const signInLockout = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method !== 'POST' || c.req.path !== '/api/auth/sign-in/email') return next()
  let email = ''
  try {
    email = String(((await c.req.raw.clone().json()) as { email?: string }).email ?? '').trim().toLowerCase()
  } catch {
    return next()
  }
  const now = Date.now()
  const f = failures.get(email)
  if (f && f.lockedUntil > now) {
    const mins = Math.ceil((f.lockedUntil - now) / 60_000)
    return jsonError(429, 'forbidden', `Too many failed sign-ins for this account. Try again in ${mins} minute${mins === 1 ? '' : 's'}, or ask an admin for a reset link.`)
  }
  await next()
  if (c.res.status === 401) {
    const cur = f && now - f.first < WINDOW_MS ? f : { count: 0, first: now, lockedUntil: 0 }
    cur.count++
    if (cur.count >= MAX_FAILURES) {
      cur.lockedUntil = now + LOCK_MS
      cur.count = 0
      cur.first = now
      console.warn(`sign-in: locked ${email} for ${LOCK_MS / 60_000} min after ${MAX_FAILURES} failures`)
    }
    failures.set(email, cur)
  } else if (c.res.ok) failures.delete(email)
})

// Forget stale entries now and then.
setInterval(() => {
  const now = Date.now()
  for (const [k, v] of failures) if (v.lockedUntil < now && now - v.first > WINDOW_MS) failures.delete(k)
}, 10 * 60 * 1000).unref()
