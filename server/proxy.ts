// Local proxy for the Qwen/vLLM server, mounted into Vite's dev and preview servers.
//
//   /api/*         -> forwarded to `${QWEN_BASE_URL}/*` with the API key attached
//   /local/config  -> GET: current base URL / model (never the key); POST: change base URL (persisted to .env)
//
//   /local/tools/* -> POST: run a web tool for the model (web_search, fetch_page)
//   /local/tokenize -> POST: exact prompt token count via vLLM's /tokenize (for the context meter)
//
// The .env file is re-read on every request, so editing it takes effect without restarting.

import fs from 'node:fs'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin, Connect } from 'vite'
import { DEFAULT_SEARXNG_URL, fetchPage, webSearch } from './tools.ts'
import { ensureSearxng } from './searxng.ts'

const FALLBACK_MODEL = 'qwen3.8-27b-obliterated'

/**
 * QT_PUBLIC=1 when the app is reachable by other people (e.g. behind a reverse proxy on a server):
 * the base URL can't be changed from Settings (that would send the API key to any URL), and /api/* only
 * forwards the model endpoints the app and VS Code use.
 */
const PUBLIC_MODE = process.env.QT_PUBLIC === '1'
const PUBLIC_API_PATHS = /^\/(models|chat\/completions|completions)(\?[^/]*)?$/

export type ErrorKind = 'auth' | 'down' | 'config' | 'upstream' | 'forbidden'

interface Env {
  baseUrl: string
  apiKey: string
  /** QWEN_MODEL, or '' to auto-detect from /v1/models. */
  model: string
  searxngUrl: string
}

function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '')
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

function readEnv(envPath: string): Env {
  let file: Record<string, string> = {}
  try {
    file = parseDotenv(fs.readFileSync(envPath, 'utf8'))
  } catch {
    // no .env yet; fall back to process env
  }
  const get = (k: string) => file[k] || process.env[k] || ''
  return {
    baseUrl: get('QWEN_BASE_URL').replace(/\/+$/, ''),
    apiKey: get('QWEN_API_KEY'),
    model: get('QWEN_MODEL'),
    searxngUrl: (get('SEARXNG_URL') || DEFAULT_SEARXNG_URL).replace(/\/+$/, ''),
  }
}

/** Accepts "https://x.trycloudflare.com", ".../", or ".../v1" and returns ".../v1". */
export function normalizeBaseUrl(input: string): string {
  const url = new URL(input.trim())
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('URL must start with http:// or https://')
  let p = url.pathname.replace(/\/+$/, '')
  if (p === '') p = '/v1'
  url.pathname = p
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/+$/, '')
}

function writeBaseUrl(envPath: string, baseUrl: string) {
  let text = ''
  try {
    text = fs.readFileSync(envPath, 'utf8')
  } catch {
    // create it
  }
  const line = `QWEN_BASE_URL=${baseUrl}`
  if (/^\s*(export\s+)?QWEN_BASE_URL=.*$/m.test(text)) {
    text = text.replace(/^\s*(export\s+)?QWEN_BASE_URL=.*$/m, line)
  } else {
    text = `${line}\n${text}`
  }
  fs.writeFileSync(envPath, text.endsWith('\n') ? text : `${text}\n`, { mode: 0o600 })
  try {
    fs.chmodSync(envPath, 0o600) // the key lives here too; keep it private even if the file pre-existed
  } catch {
    // best effort
  }
}

// Model ids served by each base URL, so the app follows the server when the model is swapped.
const modelCache = new Map<string, { at: number; ids: string[] }>()

async function servedModels(env: Env): Promise<string[]> {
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

/** QWEN_MODEL if the server serves it, otherwise the first served model. */
async function resolveModel(env: Env): Promise<string> {
  const ids = await servedModels(env)
  if (env.model && (ids.length === 0 || ids.includes(env.model))) return env.model
  return ids[0] ?? (env.model || FALLBACK_MODEL)
}

function sendError(res: ServerResponse, status: number, kind: ErrorKind, message: string, detail?: string) {
  if (res.headersSent) {
    res.end()
    return
  }
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ error: { kind, status, message, detail } }))
}

function sendJson(res: ServerResponse, body: unknown) {
  res.statusCode = 200
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/** Only same-origin browser requests (or non-browser clients without Origin) may use the proxy. */
function isAllowedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  // Editor extensions (e.g. Continue in VS Code) may send their own origin; websites can't forge these.
  if (/^vscode-(webview|file):\/\//.test(origin)) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

function isDownStatus(status: number) {
  // 502/503/504 from vLLM or Cloudflare; 520-530 are Cloudflare origin errors (530 = tunnel gone / 1033).
  return status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530)
}

function upstreamMessage(text: string): string {
  try {
    const j = JSON.parse(text)
    const m = j?.error?.message ?? j?.message ?? j?.detail
    if (typeof m === 'string') return m
  } catch {
    // HTML (e.g. Cloudflare error page) or plain text
  }
  const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1]
  return (title ?? text).trim().slice(0, 300)
}

function describeNetworkError(err: unknown): string {
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause
  const code = cause?.code
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Host not found. The tunnel URL is probably stale.'
  if (code === 'ECONNREFUSED') return 'Connection refused.'
  if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') return 'Connection timed out.'
  return cause?.message || (err as Error)?.message || 'Network error'
}

async function handleConfig(req: IncomingMessage, res: ServerResponse, envPath: string) {
  if (req.method === 'GET') {
    const env = readEnv(envPath)
    return sendJson(res, {
      baseUrl: env.baseUrl,
      model: env.baseUrl && env.apiKey ? await resolveModel(env) : env.model || FALLBACK_MODEL,
      hasKey: Boolean(env.apiKey),
      envPath,
      search: { url: env.searxngUrl, available: await searchAvailable(env.searxngUrl) },
    })
  }
  if (req.method === 'POST') {
    if (PUBLIC_MODE) return sendError(res, 403, 'forbidden', 'The server address is fixed by the administrator on this deployment.')
    if (!String(req.headers['content-type'] ?? '').includes('application/json')) {
      return sendError(res, 415, 'forbidden', 'Expected application/json')
    }
    let baseUrl: string
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8'))
      baseUrl = normalizeBaseUrl(String(body.baseUrl ?? ''))
    } catch (e) {
      return sendError(res, 400, 'config', `Invalid base URL: ${(e as Error).message}`)
    }
    writeBaseUrl(envPath, baseUrl)
    const env = readEnv(envPath)
    return sendJson(res, {
      baseUrl: env.baseUrl,
      model: await resolveModel(env),
      hasKey: Boolean(env.apiKey),
      envPath,
      search: { url: env.searxngUrl, available: await searchAvailable(env.searxngUrl) },
    })
  }
  return sendError(res, 405, 'forbidden', 'Method not allowed')
}

async function searchAvailable(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(1500) })).ok
  } catch {
    return false
  }
}

async function handleTool(req: IncomingMessage, res: ServerResponse, envPath: string, name: string) {
  if (req.method !== 'POST') return sendError(res, 405, 'forbidden', 'Method not allowed')
  if (!String(req.headers['content-type'] ?? '').includes('application/json')) {
    return sendError(res, 415, 'forbidden', 'Expected application/json')
  }
  let args: Record<string, unknown>
  try {
    args = JSON.parse((await readBody(req)).toString('utf8')) ?? {}
  } catch {
    return sendError(res, 400, 'upstream', 'Tool arguments are not valid JSON')
  }
  const env = readEnv(envPath)
  if (name === 'web_search') {
    // Start SearXNG on demand if it was installed after the dev server started.
    if (!(await searchAvailable(env.searxngUrl))) await ensureSearxng(path.dirname(envPath), env.searxngUrl, console.log)
    return sendJson(res, await webSearch(String(args.query ?? ''), env.searxngUrl))
  }
  if (name === 'fetch_page') return sendJson(res, await fetchPage(String(args.url ?? '')))
  return sendJson(res, { ok: false, content: `Error: unknown tool "${name}".` })
}

async function handleTokenize(req: IncomingMessage, res: ServerResponse, envPath: string) {
  if (req.method !== 'POST' || !String(req.headers['content-type'] ?? '').includes('application/json')) {
    return sendError(res, 415, 'forbidden', 'Expected a JSON POST')
  }
  const env = readEnv(envPath)
  if (!env.baseUrl || !env.apiKey) return sendError(res, 500, 'config', 'Base URL or API key not set')
  let body: Record<string, unknown>
  try {
    body = JSON.parse((await readBody(req)).toString('utf8'))
  } catch {
    return sendError(res, 400, 'upstream', 'Invalid JSON')
  }
  // vLLM serves /tokenize at the server root, next to /v1.
  const root = env.baseUrl.replace(/\/v1$/, '')
  const headers = { Authorization: `Bearer ${env.apiKey}`, 'Content-Type': 'application/json' }
  try {
    const upstream = await fetch(`${root}/tokenize`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: await resolveModel(env), add_generation_prompt: true, ...body }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!upstream.ok) return sendError(res, upstream.status, 'upstream', upstreamMessage(await upstream.text()))
    const json = (await upstream.json()) as { count?: number; max_model_len?: number }
    if (typeof json.count === 'number') return sendJson(res, { count: json.count, maxModelLen: json.max_model_len })
    // llama.cpp's llama-server answers vLLM-style requests with {}: render the chat template, then count its tokens.
    return sendJson(res, await llamaCppTokenCount(root, headers, body))
  } catch (e) {
    return sendError(res, 502, 'down', 'Token count unavailable', describeNetworkError(e))
  }
}

async function llamaCppTokenCount(root: string, headers: Record<string, string>, body: Record<string, unknown>) {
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
    // context size is optional
  }
  return { count: tokens.length, maxModelLen }
}

async function handleApi(req: IncomingMessage, res: ServerResponse, envPath: string, subpath: string) {
  if (PUBLIC_MODE && !PUBLIC_API_PATHS.test(subpath)) return sendError(res, 404, 'forbidden', 'Not found')
  const env = readEnv(envPath)
  if (!env.baseUrl) return sendError(res, 500, 'config', 'QWEN_BASE_URL is not set. Add it to .env or set it in Settings.')
  if (!env.apiKey) return sendError(res, 500, 'config', 'QWEN_API_KEY is not set in .env.')

  let body: Buffer | undefined
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (!String(req.headers['content-type'] ?? '').includes('application/json')) {
      return sendError(res, 415, 'forbidden', 'Expected application/json')
    }
    body = await readBody(req)
    // Fill in the model if the client didn't pick one.
    try {
      const json = JSON.parse(body.toString('utf8'))
      if (json && typeof json === 'object' && !json.model) {
        json.model = await resolveModel(env)
        body = Buffer.from(JSON.stringify(json))
      }
    } catch {
      return sendError(res, 400, 'upstream', 'Request body is not valid JSON')
    }
  }

  // Abort the upstream request (and stop generation on the GPU) if the browser goes away / presses Stop.
  const controller = new AbortController()
  res.on('close', () => {
    if (!res.writableFinished) controller.abort()
  })

  let upstream: Response
  try {
    upstream = await fetch(`${env.baseUrl}${subpath}`, {
      method: req.method,
      headers: {
        Authorization: `Bearer ${env.apiKey}`,
        'Content-Type': 'application/json',
        Accept: String(req.headers.accept ?? '*/*'),
      },
      body,
      signal: controller.signal,
    })
  } catch (err) {
    if (controller.signal.aborted) return res.end()
    return sendError(res, 502, 'down', `Can't reach the model server at ${env.baseUrl}`, describeNetworkError(err))
  }

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '')
    const detail = upstreamMessage(text)
    if (upstream.status === 404) modelCache.delete(env.baseUrl) // model may have been swapped
    if (upstream.status === 401 || upstream.status === 403) {
      return sendError(res, 401, 'auth', 'The server rejected the API key. Check QWEN_API_KEY in .env.', detail)
    }
    if (isDownStatus(upstream.status)) {
      return sendError(
        res,
        upstream.status,
        'down',
        `The model server is unreachable (HTTP ${upstream.status}). The tunnel may have restarted or vLLM is down.`,
        detail,
      )
    }
    return sendError(res, upstream.status, 'upstream', detail || `Upstream error (HTTP ${upstream.status})`)
  }

  res.statusCode = upstream.status
  res.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'application/json')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders()

  if (!upstream.body) return res.end()
  try {
    for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
      if (!res.write(chunk)) await new Promise((r) => res.once('drain', r))
    }
    res.end()
  } catch {
    // Upstream dropped mid-stream or client aborted; just close.
    res.end()
  }
}

export function createHandler(root: string): Connect.NextHandleFunction {
  const envPath = path.join(root, '.env')
  return (req, res, next) => {
    const url = req.url ?? ''
    const isApi = url.startsWith('/api/')
    const isConfig = url === '/local/config' || url.startsWith('/local/config?')
    const tool = /^\/local\/tools\/([a-z_]+)$/.exec(url)?.[1]
    const isTokenize = url === '/local/tokenize'
    if (!isApi && !isConfig && !tool && !isTokenize) return next()

    if (!isAllowedOrigin(req)) return sendError(res, 403, 'forbidden', 'Cross-origin requests are not allowed')

    const run = isTokenize
      ? handleTokenize(req, res, envPath)
      : tool
        ? handleTool(req, res, envPath, tool)
      : isConfig
        ? handleConfig(req, res, envPath)
        : handleApi(req, res, envPath, url.slice('/api'.length))
    run.catch((err) => sendError(res, 500, 'upstream', `Proxy error: ${(err as Error).message}`))
  }
}

export function qwenProxy(): Plugin {
  return {
    name: 'qwen-proxy',
    configureServer(server) {
      server.middlewares.use(createHandler(server.config.root))
      const root = server.config.root
      ensureSearxng(root, readEnv(path.join(root, '.env')).searxngUrl, (m) => server.config.logger.info(m))
    },
    configurePreviewServer(server) {
      server.middlewares.use(createHandler(server.config.root))
      const root = server.config.root
      ensureSearxng(root, readEnv(path.join(root, '.env')).searxngUrl, (m) => server.config.logger.info(m))
    },
  }
}
