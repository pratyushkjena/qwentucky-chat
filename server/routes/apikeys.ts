// Personal API keys and the public OpenAI-compatible API.
//
//   GET/POST /api/me/keys, DELETE /api/me/keys/:id     manage your keys (signed in)
//   GET /v1/models, POST /v1/chat/completions, POST /v1/completions
//        -> the model server, with `Authorization: Bearer qt-...` (a personal key). Usage is logged per user.
//
// The model server's own key (MODEL_API_KEY) is still accepted on /v1 as a legacy key, attributed to the first
// admin, so clients set up before personal keys keep working. Create a personal key and switch to it.

import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { randomToken, sha256 } from '../auth.ts'
import { modelEnv } from '../config.ts'
import { db, schema } from '../db/index.ts'
import { jsonError, resolveModel } from '../model.ts'
import { audit } from './accounts.ts'

const { apiKeys, user, usageEvents } = schema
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

apiKeyRoutes.post('/api/me/keys', async (c) => {
  const u = c.get('user')!
  const body = (await c.req.json().catch(() => ({}))) as { name?: string }
  const name = String(body.name ?? '').trim().slice(0, 60) || 'API key'
  const count = db.select({ id: apiKeys.id }).from(apiKeys).where(and(eq(apiKeys.userId, u.id), isNull(apiKeys.revokedAt))).all().length
  if (count >= MAX_KEYS) return jsonError(400, 'upstream', `You can have at most ${MAX_KEYS} keys. Revoke one first.`)
  const key = `qt-${randomToken(24)}`
  const id = randomToken(9)
  db.insert(apiKeys).values({ id, userId: u.id, name, hash: sha256(key), prefix: key.slice(0, 7) }).run()
  audit(u.id, 'apikey.create', id, { name }, c.req.raw)
  // The full key is shown once; only its hash is stored.
  return c.json({ id, name, key, prefix: key.slice(0, 7) })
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

apiKeyRoutes.get('/api/me/usage', (c) => {
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000)
  const rows = db
    .select({ source: usageEvents.source, prompt: usageEvents.promptTokens, completion: usageEvents.completionTokens })
    .from(usageEvents)
    .where(and(eq(usageEvents.userId, c.get('user')!.id), gt(usageEvents.at, since)))
    .all()
  const total = { requests: 0, promptTokens: 0, completionTokens: 0 }
  const bySource: Record<string, typeof total> = {}
  for (const r of rows) {
    for (const t of [total, (bySource[r.source] ??= { requests: 0, promptTokens: 0, completionTokens: 0 })]) {
      t.requests++
      t.promptTokens += r.prompt ?? 0
      t.completionTokens += r.completion ?? 0
    }
  }
  return c.json({ days: 30, total, bySource })
})

// ----- /v1 (key auth) -----

const openaiError = (status: number, message: string, type = 'invalid_request_error') =>
  new Response(JSON.stringify({ error: { message, type, code: status } }), { status, headers: { 'Content-Type': 'application/json' } })

/** user id for a bearer key, or null. */
function authenticate(header: string | undefined): { userId: string; keyId: string | null } | null {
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

function logUsage(userId: string, promptTokens: number | undefined, completionTokens: number | undefined, durationMs: number) {
  try {
    db.insert(usageEvents).values({ userId, promptTokens: promptTokens ?? null, completionTokens: completionTokens ?? null, durationMs, source: 'api' }).run()
  } catch (e) {
    console.error('usage log failed', e)
  }
}

/** Pass the response through unchanged while picking up the token usage (JSON or the last SSE usage chunk). */
function meter(upstream: Response, userId: string, t0: number): ReadableStream<Uint8Array> | null {
  if (!upstream.body) return null
  const decoder = new TextDecoder()
  let tail = ''
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined
  const scan = (text: string) => {
    tail = (tail + text).slice(-16384)
    // Take the last complete "usage": {...} object (it can contain nested objects, e.g. prompt_tokens_details).
    for (let i = tail.lastIndexOf('"usage"'); i >= 0; i = tail.lastIndexOf('"usage"', i - 1)) {
      const start = tail.indexOf('{', i)
      if (start < 0) continue
      let depth = 0
      for (let j = start; j < tail.length; j++) {
        if (tail[j] === '{') depth++
        else if (tail[j] === '}' && --depth === 0) {
          try {
            const u = JSON.parse(tail.slice(start, j + 1))
            if (typeof u?.completion_tokens === 'number') usage = u
          } catch {
            // not JSON after all
          }
          break
        }
      }
      if (usage) return
    }
  }
  return upstream.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctrl) {
        scan(decoder.decode(chunk, { stream: true }))
        ctrl.enqueue(chunk)
      },
      flush() {
        logUsage(userId, usage?.prompt_tokens, usage?.completion_tokens, Math.round(performance.now() - t0))
      },
    }),
  )
}

export const v1Routes = new Hono<AppEnv>()

v1Routes.use('/v1/*', async (c, next) => {
  const who = authenticate(c.req.header('authorization'))
  if (!who) return openaiError(401, 'Invalid or missing API key. Create a personal key in qt-chat under Account → API keys.', 'authentication_error')
  if (who.keyId) db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, who.keyId)).run()
  c.set('user', null)
  c.set('apiUserId', who.userId)
  await next()
})

async function forwardV1(req: Request, subpath: string, userId: string): Promise<Response> {
  const env = modelEnv()
  if (!env.baseUrl || !env.apiKey) return openaiError(503, 'The model server is not configured.', 'server_error')
  let body: string | undefined
  if (req.method === 'POST') {
    try {
      const json = (await req.json()) as Record<string, unknown>
      if (!json.model) json.model = await resolveModel(env)
      // Ask for usage on streams so it can be logged (harmless for clients that ignore it).
      if (json.stream === true) json.stream_options = { include_usage: true, ...(json.stream_options as object) }
      body = JSON.stringify(json)
    } catch {
      return openaiError(400, 'Request body must be JSON.')
    }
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
    if (req.signal.aborted) return new Response(null, { status: 499 })
    return openaiError(502, "Can't reach the model server.", 'server_error')
  }
  const headers = new Headers({
    'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  })
  if (!upstream.ok || req.method !== 'POST') return new Response(upstream.body, { status: upstream.status, headers })
  return new Response(meter(upstream, userId, t0), { status: upstream.status, headers })
}

v1Routes.get('/v1/models', (c) => forwardV1(c.req.raw, '/models', c.get('apiUserId')!))
v1Routes.post('/v1/chat/completions', (c) => forwardV1(c.req.raw, '/chat/completions', c.get('apiUserId')!))
v1Routes.post('/v1/completions', (c) => forwardV1(c.req.raw, '/completions', c.get('apiUserId')!))
v1Routes.all('/v1/*', () => openaiError(404, 'Not found. Available: GET /v1/models, POST /v1/chat/completions, POST /v1/completions.'))
