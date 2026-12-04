// Server-side generation. The reply is produced here, saved as it streams, and broadcast to every open tab or
// device that is watching the chat. Closing the browser doesn't stop it; any device can stop it.
//
//   POST /api/chats/:id/generate         start a reply to the last (user) message; the response is its live stream
//   GET  /api/chats/:id/stream           follow a reply in progress (204 if there is none)
//   POST /api/chats/:id/stop             stop it
//   POST /api/chats/:id/python/:stepId   result of a run_python call (Python runs in the browser, via Pyodide)
//
// Stream events (SSE): snapshot {message} · delta {r?, c?} · patch {…fields} · python {stepId, code} · done {message}

import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { streamSSE, type SSEStreamingApi } from 'hono/streaming'
import type { ApiErrorInfo, ChatMessage, ToolStep } from '../src/types.ts'
import { MAX_TOOL_ROUNDS, parseToolArgs, prepareRequest, type ApiMessage } from '../src/lib/prompt.ts'
import { readChatStream } from '../src/lib/sse.ts'
import type { AppEnv } from './app.ts'
import { modelEnv, ROOT } from './config.ts'
import { db, schema } from './db/index.ts'
import { jsonError, resolveModel } from './model.ts'
import { loadConversationWire } from './routes/chats.ts'
import { ensureSearxng } from './searxng.ts'
import { fetchPage, webSearch, type ToolResult } from './tools.ts'
import { capMaxTokens, recordUsage } from './usage.ts'

const { messages, conversations } = schema
const PYTHON_TIMEOUT_MS = 120_000
const SAVE_EVERY_MS = 1000

interface Subscriber {
  clientId: string
  send: (event: string, data: unknown) => void
  close: () => void
}

interface Generation {
  convId: string
  userId: string
  message: ChatMessage
  seq: number
  ownerClientId: string
  subs: Set<Subscriber>
  abort: AbortController
  /** run_python calls waiting for a browser: stepId -> code + resolver */
  python: Map<string, { code: string; resolve: (r: ToolResult) => void }>
  lastSave: number
}

const active = new Map<string, Generation>()

export const activeGeneration = (convId: string) => active.get(convId)
/** Replies being written right now (for the admin dashboard). */
export const activeGenerationCount = () => active.size
/** Replies being written right now, per user id (for the admin dashboard's Active tab). */
export function activeGenerationsByUser(): Map<string, number> {
  const m = new Map<string, number>()
  for (const g of active.values()) m.set(g.userId, (m.get(g.userId) ?? 0) + 1)
  return m
}

// ----- Persistence -----

const META_KEYS = ['thinking', 'webSearch', 'python', 'finishReason', 'stopped', 'error'] as const

function saveMessage(g: Generation, generating: boolean) {
  const m = g.message
  const meta: Record<string, unknown> = {}
  for (const k of META_KEYS) if (m[k] !== undefined) meta[k] = m[k]
  if (generating) meta.generating = true
  const values = {
    conversationId: g.convId,
    seq: g.seq,
    role: 'assistant',
    content: m.content,
    reasoning: m.reasoning ?? null,
    toolSteps: m.toolSteps ?? null,
    stats: m.stats ?? null,
    meta: Object.keys(meta).length ? meta : null,
    createdAt: new Date(m.createdAt),
    updatedAt: new Date(),
  }
  db.insert(messages).values({ id: m.id, ...values }).onConflictDoUpdate({ target: messages.id, set: values }).run()
  g.lastSave = Date.now()
}

/** After a restart, replies that were mid-generation can't continue: mark them interrupted. */
export function recoverInterruptedGenerations() {
  const rows = db
    .select({ id: messages.id, meta: messages.meta })
    .from(messages)
    .where(sql`json_extract(${messages.meta}, '$.generating') = 1`)
    .all()
  for (const r of rows) {
    const meta = { ...((r.meta ?? {}) as Record<string, unknown>) }
    delete meta.generating
    meta.error = { kind: 'interrupted', status: 0, message: 'The server restarted while this answer was being written.' }
    db.update(messages).set({ meta }).where(eq(messages.id, r.id)).run()
  }
  if (rows.length) console.log(`Marked ${rows.length} interrupted repl${rows.length === 1 ? 'y' : 'ies'}.`)
}

// ----- Broadcasting -----

function broadcast(g: Generation, event: string, data: unknown) {
  for (const s of g.subs) s.send(event, data)
}

/** Python runs in a browser: ask the tab that started the reply, or any tab watching if it's gone. */
function pythonTarget(g: Generation): Subscriber | undefined {
  return [...g.subs].find((s) => s.clientId === g.ownerClientId) ?? g.subs.values().next().value
}

function requestPython(g: Generation, stepId: string, code: string): Promise<ToolResult> {
  return new Promise((resolve) => {
    const finish = (r: ToolResult) => {
      clearTimeout(timer)
      g.abort.signal.removeEventListener('abort', onAbort)
      g.python.delete(stepId)
      resolve(r)
    }
    const timer = setTimeout(
      () => finish({ ok: false, content: 'Error: Python runs in the browser, and no tab with this chat answered in time. Open the chat and try again.' }),
      PYTHON_TIMEOUT_MS,
    )
    const onAbort = () => finish({ ok: false, content: 'Stopped' })
    g.abort.signal.addEventListener('abort', onAbort)
    g.python.set(stepId, { code, resolve: finish })
    pythonTarget(g)?.send('python', { stepId, code })
  })
}

// ----- The generation loop (one model turn per round; tool calls trigger another round) -----

export interface GenerateOptions {
  assistantId: string
  thinking: boolean
  search: boolean
  python: boolean
  temperature: number
  topP: number
  maxTokens: number
  timeZone?: string
  clientId: string
}

async function run(g: Generation, history: ChatMessage[], systemPrompt: string, summary: Parameters<typeof prepareRequest>[2], o: GenerateOptions) {
  const env = modelEnv()
  const opts = { search: o.search, python: o.python }
  const useTools = opts.search || opts.python
  const prepared = prepareRequest(history, systemPrompt, summary, opts, o.timeZone)
  const apiMessages: ApiMessage[] = prepared.messages
  const m = g.message

  const patch = (p: Partial<ChatMessage>) => {
    Object.assign(m, p)
    broadcast(g, 'patch', p)
  }
  const maybeSave = () => {
    if (Date.now() - g.lastSave < SAVE_EVERY_MS) return
    try {
      saveMessage(g, true)
    } catch (e) {
      g.lastSave = Date.now() // e.g. the chat was deleted; the reply is being stopped
      console.error('saving reply progress failed', (e as Error).message)
    }
  }

  let reasoning = ''
  let content = ''
  const steps: ToolStep[] = []
  let promptTokens: number | undefined
  /** Input tokens summed over every round (each tool round re-sends the conversation); this is what's billed. */
  let billedPromptTokens = 0
  let completionTokens = 0
  let gotUsage = false
  let finishReason: string | undefined
  let firstAt = 0
  let firstContentAt = 0
  let genMs = 0
  let chunks = 0
  let rounds = 0
  let error: ApiErrorInfo | undefined
  let stopped = false
  const t0 = performance.now()
  const delta = (d: { r?: string; c?: string }) => {
    if (d.r) reasoning += d.r
    if (d.c) content += d.c
    m.reasoning = reasoning
    m.content = content
    broadcast(g, 'delta', d)
    maybeSave()
  }

  try {
    if (!env.baseUrl || !env.apiKey) throw Object.assign(new Error('The model server is not configured on the qt-chat server.'), { kind: 'config' })
    const model = await resolveModel(env)
    for (let round = 0; ; round++) {
      rounds = round + 1
      const calls: { id: string; name: string; args: string }[] = []
      let roundContent = ''
      let roundFinish: string | undefined
      let roundFirst = 0
      let roundLast = 0
      let roundReasoningStarted = false

      const res = await fetch(`${env.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.apiKey}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        signal: g.abort.signal,
        body: JSON.stringify({
          ...(model ? { model } : {}),
          messages: apiMessages,
          stream: true,
          stream_options: { include_usage: true },
          temperature: o.temperature,
          top_p: o.topP,
          max_tokens: o.maxTokens,
          ...(env.thinkingSwitch === 'chat_template_kwargs' ? { chat_template_kwargs: { enable_thinking: o.thinking } } : {}),
          ...(prepared.tools ? { tools: prepared.tools, tool_choice: round < MAX_TOOL_ROUNDS ? 'auto' : 'none' } : {}),
        }),
      })
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => '')
        let detail = text.slice(0, 300)
        try {
          detail = JSON.parse(text)?.error?.message ?? detail
        } catch {
          // not JSON
        }
        const down = [502, 503, 504].includes(res.status)
        error = { kind: down ? 'down' : 'upstream', status: res.status, message: down ? `The model server is unreachable (HTTP ${res.status}).` : detail || `HTTP ${res.status}` }
        break
      }

      for await (const ev of readChatStream(res.body)) {
        if (ev.type === 'reasoning' || ev.type === 'content' || ev.type === 'tool_call') {
          const now = performance.now()
          if (!firstAt) firstAt = now
          if (!roundFirst) roundFirst = now
          roundLast = now
          chunks++
        }
        if (ev.type === 'reasoning') {
          const sep = !roundReasoningStarted && round > 0 && reasoning ? '\n\n' : ''
          roundReasoningStarted = true
          delta({ r: sep + ev.text })
        } else if (ev.type === 'content') {
          if (!firstContentAt) firstContentAt = performance.now()
          roundContent += ev.text
          delta({ c: ev.text })
        } else if (ev.type === 'tool_call') {
          const c = (calls[ev.index] ??= { id: '', name: '', args: '' })
          if (ev.id) c.id = ev.id
          if (ev.name) c.name += ev.name
          if (ev.args) c.args += ev.args
        } else if (ev.type === 'finish') roundFinish = ev.reason
        else if (ev.type === 'usage') {
          gotUsage = true
          promptTokens = ev.usage.prompt_tokens
          billedPromptTokens += ev.usage.prompt_tokens ?? 0
          completionTokens += ev.usage.completion_tokens
        } else if (ev.type === 'error') error = { kind: 'upstream', status: 0, message: ev.message }
      }
      if (roundFirst) genMs += roundLast - roundFirst

      const toolCalls = calls.filter((c) => c.name)
      if (roundFinish === 'tool_calls' && toolCalls.length && useTools && round < MAX_TOOL_ROUNDS && !error) {
        toolCalls.forEach((c, i) => (c.id ||= `call_${round}_${i}`))
        apiMessages.push({
          role: 'assistant',
          content: roundContent || null,
          tool_calls: toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })),
        })
        if (content && !content.endsWith('\n\n')) delta({ c: '\n\n' })
        const roundSteps = toolCalls.map((c): ToolStep => ({ id: c.id, name: c.name, args: parseToolArgs(c.args), status: 'running' }))
        steps.push(...roundSteps)
        patch({ toolSteps: steps.map((s) => ({ ...s })) })
        const results = await Promise.all(
          roundSteps.map(async (step) => {
            const r = await runTool(g, step, env.searxngUrl)
            Object.assign(step, { status: r.ok ? 'done' : 'error', data: r.data, error: r.ok ? undefined : r.content })
            patch({ toolSteps: steps.map((s) => ({ ...s })) })
            return r
          }),
        )
        if (g.abort.signal.aborted) throw new DOMException('Stopped', 'AbortError')
        roundSteps.forEach((step, i) => apiMessages.push({ role: 'tool', tool_call_id: step.id, content: results[i].content }))
        continue
      }
      finishReason = roundFinish
      break
    }
    if (!finishReason && !error) error = { kind: 'interrupted', status: 0, message: 'The stream ended before the model finished.' }
  } catch (e) {
    if (g.abort.signal.aborted) stopped = true
    else {
      const err = e as Error & { kind?: ApiErrorInfo['kind'] }
      const code = (e as { cause?: { code?: string } }).cause?.code
      error =
        err.kind === 'config'
          ? { kind: 'config', status: 0, message: err.message }
          : code === 'ECONNREFUSED' || code === 'ENOTFOUND'
            ? { kind: 'down', status: 0, message: "Can't reach the model server." }
            : { kind: 'interrupted', status: 0, message: err.message || 'Network error' }
    }
  }

  const end = performance.now()
  const tokens = gotUsage ? completionTokens : chunks || undefined
  Object.assign(m, {
    reasoning,
    content: content.trimEnd(),
    finishReason,
    stopped,
    error,
    ...(useTools ? { toolSteps: steps.map((s) => (s.status === 'running' ? { ...s, status: 'error' as const, error: 'Stopped' } : { ...s })) } : {}),
    stats:
      firstAt || gotUsage
        ? {
            promptTokens,
            completionTokens: tokens,
            totalTokens: gotUsage && promptTokens != null ? promptTokens + completionTokens : undefined,
            ttftMs: firstAt ? firstAt - t0 : undefined,
            reasoningMs: reasoning ? (firstContentAt || end) - firstAt : undefined,
            durationMs: end - t0,
            tokensPerSec: tokens && tokens > 2 * rounds && genMs > 100 ? (tokens - rounds) / (genMs / 1000) : undefined,
            estimated: !gotUsage && chunks > 0,
          }
        : undefined,
  } satisfies Partial<ChatMessage>)
  // Drop undefined keys so the saved message matches what clients build.
  for (const k of Object.keys(m) as (keyof ChatMessage)[]) if (m[k] === undefined) delete m[k]

  try {
    recordUsage({ userId: g.userId, conversationId: g.convId, source: 'chat', promptTokens: billedPromptTokens || promptTokens, completionTokens: tokens, durationMs: end - t0 })
    saveMessage(g, false)
    db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, g.convId)).run()
  } catch (e) {
    console.error('saving the finished reply failed (chat deleted?)', (e as Error).message)
  }
  active.delete(g.convId)
  broadcast(g, 'done', { message: m })
  for (const s of g.subs) s.close()
}

async function runTool(g: Generation, step: ToolStep, searxngUrl: string): Promise<ToolResult> {
  try {
    if (step.name === 'web_search') {
      await ensureSearxng(ROOT, searxngUrl, console.log)
      return await webSearch(String(step.args.query ?? ''), searxngUrl)
    }
    if (step.name === 'fetch_page') return await fetchPage(String(step.args.url ?? ''))
    if (step.name === 'run_python') {
      const code = String(step.args.code ?? '')
      if (!code.trim()) return { ok: false, content: 'Error: no code given.', data: { code } }
      return await requestPython(g, step.id, code)
    }
    return { ok: false, content: `Error: unknown tool "${step.name}".` }
  } catch (e) {
    return { ok: false, content: `Error: ${(e as Error).message}` }
  }
}

// ----- HTTP -----

const ID_RE = /^[A-Za-z0-9_-]{6,64}$/

function attach(g: Generation, stream: SSEStreamingApi, clientId: string): Promise<void> {
  return new Promise((resolve) => {
    let closed = false
    // Writes go out in order; closing waits for the last one (e.g. `done`) to be flushed.
    let chain: Promise<unknown> = Promise.resolve()
    const write = (fn: () => Promise<unknown>) => {
      chain = chain.then(fn).catch(() => {
        closed = true
        g.subs.delete(sub)
      })
    }
    const sub: Subscriber = {
      clientId,
      send: (event, data) => {
        if (!closed) write(() => stream.writeSSE({ event, data: JSON.stringify(data) }))
      },
      close: () => {
        if (closed) return resolve()
        closed = true
        clearInterval(ping)
        g.subs.delete(sub)
        chain.finally(() => resolve())
      },
    }
    const ping = setInterval(() => !closed && write(() => stream.write(': ping\n\n')), 15_000)
    stream.onAbort(() => {
      closed = true
      clearInterval(ping)
      g.subs.delete(sub)
      resolve()
    })
    g.subs.add(sub)
    sub.send('snapshot', { message: g.message })
    // Hand pending Python calls to this tab if it's the one that should run them.
    for (const [stepId, p] of g.python) if (pythonTarget(g) === sub) sub.send('python', { stepId, code: p.code })
  })
}

export const generateRoutes = new Hono<AppEnv>()

generateRoutes.post('/api/chats/:id/generate', async (c) => {
  const user = c.get('user')!
  const convId = c.req.param('id')
  const body = (await c.req.json().catch(() => null)) as Partial<GenerateOptions> | null
  if (!body || typeof body.assistantId !== 'string' || !ID_RE.test(body.assistantId)) return jsonError(400, 'upstream', 'assistantId is required')
  if (active.has(convId)) return jsonError(409, 'upstream', 'A reply is already being written in this chat.')
  const conv = loadConversationWire(user.id, convId)
  if (!conv) return jsonError(404, 'forbidden', 'Conversation not found')
  const history = conv.messages as ChatMessage[]
  if (history.at(-1)?.role !== 'user') return jsonError(400, 'upstream', 'The last message must be from the user.')
  if (history.some((m) => m.id === body.assistantId)) return jsonError(400, 'upstream', 'assistantId already exists')

  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d)
  const o: GenerateOptions = {
    assistantId: body.assistantId,
    thinking: body.thinking !== false,
    search: Boolean(body.search),
    python: Boolean(body.python),
    temperature: num(body.temperature, 0.6, 0, 2),
    topP: num(body.topP, 0.95, 0, 1),
    maxTokens: capMaxTokens(Math.round(num(body.maxTokens, 4096, 16, 131_072)))!,
    timeZone: typeof body.timeZone === 'string' ? body.timeZone.slice(0, 64) : undefined,
    clientId: typeof body.clientId === 'string' ? body.clientId.slice(0, 64) : '',
  }
  const useTools = o.search || o.python
  const g: Generation = {
    convId,
    userId: user.id,
    seq: history.length,
    ownerClientId: o.clientId,
    subs: new Set(),
    abort: new AbortController(),
    python: new Map(),
    lastSave: 0,
    message: {
      id: o.assistantId,
      role: 'assistant',
      content: '',
      reasoning: '',
      createdAt: Date.now(),
      thinking: o.thinking,
      ...(o.search ? { webSearch: true } : {}),
      ...(o.python ? { python: true } : {}),
      ...(useTools ? { toolSteps: [] } : {}),
    },
  }
  active.set(convId, g)
  try {
    saveMessage(g, true)
    db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, convId)).run()
  } catch (e) {
    active.delete(convId)
    throw e
  }
  run(g, history, conv.systemPrompt, conv.summary as Parameters<typeof prepareRequest>[2], o).catch((e) => {
    console.error('generation crashed', e)
    active.delete(convId)
  })
  return streamSSE(c, (stream) => attach(g, stream, o.clientId))
})

generateRoutes.get('/api/chats/:id/stream', (c) => {
  const g = active.get(c.req.param('id'))
  if (!g || g.userId !== c.get('user')!.id) return c.body(null, 204)
  return streamSSE(c, (stream) => attach(g, stream, String(c.req.query('clientId') ?? '').slice(0, 64)))
})

generateRoutes.post('/api/chats/:id/stop', (c) => {
  const g = active.get(c.req.param('id'))
  if (g && g.userId === c.get('user')!.id) g.abort.abort()
  return c.json({ ok: true, stopped: Boolean(g) })
})

generateRoutes.post('/api/chats/:id/python/:stepId', async (c) => {
  const g = active.get(c.req.param('id'))
  if (!g || g.userId !== c.get('user')!.id) return jsonError(404, 'forbidden', 'No reply in progress')
  const p = g.python.get(c.req.param('stepId'))
  if (!p) return c.json({ ok: true, ignored: true }) // already answered (another tab) or timed out
  const r = (await c.req.json().catch(() => null)) as ToolResult | null
  if (!r || typeof r.content !== 'string') return jsonError(400, 'upstream', 'Invalid tool result')
  p.resolve({ ok: Boolean(r.ok), content: r.content.slice(0, 200_000), data: r.data })
  return c.json({ ok: true })
})
