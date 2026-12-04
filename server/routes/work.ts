// qt-work: watch and drive qt-code terminal sessions from the web app (like Claude's Remote Control).
//
// A person runs `qt --remote` on their computer. qt-code's dual output streams the session's events to a small
// bridge inside the qt-code process, which relays them here over plain HTTP (no inbound ports on the laptop, and
// it passes through the same reverse proxy or tunnel as chat streaming):
//
//   Bridge (API key: Authorization: Bearer qt-...)
//     POST /work/bridge/sessions                  register a session  -> { id, url }
//     GET  /work/bridge/sessions/:id/commands     SSE: prompts, images and approvals typed in the web app
//     POST /work/bridge/sessions/:id/events       { events: [...] }   dual-output events, batched
//     POST /work/bridge/sessions/:id/end          the terminal session closed
//     POST /work/bridge/sessions/:id/files        { path, data (base64) }  a figure/PDF/document the session made
//
//   Web app (signed in; only the session's owner)
//     GET    /api/work/sessions                   list
//     GET    /api/work/sessions/:id               details + stored events + open approval requests
//     GET    /api/work/sessions/:id/stream        SSE: live events (incl. token deltas) and status changes
//     GET    /api/work/sessions/:id/files/:fileId (?download=1)  a file the session made
//     POST   /api/work/sessions/:id/submit        { text, images?: [{ name, mime, data (base64) }] }
//     POST   /api/work/sessions/:id/confirm       { requestId, allowed, answers? }  (answers: ask_user_question)
//     DELETE /api/work/sessions/:id               remove an ended session
//
// Completed events (messages, tool results, approvals) are stored in work_events so a phone can reopen a
// session later; streaming deltas are only relayed live.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { and, asc, desc, eq, gte, inArray, ne, or } from 'drizzle-orm'
import { Hono } from 'hono'
import { streamSSE, type SSEStreamingApi } from 'hono/streaming'
import type { AppEnv } from '../app.ts'
import { randomToken } from '../auth.ts'
import { config } from '../config.ts'
import { db, schema } from '../db/index.ts'
import { jsonError } from '../model.ts'
import { audit } from './accounts.ts'
import { authenticate } from './apikeys.ts'

const { workSessions, workEvents } = schema

const STORED_TYPES = new Set(['user', 'assistant', 'system', 'result', 'control_request', 'control_response'])
const MAX_EVENTS_PER_POST = 500

// Files a session makes (figures, PDFs, documents): stored next to chat uploads, one folder per session, and
// recorded as a `file` event so they show up in the timeline and its history.
const WORK_FILE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv; charset=utf-8',
  html: 'text/html; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
}
/** Shown in the page itself; everything else is download-only (HTML and SVG can carry scripts). */
const WORK_FILE_INLINE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf'])
const MAX_WORK_FILE_BYTES = 10 * 1024 * 1024
const workFilesDir = (sessionId: string) => path.join(config.filesDir, 'work', sessionId)
const MAX_STORED_EVENTS_RETURNED = 3000
const MAX_PARTIAL = 4000
/** A bridge that hasn't reconnected within this long is treated as gone. */
const BRIDGE_GRACE_MS = 90_000
const MAX_IMAGES = 4
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const MAX_SESSIONS_LISTED = 100

type Status = 'working' | 'waiting' | 'idle' | 'ended'

type WorkEvent = Record<string, unknown> & { type?: string }

interface Command {
  type: 'submit' | 'confirm'
  [k: string]: unknown
}

interface Watcher {
  send: (event: string, data: unknown) => void
}

/** Live state of a session while this process is running. */
interface Live {
  userId: string
  bridge: { send: (cmd: Command) => void; close: () => void } | null
  /** Commands typed while the bridge was briefly disconnected; delivered when it reconnects. */
  queued: Command[]
  watchers: Set<Watcher>
  /** Approval requests not yet answered, by request_id. */
  open: Map<string, WorkEvent>
  /** Requests already decided (in the web app or the terminal), so late or duplicate responses are ignored. */
  resolved: Set<string>
  /** Stream events of the assistant message in progress, so a page opened mid-answer can catch up. */
  partial: WorkEvent[]
  status: Status
  endTimer: ReturnType<typeof setTimeout> | null
  lastSeenWrite: number
}

const live = new Map<string, Live>()

function getLive(id: string, userId: string, status: Status): Live {
  let l = live.get(id)
  if (!l) {
    l = { userId, bridge: null, queued: [], watchers: new Set(), open: new Map(), resolved: new Set(), partial: [], status, endTimer: null, lastSeenWrite: 0 }
    live.set(id, l)
  }
  return l
}

function broadcast(l: Live, event: string, data: unknown) {
  for (const w of l.watchers) w.send(event, data)
}

/** Tell pages which approval requests are still open (qt-code doesn't report every resolution). */
function broadcastOpen(l: Live) {
  broadcast(l, 'requests', { open: [...l.open.keys()] })
}

function setStatus(id: string, l: Live, status: Status) {
  if (l.status === status) return
  l.status = status
  db.update(workSessions)
    .set({ status, ...(status === 'ended' ? { endedAt: new Date() } : {}) })
    .where(eq(workSessions.id, id))
    .run()
  broadcast(l, 'status', { status, connected: !!l.bridge })
}

function endSession(id: string, l: Live) {
  if (l.endTimer) clearTimeout(l.endTimer)
  l.endTimer = null
  l.open.clear()
  l.partial = []
  l.queued = []
  setStatus(id, l, 'ended')
}

/** Status after an event, from what qt-code is doing. */
function nextStatus(l: Live, ev: WorkEvent): Status {
  if (l.open.size > 0) return 'waiting'
  const t = ev.type
  if (t === 'control_response') return 'working'
  if (t === 'stream_event') {
    const et = (ev.event as { type?: string } | undefined)?.type
    return et === 'message_start' || et === 'content_block_delta' ? 'working' : l.status
  }
  if (t === 'user') return 'working'
  if (t === 'assistant') {
    const msg = ev.message as { content?: { type?: string }[] } | undefined
    const blocks = msg?.content ?? []
    if (blocks.some((b) => b.type === 'tool_use')) return 'working'
    if (blocks.some((b) => b.type === 'text')) return 'idle'
    return l.status
  }
  if (t === 'result') return 'idle'
  if (t === 'system' && (ev as { subtype?: string }).subtype === 'session_end') return 'ended'
  return l.status
}

/** A new prompt or a new model call. */
function startsNewTurn(ev: WorkEvent): boolean {
  if (ev.type === 'stream_event') return (ev.event as { type?: string } | undefined)?.type === 'message_start'
  if (ev.type !== 'user') return false
  const content = (ev.message as { content?: unknown } | undefined)?.content
  return typeof content === 'string' || (Array.isArray(content) && content.some((b) => b?.type === 'text'))
}

/** First user prompt, as a title. */
function titleFrom(ev: WorkEvent): string | null {
  if (ev.type !== 'user') return null
  const content = (ev.message as { content?: unknown } | undefined)?.content
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .filter((b): b is { type: string; text: string } => b?.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text)
            .join(' ')
        : ''
  // Drop file contents qt-code expands into the prompt, and the paths of images uploaded from the web.
  const prompt = text.split('--- Content from referenced files ---')[0]
  const t = prompt.replace(/@\S*qt-work-uploads\S*/g, '').replace(/\s+/g, ' ').trim()
  return t ? t.slice(0, 120) : null
}

const sessionUrl = (id: string) => `${config.publicUrl}/work/${id}`

// ----- Bridge side (API key) -----

export const workBridgeRoutes = new Hono<AppEnv>()

workBridgeRoutes.use('/work/bridge/*', async (c, next) => {
  const who = authenticate(c.req.header('authorization'))
  if (!who) return jsonError(401, 'auth', 'Invalid or missing API key. Run `qt-code login`.')
  c.set('apiCaller', who)
  await next()
})

/** The caller's own session, or null. */
function bridgeSession(c: { get: (k: 'apiCaller') => { userId: string } | undefined }, id: string) {
  const who = c.get('apiCaller')!
  return db
    .select()
    .from(workSessions)
    .where(and(eq(workSessions.id, id), eq(workSessions.userId, who.userId)))
    .get()
}

const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, max)

workBridgeRoutes.post('/work/bridge/sessions', async (c) => {
  const who = c.get('apiCaller')!
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const id = randomToken(12)
  db.insert(workSessions)
    .values({
      id,
      userId: who.userId,
      apiKeyId: who.keyId,
      hostname: clean(body.hostname, 120) || 'unknown',
      cwd: clean(body.cwd, 1000) || '?',
      model: clean(body.model, 120) || null,
      clientVersion: clean(body.version, 40) || null,
      status: 'idle',
    })
    .run()
  getLive(id, who.userId, 'idle')
  return c.json({ id, url: sessionUrl(id) })
})

workBridgeRoutes.get('/work/bridge/sessions/:id/commands', (c) => {
  const id = c.req.param('id')
  const row = bridgeSession(c, id)
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  if (row.status === 'ended') return jsonError(410, 'forbidden', 'This session has ended')
  const l = getLive(id, row.userId, row.status as Status)
  return streamSSE(c, (stream: SSEStreamingApi) => {
    return new Promise<void>((resolve) => {
      let closed = false
      let chain: Promise<unknown> = Promise.resolve()
      const write = (fn: () => Promise<unknown>) => {
        chain = chain.then(fn).catch(() => (closed = true))
      }
      const me = {
        send: (cmd: Command) => !closed && write(() => stream.writeSSE({ event: 'command', data: JSON.stringify(cmd) })),
        close: () => {
          closed = true
          resolve()
        },
      }
      // A newer connection from the same session replaces an older one.
      l.bridge?.close()
      l.bridge = me
      if (l.endTimer) clearTimeout(l.endTimer)
      l.endTimer = null
      broadcast(l, 'status', { status: l.status, connected: true })
      for (const cmd of l.queued.splice(0)) me.send(cmd)
      const ping = setInterval(() => !closed && write(() => stream.write(': ping\n\n')), 15_000)
      stream.onAbort(() => {
        closed = true
        clearInterval(ping)
        if (l.bridge === me) {
          l.bridge = null
          broadcast(l, 'status', { status: l.status, connected: false })
          // Give a flaky network a chance to reconnect before calling the session over.
          if (l.status !== 'ended') l.endTimer = setTimeout(() => endSession(id, l), BRIDGE_GRACE_MS)
        }
        resolve()
      })
      write(() => stream.writeSSE({ event: 'ready', data: JSON.stringify({ id, url: sessionUrl(id) }) }))
    })
  })
})

workBridgeRoutes.post('/work/bridge/sessions/:id/events', async (c) => {
  const id = c.req.param('id')
  const row = bridgeSession(c, id)
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  if (row.status === 'ended') return jsonError(410, 'forbidden', 'This session has ended')
  const body = (await c.req.json().catch(() => null)) as { events?: unknown } | null
  const events = Array.isArray(body?.events) ? (body.events as WorkEvent[]).slice(0, MAX_EVENTS_PER_POST) : []
  const l = getLive(id, row.userId, row.status as Status)
  let title = row.title
  const toStore: { sessionId: string; type: string; data: unknown }[] = []
  for (const ev of events) {
    if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string') continue
    if (ev.type === 'control_request') {
      const rid = String(ev.request_id ?? '')
      if (rid) l.open.set(rid, ev)
    } else if (ev.type === 'control_response') {
      const resp = (ev.response ?? {}) as { request_id?: string; subtype?: string }
      const rid = String(resp.request_id ?? '')
      const dup = l.resolved.has(rid)
      l.resolved.add(rid)
      if (l.open.delete(rid)) broadcastOpen(l)
      // Already shown (decided in the web app), or an error about a request that is gone: nothing to add.
      if (dup || resp.subtype === 'error') continue
    } else if (l.open.size > 0 && startsNewTurn(ev)) {
      // qt-code emits nothing when a call is cancelled (e.g. denied in the terminal); a new turn means any
      // request still open was settled.
      for (const rid of l.open.keys()) l.resolved.add(rid)
      l.open.clear()
      broadcastOpen(l)
    }
    if (ev.type === 'stream_event') {
      const et = (ev.event as { type?: string } | undefined)?.type
      if (et === 'message_start') l.partial = []
      if (l.partial.length < MAX_PARTIAL) l.partial.push(ev)
      if (et === 'message_stop') l.partial = []
    } else if (ev.type === 'assistant') {
      l.partial = []
    }
    if (STORED_TYPES.has(ev.type)) toStore.push({ sessionId: id, type: ev.type, data: ev })
    if (!title) title = titleFrom(ev)
    broadcast(l, 'event', ev)
    const s = nextStatus(l, ev)
    if (s === 'ended') endSession(id, l)
    else setStatus(id, l, s)
  }
  if (toStore.length) db.insert(workEvents).values(toStore).run()
  const now = Date.now()
  if (title !== row.title || now - l.lastSeenWrite > 30_000) {
    l.lastSeenWrite = now
    db.update(workSessions).set({ title, lastSeenAt: new Date(now) }).where(eq(workSessions.id, id)).run()
  }
  return c.json({ ok: true })
})

workBridgeRoutes.post('/work/bridge/sessions/:id/files', async (c) => {
  const id = c.req.param('id')
  const row = bridgeSession(c, id)
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  if (row.status === 'ended') return jsonError(410, 'forbidden', 'This session has ended')
  const body = (await c.req.json().catch(() => null)) as { path?: unknown; data?: unknown } | null
  const rel = clean(body?.path, 500).replace(/\\/g, '/')
  const name = path.posix.basename(rel)
  const ext = path.posix.extname(name).slice(1).toLowerCase()
  if (!rel || !name || !WORK_FILE_TYPES[ext] || typeof body?.data !== 'string') return jsonError(400, 'upstream', 'Unsupported file')
  const bytes = Buffer.from(body.data, 'base64')
  if (bytes.length === 0 || bytes.length > MAX_WORK_FILE_BYTES) return jsonError(413, 'upstream', 'File too large')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const fileId = randomToken(12)
  const dir = workFilesDir(id)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(dir, fileId), bytes, { mode: 0o600 })
  const ev: WorkEvent = { type: 'file', file: { id: fileId, path: rel, name, ext, size: bytes.length, sha256, inline: WORK_FILE_INLINE.has(ext) } }
  db.insert(workEvents).values({ sessionId: id, type: 'file', data: ev }).run()
  broadcast(getLive(id, row.userId, row.status as Status), 'event', ev)
  return c.json({ ok: true, id: fileId })
})

workBridgeRoutes.post('/work/bridge/sessions/:id/end', (c) => {
  const id = c.req.param('id')
  const row = bridgeSession(c, id)
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  const l = getLive(id, row.userId, row.status as Status)
  l.bridge?.close()
  l.bridge = null
  endSession(id, l)
  return c.json({ ok: true })
})

// ----- Web app side (signed in, owner only) -----

export const workRoutes = new Hono<AppEnv>()

function ownSession(userId: string, id: string) {
  return db
    .select()
    .from(workSessions)
    .where(and(eq(workSessions.id, id), eq(workSessions.userId, userId)))
    .get()
}

const sessionJson = (row: typeof workSessions.$inferSelect) => {
  const l = live.get(row.id)
  return {
    id: row.id,
    hostname: row.hostname,
    cwd: row.cwd,
    model: row.model,
    title: row.title,
    status: l?.status ?? row.status,
    connected: !!l?.bridge,
    waiting: l?.open.size ?? 0,
    createdAt: row.createdAt.getTime(),
    lastSeenAt: row.lastSeenAt.getTime(),
    endedAt: row.endedAt?.getTime() ?? null,
  }
}

workRoutes.get('/api/work/sessions', (c) => {
  const u = c.get('user')!
  const rows = db
    .select()
    .from(workSessions)
    .where(eq(workSessions.userId, u.id))
    .orderBy(desc(workSessions.lastSeenAt))
    .limit(MAX_SESSIONS_LISTED)
    .all()
  return c.json(rows.map(sessionJson))
})

workRoutes.get('/api/work/sessions/:id', (c) => {
  const u = c.get('user')!
  const row = ownSession(u.id, c.req.param('id'))
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  // The newest events, oldest first.
  const rows = db
    .select({ id: workEvents.id, data: workEvents.data })
    .from(workEvents)
    .where(eq(workEvents.sessionId, row.id))
    .orderBy(desc(workEvents.id))
    .limit(MAX_STORED_EVENTS_RETURNED)
    .all()
    .reverse()
  const l = live.get(row.id)
  return c.json({
    session: sessionJson(row),
    events: rows.map((r) => r.data),
    truncated: rows.length === MAX_STORED_EVENTS_RETURNED,
    open: l ? [...l.open.values()] : [],
    partial: l?.partial ?? [],
  })
})

workRoutes.get('/api/work/sessions/:id/stream', (c) => {
  const u = c.get('user')!
  const row = ownSession(u.id, c.req.param('id'))
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  const l = getLive(row.id, u.id, row.status as Status)
  return streamSSE(c, (stream) => {
    return new Promise<void>((resolve) => {
      let closed = false
      let chain: Promise<unknown> = Promise.resolve()
      const w: Watcher = {
        send: (event, data) => {
          if (closed) return
          chain = chain
            .then(() => stream.writeSSE({ event, data: JSON.stringify(data) }))
            .catch(() => {
              closed = true
              l.watchers.delete(w)
            })
        },
      }
      l.watchers.add(w)
      w.send('status', { status: l.status, connected: !!l.bridge })
      const ping = setInterval(() => w.send('ping', {}), 15_000)
      stream.onAbort(() => {
        closed = true
        clearInterval(ping)
        l.watchers.delete(w)
        resolve()
      })
    })
  })
})

function deliver(l: Live, cmd: Command): boolean {
  if (l.status === 'ended') return false
  if (l.bridge) l.bridge.send(cmd)
  else l.queued.push(cmd)
  return true
}

workRoutes.post('/api/work/sessions/:id/submit', async (c) => {
  const u = c.get('user')!
  const row = ownSession(u.id, c.req.param('id'))
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  const body = (await c.req.json().catch(() => ({}))) as { text?: unknown; images?: unknown }
  const text = String(body.text ?? '').slice(0, 100_000)
  const imagesIn = Array.isArray(body.images) ? body.images : []
  if (imagesIn.length > MAX_IMAGES) return jsonError(400, 'upstream', `At most ${MAX_IMAGES} images per message.`)
  const images: { name: string; mime: string; data: string }[] = []
  for (const im of imagesIn as { name?: unknown; mime?: unknown; data?: unknown }[]) {
    const mime = String(im?.mime ?? '')
    const data = String(im?.data ?? '')
    if (!IMAGE_TYPES.has(mime)) return jsonError(400, 'upstream', 'Images must be PNG, JPEG, GIF or WebP.')
    if (!/^[A-Za-z0-9+/=]+$/.test(data) || (data.length * 3) / 4 > MAX_IMAGE_BYTES) {
      return jsonError(400, 'upstream', 'Each image must be at most 10 MB.')
    }
    images.push({ name: clean(im.name, 100).replace(/[^\w.-]/g, '_') || 'image', mime, data })
  }
  if (!text.trim() && images.length === 0) return jsonError(400, 'upstream', 'Type a message or attach an image.')
  const l = getLive(row.id, u.id, row.status as Status)
  if (!deliver(l, { type: 'submit', text, images })) return jsonError(409, 'upstream', 'This session has ended.')
  return c.json({ ok: true, queued: !l.bridge })
})

workRoutes.post('/api/work/sessions/:id/confirm', async (c) => {
  const u = c.get('user')!
  const row = ownSession(u.id, c.req.param('id'))
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  const body = (await c.req.json().catch(() => ({}))) as { requestId?: unknown; allowed?: unknown; answers?: unknown }
  const requestId = String(body.requestId ?? '')
  // ask_user_question: { "0": "Option A", "1": "B, C" }. Only index keys and short strings.
  let answers: Record<string, string> | undefined
  if (body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers)) {
    answers = {}
    for (const [k, v] of Object.entries(body.answers as Record<string, unknown>).slice(0, 8)) {
      if (/^\d$/.test(k) && typeof v === 'string' && v.trim()) answers[k] = v.slice(0, 4000)
    }
    if (Object.keys(answers).length === 0) answers = undefined
  }
  const l = getLive(row.id, u.id, row.status as Status)
  const req = l.open.get(requestId)
  if (!req) return jsonError(409, 'upstream', 'That request was already answered.')
  const allowed = body.allowed === true
  if (!deliver(l, { type: 'confirm', request_id: requestId, allowed, ...(allowed && answers ? { answers } : {}) })) {
    return jsonError(409, 'upstream', 'This session has ended.')
  }
  const r = (req.request ?? {}) as { tool_name?: string; tool_use_id?: string; input?: unknown }
  // Answers stay out of the audit log, like the rest of a session's content.
  audit(u.id, allowed ? 'work.approve' : 'work.deny', row.id, { tool: r.tool_name, input: r.tool_name === 'ask_user_question' ? undefined : r.input }, c.req.raw)
  // Settle it here: qt-code reports approvals but not denials (a denial cancels the turn silently).
  l.open.delete(requestId)
  l.resolved.add(requestId)
  const decision: WorkEvent = {
    type: 'control_response',
    response: { subtype: 'success', request_id: requestId, tool_use_id: r.tool_use_id, response: { allowed, ...(allowed && answers ? { answers } : {}) }, source: 'qt-work' },
  }
  db.insert(workEvents).values({ sessionId: row.id, type: decision.type!, data: decision }).run()
  broadcast(l, 'event', decision)
  broadcastOpen(l)
  setStatus(row.id, l, l.open.size > 0 ? 'waiting' : allowed ? 'working' : 'idle')
  return c.json({ ok: true })
})

workRoutes.get('/api/work/sessions/:id/files/:fileId', (c) => {
  const u = c.get('user')!
  const row = ownSession(u.id, c.req.param('id'))
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  const fileId = c.req.param('fileId')
  if (!/^[\w-]{6,40}$/.test(fileId)) return jsonError(404, 'forbidden', 'No such file')
  const evs = db
    .select({ data: workEvents.data })
    .from(workEvents)
    .where(and(eq(workEvents.sessionId, row.id), eq(workEvents.type, 'file')))
    .all()
  const meta = evs.map((e) => (e.data as { file?: { id: string; name: string; ext: string } }).file).find((f) => f?.id === fileId)
  const file = path.join(workFilesDir(row.id), fileId)
  if (!meta || !fs.existsSync(file)) return jsonError(404, 'forbidden', 'No such file')
  const inline = WORK_FILE_INLINE.has(meta.ext) && c.req.query('download') !== '1'
  const ascii = meta.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')
  return new Response(fs.readFileSync(file), {
    headers: {
      'Content-Type': WORK_FILE_TYPES[meta.ext] ?? 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
      ...(meta.ext === 'pdf'
        ? { 'X-Frame-Options': 'SAMEORIGIN' }
        : { 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'" }),
    },
  })
})

workRoutes.delete('/api/work/sessions/:id', (c) => {
  const u = c.get('user')!
  const row = ownSession(u.id, c.req.param('id'))
  if (!row) return jsonError(404, 'forbidden', 'No such session')
  const l = live.get(row.id)
  if (l?.bridge) return jsonError(409, 'upstream', 'Close the session in its terminal first.')
  db.delete(workSessions).where(eq(workSessions.id, row.id)).run()
  live.delete(row.id)
  fs.rmSync(workFilesDir(row.id), { recursive: true, force: true })
  return c.json({ ok: true })
})

/**
 * qt-work sessions that are running, or ended within `endedWithinMs`, with their owners (for the admin dashboard).
 * Deliberately without titles or events: admins see who is working where, not what they asked.
 */
export function workSessionsOverview(endedWithinMs: number) {
  const since = new Date(Date.now() - endedWithinMs)
  const rows = db
    .select({
      id: workSessions.id,
      userId: workSessions.userId,
      name: schema.user.name,
      email: schema.user.email,
      hostname: workSessions.hostname,
      cwd: workSessions.cwd,
      model: workSessions.model,
      status: workSessions.status,
      createdAt: workSessions.createdAt,
      lastSeenAt: workSessions.lastSeenAt,
      endedAt: workSessions.endedAt,
    })
    .from(workSessions)
    .innerJoin(schema.user, eq(workSessions.userId, schema.user.id))
    .where(or(ne(workSessions.status, 'ended'), gte(workSessions.endedAt, since)))
    .orderBy(desc(workSessions.lastSeenAt))
    .limit(200)
    .all()
  return rows.map((r) => {
    const l = live.get(r.id)
    return {
      id: r.id,
      userId: r.userId,
      name: r.name,
      email: r.email,
      hostname: r.hostname,
      cwd: r.cwd,
      model: r.model,
      status: (l?.status ?? r.status) as Status,
      connected: !!l?.bridge,
      waitingApproval: l?.open.size ?? 0,
      createdAt: r.createdAt.getTime(),
      lastSeenAt: r.lastSeenAt.getTime(),
      endedAt: r.endedAt?.getTime() ?? null,
    }
  })
}

/** On startup: sessions left 'working'/'idle' by a previous process get a grace period for their bridge to return. */
export function recoverWorkSessions() {
  const rows = db
    .select({ id: workSessions.id, userId: workSessions.userId, status: workSessions.status })
    .from(workSessions)
    .where(inArray(workSessions.status, ['working', 'waiting', 'idle']))
    .orderBy(asc(workSessions.createdAt))
    .all()
  for (const r of rows) {
    const l = getLive(r.id, r.userId, r.status === 'waiting' ? 'working' : (r.status as Status))
    l.endTimer = setTimeout(() => endSession(r.id, l), BRIDGE_GRACE_MS)
  }
}
