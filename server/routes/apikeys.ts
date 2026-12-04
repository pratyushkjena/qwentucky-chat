// Personal API keys and the public OpenAI-compatible API.
//
//   GET/POST /api/me/keys, DELETE /api/me/keys/:id     manage your keys (signed in)
//   GET /v1/models, POST /v1/chat/completions, POST /v1/completions
//        -> the model server, with `Authorization: Bearer qt-...` (a personal key). Usage is logged per user.
//        Coding agents (qt-code sends X-QT-Client) are logged as source 'agent' and pass a concurrency gate
//        (server/agentGate.ts).
//
// The model server's own key (MODEL_API_KEY) is still accepted on /v1 as a legacy key, attributed to the first
// admin, so clients set up before personal keys keep working. Create a personal key and switch to it.

import { and, asc, desc, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { randomToken, sha256 } from '../auth.ts'
import { modelEnv } from '../config.ts'
import { db, schema } from '../db/index.ts'
import { jsonError, resolveModel } from '../model.ts'
import { audit } from './accounts.ts'
import { meterStream, prepareModelRequest, recordUsage } from '../usage.ts'
import { acquireAgentSlot, isAgentRequest } from '../agentGate.ts'

const { apiKeys, user } = schema
const MAX_KEYS = 20

// ----- Managing keys -----

export const apiKeyRoutes = new Hono<AppEnv>()

apiKeyRoutes.get('/api/me/keys', (c) => {
  const rows = db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.userId, c.get('user')!.id), isNull(apiKeys.revokedAt)))
    .orderBy(desc(apiKeys.createdAt))
    .all()
  return c.json(rows.map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, createdAt: k.createdAt.getTime(), lastUsedAt: k.lastUsedAt?.getTime() ?? null })))
})

/** Make a personal key. The full key is returned once; only its hash is stored. */
export function createApiKey(userId: string, name: string): { id: string; key: string; prefix: string } | { error: string } {
  const count = db.select({ id: apiKeys.id }).from(apiKeys).where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt))).all().length
  if (count >= MAX_KEYS) return { error: `You can have at most ${MAX_KEYS} keys. Revoke one under Account → API keys first.` }
  const key = `qt-${randomToken(24)}`
  const id = randomToken(9)
  db.insert(apiKeys).values({ id, userId, name, hash: sha256(key), prefix: key.slice(0, 7) }).run()
  return { id, key, prefix: key.slice(0, 7) }
}

apiKeyRoutes.post('/api/me/keys', async (c) => {
  const u = c.get('user')!
  const body = (await c.req.json().catch(() => ({}))) as { name?: string }
  const name = String(body.name ?? '').trim().slice(0, 60) || 'API key'
  const created = createApiKey(u.id, name)
  if ('error' in created) return jsonError(400, 'upstream', created.error)
  audit(u.id, 'apikey.create', created.id, { name }, c.req.raw)
  return c.json({ id: created.id, name, key: created.key, prefix: created.prefix })
})

apiKeyRoutes.delete('/api/me/keys/:id', (c) => {
  const u = c.get('user')!
  const id = c.req.param('id')
  const r = db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, u.id), isNull(apiKeys.revokedAt)))
    .run()
  if (r.changes) audit(u.id, 'apikey.revoke', id, null, c.req.raw)
  return c.json({ ok: true })
})

// ----- /v1 (key auth) -----

const openaiError = (status: number, message: string, type = 'invalid_request_error') =>
  new Response(JSON.stringify({ error: { message, type, code: status } }), { status, headers: { 'Content-Type': 'application/json' } })

/** user id for a bearer key, or null. */
export function authenticate(header: string | undefined): { userId: string; keyId: string | null } | null {
  const token = /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1]
  if (!token) return null
  if (token.startsWith('qt-')) {
    const row = db
      .select({ id: apiKeys.id, userId: apiKeys.userId, banned: user.banned })
      .from(apiKeys)
      .innerJoin(user, eq(apiKeys.userId, user.id))
      .where(and(eq(apiKeys.hash, sha256(token)), isNull(apiKeys.revokedAt)))
      .get()
    if (!row || row.banned) return null
    return { userId: row.userId, keyId: row.id }
  }
  const legacy = modelEnv().apiKey
  if (legacy && token.length === legacy.length && sha256(token) === sha256(legacy)) {
    const admin = db.select({ id: user.id }).from(user).where(eq(user.role, 'admin')).orderBy(asc(user.createdAt)).get()
    return admin ? { userId: admin.id, keyId: null } : null
  }
  return null
}

export const v1Routes = new Hono<AppEnv>()

v1Routes.use('/v1/*', async (c, next) => {
  const who = authenticate(c.req.header('authorization'))
  if (!who) return openaiError(401, 'Invalid or missing API key. Create a personal key in qt-chat under Account → API keys.', 'authentication_error')
  if (who.keyId) db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, who.keyId)).run()
  c.set('user', null)
  c.set('apiUserId', who.userId)
  c.set('apiCaller', who)
  await next()
})

async function forwardV1(req: Request, subpath: string, who: { userId: string; keyId: string | null }): Promise<Response> {
  const env = modelEnv()
  if (!env.baseUrl || !env.apiKey) return openaiError(503, 'The model server is not configured.', 'server_error')
  let body: string | undefined
  if (req.method === 'POST') {
    try {
      const json = (await req.json()) as Record<string, unknown>
      if (!json.model) {
        const model = await resolveModel(env)
        if (model) json.model = model
      }
      // Admin output cap; ask for usage on streams so it can be logged (harmless for clients that ignore it).
      prepareModelRequest(json)
      body = JSON.stringify(json)
    } catch {
      return openaiError(400, 'Request body must be JSON.')
    }
  }
  // Coding agents (qt-code etc.) share a capped number of model slots so they can't crowd out chat.
  const agent = req.method === 'POST' && isAgentRequest(req)
  let release = () => {}
  if (agent) {
    const r = await acquireAgentSlot(who.userId, req.signal)
    if (!r) {
      if (req.signal.aborted) return new Response(null, { status: 499 })
      const res = openaiError(429, 'Too many coding-agent requests are running right now. Retrying shortly.', 'rate_limit_error')
      res.headers.set('Retry-After', '10')
      return res
    }
    release = r
  }
  const t0 = performance.now()
  let upstream: Response
  try {
    upstream = await fetch(`${env.baseUrl}${subpath}`, {
      method: req.method,
      headers: { Authorization: `Bearer ${env.apiKey}`, 'Content-Type': 'application/json', Accept: req.headers.get('accept') ?? '*/*' },
      body,
      signal: req.signal,
    })
  } catch {
    release()
    if (req.signal.aborted) return new Response(null, { status: 499 })
    return openaiError(502, "Can't reach the model server.", 'server_error')
  }
  const headers = new Headers({
    'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  })
  if (!upstream.ok || req.method !== 'POST' || !upstream.body) {
    // Error bodies are small; read them before freeing the slot.
    const text = upstream.body ? await upstream.text().catch(() => '') : null
    release()
    return new Response(text, { status: upstream.status, headers })
  }
  const body2 = meterStream(upstream.body, (u) => {
    release()
    recordUsage({
      userId: who.userId,
      apiKeyId: who.keyId,
      source: agent ? 'agent' : 'api',
      promptTokens: u?.prompt_tokens,
      completionTokens: u?.completion_tokens,
      durationMs: performance.now() - t0,
    })
  })
  return new Response(body2, { status: upstream.status, headers })
}

v1Routes.get('/v1/models', (c) => forwardV1(c.req.raw, '/models', c.get('apiCaller')!))
v1Routes.post('/v1/chat/completions', (c) => forwardV1(c.req.raw, '/chat/completions', c.get('apiCaller')!))
v1Routes.post('/v1/completions', (c) => forwardV1(c.req.raw, '/completions', c.get('apiCaller')!))
v1Routes.all('/v1/*', () => openaiError(404, 'Not found. Available: GET /v1/models, POST /v1/chat/completions, POST /v1/completions.'))
