// The qt-chat API as a Hono app. server/index.ts serves it (plus the built frontend) in production;
// in development Vite proxies /api and /local to it.

import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'
import { auth, type Session, type SessionUser } from './auth.ts'
import { config } from './config.ts'
import { sqlite } from './db/index.ts'
import { generateRoutes } from './generate.ts'
import { signInLockout } from './lockout.ts'
import { jsonError, modelRoutes } from './model.ts'
import { adminRoutes, inviteRoutes } from './routes/accounts.ts'
import { analyticsRoutes, myUsageRoutes } from './routes/analytics.ts'
import { apiKeyRoutes, v1Routes } from './routes/apikeys.ts'
import { chatRoutes } from './routes/chats.ts'
import { deviceCliRoutes, deviceRoutes } from './routes/device.ts'
import { downloadRoutes } from './routes/downloads.ts'
import { workBridgeRoutes, workRoutes } from './routes/work.ts'

export type AppEnv = {
  Variables: {
    user: SessionUser | null
    session: Session['session'] | null
    /** Owner of the API key on /v1 requests. */
    apiUserId?: string
    apiCaller?: { userId: string; keyId: string | null }
  }
}

const allowedOrigins = new Set([config.publicUrl, ...config.extraOrigins])

/** Browser requests that change data must come from our own pages. */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin')
  if (!origin) return true // non-browser clients; they still need a session cookie
  if (allowedOrigins.has(origin)) return true
  try {
    return new URL(origin).host === req.headers.get('host')
  } catch {
    return false
  }
}

export function createApp() {
  const app = new Hono<AppEnv>()

  app.use('*', async (c, next) => {
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'same-origin')
    // A route may relax this (qt-work PDF previews are framed by our own page).
    if (!c.res.headers.has('X-Frame-Options')) c.header('X-Frame-Options', 'DENY')
  })

  app.get('/healthz', (c) => {
    try {
      sqlite.prepare('select 1').get()
      return c.json({ ok: true })
    } catch {
      return c.json({ ok: false }, 503)
    }
  })

  // Uploads (images inline as base64) can be large; everything else is small.
  app.use('/api/*', bodyLimit({ maxSize: 64 * 1024 * 1024, onError: () => jsonError(413, 'upstream', 'Request too large') }))
  app.use('/work/bridge/*', bodyLimit({ maxSize: 16 * 1024 * 1024, onError: () => jsonError(413, 'upstream', 'Request too large') }))
  app.use('/device/*', bodyLimit({ maxSize: 16 * 1024, onError: () => jsonError(413, 'upstream', 'Request too large') }))
  app.use('/v1/*', bodyLimit({ maxSize: 64 * 1024 * 1024, onError: () => jsonError(413, 'upstream', 'Request too large') }))
  app.use('/local/*', bodyLimit({ maxSize: 2 * 1024 * 1024, onError: () => jsonError(413, 'upstream', 'Request too large') }))

  // CSRF: Better Auth checks its own routes; ours require same-origin + JSON for anything that writes.
  app.use('*', async (c, next) => {
    const p = c.req.path
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)
    if (write && (p.startsWith('/api/') || p.startsWith('/local/')) && !p.startsWith('/api/auth/')) {
      if (!sameOrigin(c.req.raw)) return jsonError(403, 'forbidden', 'Cross-origin requests are not allowed')
      const ct = c.req.header('content-type') ?? ''
      const hasBody = c.req.header('content-length') !== '0' && c.req.method !== 'DELETE'
      if (hasBody && !ct.includes('application/json')) return jsonError(415, 'forbidden', 'Expected application/json')
    }
    await next()
  })

  app.use('/api/auth/sign-in/email', signInLockout)
  app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw))

  // Load the session (if any) for our own routes.
  app.use('*', async (c, next) => {
    const p = c.req.path
    if (p.startsWith('/api/') || p.startsWith('/local/')) {
      const s = await auth.api.getSession({ headers: c.req.raw.headers })
      c.set('user', s?.user ?? null)
      c.set('session', s?.session ?? null)
    }
    await next()
  })

  app.route('/', inviteRoutes)
  app.route('/', v1Routes) // API-key auth, no cookies
  app.route('/', deviceCliRoutes) // CLI sign-in (qt-code login): public, secret device code
  app.route('/', downloadRoutes) // qt-code installer and packages: public
  app.route('/', workBridgeRoutes) // qt-work bridge from `qt --remote`: API-key auth

  // Everything below needs a signed-in, enabled account (invite pages excepted).
  const requireUser = createMiddleware<AppEnv>(async (c, next) => {
    if (c.req.path.startsWith('/api/invites/')) return next()
    const u = c.get('user')
    if (!u) return jsonError(401, 'auth', 'Please sign in.')
    if (u.banned) return jsonError(403, 'forbidden', 'This account has been disabled.')
    await next()
  })
  app.use('/api/*', requireUser)
  app.use('/local/*', requireUser)

  app.route('/', chatRoutes)
  app.route('/', generateRoutes)
  app.route('/', apiKeyRoutes)
  app.route('/', deviceRoutes)
  app.route('/', workRoutes)
  app.route('/', myUsageRoutes)
  app.route('/', analyticsRoutes)
  app.route('/', adminRoutes)
  app.route('/', modelRoutes)

  app.all('/api/*', () => jsonError(404, 'forbidden', 'Not found'))
  app.all('/local/*', () => jsonError(404, 'forbidden', 'Not found'))

  app.onError((err, c) => {
    console.error(`${c.req.method} ${c.req.path}:`, err)
    return jsonError(500, 'upstream', 'Internal server error')
  })

  return app
}
