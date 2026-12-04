// Signed-in routes that talk to the model server (formerly the Vite proxy plugin, server/proxy.ts).
//
//   GET  /api/models, POST /api/chat/completions, /api/completions -> `${MODEL_BASE_URL}/...` with the key attached
//   GET  /local/config      model id + search availability (never the key or URL for non-admins)
//   POST /local/tokenize    exact prompt token count for the context meter
//   POST /local/tools/:name run a web tool (web_search, fetch_page)

import { Hono } from 'hono'
import type { AppEnv } from './app.ts'
import { modelEnv, type ModelEnv } from './config.ts'
import { ensureSearxng } from './searxng.ts'
import { fetchPage, webSearch } from './tools.ts'
import { ROOT } from './config.ts'
import { meterStream, prepareModelRequest, recordUsage } from './usage.ts'

export type ErrorKind = 'auth' | 'down' | 'config' | 'upstream' | 'forbidden'

export const jsonError = (status: number, kind: ErrorKind, message: string, detail?: string) =>
  new Response(JSON.stringify({ error: { kind, status, message, detail } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

// Model ids served by each base URL, so the app follows the server when the model is swapped.
const modelCache = new Map<string, { at: number; ids: string[] }>()

async function servedModels(env: ModelEnv): Promise<string[]> {
  const hit = modelCache.get(env.baseUrl)
  if (hit && Date.now() - hit.at < 60_000) return hit.ids
  try {
    const res = await fetch(`${env.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${env.apiKey}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return []
    const json = (await res.json()) as { data?: { id: string }[] }
    const ids = (json.data ?? []).map((m) => m.id)
    modelCache.set(env.baseUrl, { at: Date.now(), ids })
    return ids
  } catch {
    return []
  }
}

/**
 * MODEL_NAME if the server serves it, otherwise the first served model.
 * '' if neither is known (the server is unreachable and MODEL_NAME is unset); callers then leave `model` out.
 */
export async function resolveModel(env: ModelEnv): Promise<string> {
  const ids = await servedModels(env)
  if (env.model && (ids.length === 0 || ids.includes(env.model))) return env.model
  return ids[0] ?? env.model
}

/** Apply MODEL_THINKING_SWITCH to a request the app built (not to /v1 requests, which are the client's own). */
export function applyThinkingSwitch(env: ModelEnv, json: Record<string, unknown>) {
  if (env.thinkingSwitch === 'none') delete json.chat_template_kwargs
}

function isDownStatus(status: number) {
  // 502/503/504 from the model server or a tunnel; 520-530 are Cloudflare origin errors.
  return status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530)
}

function upstreamMessage(text: string): string {
  try {
    const j = JSON.parse(text)
    const m = j?.error?.message ?? j?.message ?? j?.detail
    if (typeof m === 'string') return m
  } catch {
    // HTML or plain text
  }
  const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1]
  return (title ?? text).trim().slice(0, 300)
}

function describeNetworkError(err: unknown): string {
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause
  const code = cause?.code
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Host not found.'
  if (code === 'ECONNREFUSED') return 'Connection refused.'
  if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') return 'Connection timed out.'
  return cause?.message || (err as Error)?.message || 'Network error'
}

async function searchAvailable(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(1500) })).ok
  } catch {
    return false
  }
}

/** Forward one request to the model server, streaming the answer back. Aborts upstream if the client goes away. */
async function forward(req: Request, subpath: string, userId?: string): Promise<Response> {
  const env = modelEnv()
  if (!env.baseUrl) return jsonError(500, 'config', 'MODEL_BASE_URL is not set in .env on the server.')
  if (!env.apiKey) return jsonError(500, 'config', 'MODEL_API_KEY is not set in .env on the server.')

  let body: string | undefined
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (!(req.headers.get('content-type') ?? '').includes('application/json')) {
      return jsonError(415, 'forbidden', 'Expected application/json')
    }
    try {
      const json = (await req.json()) as Record<string, unknown> | null
      // Fill in the model if the client didn't pick one.
      if (json && typeof json === 'object' && !json.model) {
        const model = await resolveModel(env)
        if (model) json.model = model
      }
      if (json && typeof json === 'object') applyThinkingSwitch(env, json)
      if (json && typeof json === 'object' && userId) prepareModelRequest(json)
      body = JSON.stringify(json)
    } catch {
      return jsonError(400, 'upstream', 'Request body is not valid JSON')
    }
  }

  let upstream: Response
  try {
    upstream = await fetch(`${env.baseUrl}${subpath}`, {
      method: req.method,
      headers: {
        Authorization: `Bearer ${env.apiKey}`,
        'Content-Type': 'application/json',
        Accept: req.headers.get('accept') ?? '*/*',
      },
      body,
      signal: req.signal, // Stop / closed tab -> abort -> the model server stops generating
    })
  } catch (err) {
    if (req.signal.aborted) return new Response(null, { status: 499 })
    return jsonError(502, 'down', "Can't reach the model server.", describeNetworkError(err))
  }

  if (!upstream.ok) {
    const detail = upstreamMessage(await upstream.text().catch(() => ''))
    if (upstream.status === 404) modelCache.delete(env.baseUrl) // model may have been swapped
    if (upstream.status === 401 || upstream.status === 403) {
      return jsonError(502, 'config', 'The model server rejected the server’s API key. Check MODEL_API_KEY in .env.', detail)
    }
    if (isDownStatus(upstream.status)) {
      return jsonError(upstream.status, 'down', `The model server is unreachable (HTTP ${upstream.status}).`, detail)
    }
    return jsonError(upstream.status, 'upstream', detail || `Upstream error (HTTP ${upstream.status})`)
  }

  const t0 = performance.now()
  const out =
    userId && upstream.body
      ? meterStream(upstream.body, (u) =>
          recordUsage({ userId, source: 'chat', promptTokens: u?.prompt_tokens, completionTokens: u?.completion_tokens, durationMs: performance.now() - t0 }),
        )
      : upstream.body
  return new Response(out, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  })
}

type Headers = Record<string, string>

async function llamaCppTokenCount(root: string, headers: Headers, body: Record<string, unknown>) {
  const post = async (p: string, payload: unknown) => {
    const r = await fetch(`${root}${p}`, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(30_000) })
    if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`)
    return r.json()
  }
  const { prompt } = (await post('/apply-template', { ...body, add_generation_prompt: true })) as { prompt: string }
  const { tokens } = (await post('/tokenize', { content: prompt })) as { tokens: unknown[] }
  let maxModelLen: number | undefined
  try {
    const props = (await (await fetch(`${root}/props`, { headers, signal: AbortSignal.timeout(10_000) })).json()) as {
      default_generation_settings?: { n_ctx?: number }
    }
    maxModelLen = props.default_generation_settings?.n_ctx
  } catch {
    // optional
  }
  return { count: tokens.length, maxModelLen }
}

export const modelRoutes = new Hono<AppEnv>()

modelRoutes.get('/api/models', (c) => forward(c.req.raw, '/models'))
// Used by the app for chat summaries; metered to the signed-in person like replies.
modelRoutes.post('/api/chat/completions', (c) => forward(c.req.raw, '/chat/completions', c.get('user')!.id))
modelRoutes.post('/api/completions', (c) => forward(c.req.raw, '/completions', c.get('user')!.id))

modelRoutes.get('/local/config', async (c) => {
  const env = modelEnv()
  const isAdmin = c.get('user')?.role === 'admin'
  return c.json({
    // The model server's address is only shown to admins; nobody can change it from the app.
    baseUrl: isAdmin ? env.baseUrl : '',
    model: env.baseUrl && env.apiKey ? await resolveModel(env) : env.model,
    hasKey: Boolean(env.apiKey),
    managed: true,
    search: { url: isAdmin ? env.searxngUrl : '', available: await searchAvailable(env.searxngUrl) },
  })
})

modelRoutes.post('/local/tokenize', async (c) => {
  const env = modelEnv()
  if (!env.baseUrl || !env.apiKey) return jsonError(500, 'config', 'Model server not configured')
  let body: Record<string, unknown>
  try {
    body = await c.req.json()
  } catch {
    return jsonError(400, 'upstream', 'Invalid JSON')
  }
  // vLLM serves /tokenize at the server root, next to /v1; llama.cpp answers that format with {}.
  const root = env.baseUrl.replace(/\/v1$/, '')
  const headers = { Authorization: `Bearer ${env.apiKey}`, 'Content-Type': 'application/json' }
  try {
    const model = await resolveModel(env)
    const upstream = await fetch(`${root}/tokenize`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...(model ? { model } : {}), add_generation_prompt: true, ...body }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!upstream.ok) return jsonError(upstream.status, 'upstream', upstreamMessage(await upstream.text()))
    const json = (await upstream.json()) as { count?: number; max_model_len?: number }
    if (typeof json.count === 'number') return c.json({ count: json.count, maxModelLen: json.max_model_len })
    return c.json(await llamaCppTokenCount(root, headers, body))
  } catch (e) {
    return jsonError(502, 'down', 'Token count unavailable', describeNetworkError(e))
  }
})

modelRoutes.post('/local/tools/:name', async (c) => {
  const name = c.req.param('name')
  let args: Record<string, unknown>
  try {
    args = (await c.req.json()) ?? {}
  } catch {
    return jsonError(400, 'upstream', 'Tool arguments are not valid JSON')
  }
  const env = modelEnv()
  if (name === 'web_search') {
    // Start SearXNG on demand if it was installed after the server started.
    if (!(await searchAvailable(env.searxngUrl))) await ensureSearxng(ROOT, env.searxngUrl, console.log)
    return c.json(await webSearch(String(args.query ?? ''), env.searxngUrl))
  }
  if (name === 'fetch_page') return c.json(await fetchPage(String(args.url ?? '')))
  return c.json({ ok: false, content: `Error: unknown tool "${name}".` })
})
