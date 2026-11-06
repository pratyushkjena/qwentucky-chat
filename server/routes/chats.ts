// Conversations, messages and attachments, scoped to the signed-in user.
//
//   GET    /api/chats              list (no messages)
//   GET    /api/chats/:id          one conversation with messages and attachments
//   POST   /api/chats/:id/sync     create/update the conversation, upsert + delete messages (one transaction)
//   DELETE /api/chats/:id
//   GET    /api/me/settings, PUT /api/me/settings   the app's per-user Settings object

import fs from 'node:fs'
import path from 'node:path'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { config } from '../config.ts'
import { db, schema } from '../db/index.ts'
import { activeGeneration } from '../generate.ts'
import { jsonError } from '../model.ts'

const { conversations, messages, files, userSettings } = schema

// ----- Wire types (mirror src/types.ts) -----

interface ImageAtt {
  id: string
  kind: 'image'
  name: string
  mime: string
  dataUrl?: string
  width: number
  height: number
  size: number
}
interface DocAtt {
  id: string
  kind: 'document'
  name: string
  mime: string
  text: string
  size: number
  pages?: number
  truncated?: boolean
}
type Att = ImageAtt | DocAtt

interface WireMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  attachments?: Att[]
  reasoning?: string
  createdAt: number
  toolSteps?: unknown[]
  stats?: Record<string, unknown>
  // meta
  thinking?: boolean
  webSearch?: boolean
  python?: boolean
  finishReason?: string
  stopped?: boolean
  error?: unknown
}

interface WireConversationMeta {
  title: string
  autoTitle: boolean
  systemPrompt: string
  summary?: unknown
  createdAt: number
  updatedAt: number
}

const META_KEYS = ['thinking', 'webSearch', 'python', 'finishReason', 'stopped', 'error'] as const
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_IMAGE_BYTES = 12 * 1024 * 1024

class BadRequest extends Error {}

const userDir = (userId: string) => path.join(config.filesDir, userId)

function unlinkQuiet(rel: string | null) {
  if (!rel) return
  fs.rm(path.join(config.filesDir, rel), { force: true }, () => {})
}

// ----- Reading -----

function toWireAttachment(f: typeof files.$inferSelect): Att | null {
  if (f.kind === 'image') {
    let dataUrl = ''
    try {
      if (f.path) dataUrl = `data:${f.mime};base64,${fs.readFileSync(path.join(config.filesDir, f.path)).toString('base64')}`
    } catch {
      // file missing on disk: show a broken image rather than failing the chat
    }
    return { id: f.id, kind: 'image', name: f.name, mime: f.mime, dataUrl, width: f.width ?? 0, height: f.height ?? 0, size: f.size }
  }
  if (f.kind === 'document') {
    return {
      id: f.id,
      kind: 'document',
      name: f.name,
      mime: f.mime,
      text: f.text ?? '',
      size: f.size,
      ...(f.pages != null ? { pages: f.pages } : {}),
      ...(f.truncated ? { truncated: true } : {}),
    }
  }
  return null
}

function toWireMessage(m: typeof messages.$inferSelect, atts: Att[]): WireMessage {
  const meta = (m.meta ?? {}) as Record<string, unknown>
  return {
    id: m.id,
    role: m.role as WireMessage['role'],
    content: m.content,
    createdAt: m.createdAt.getTime(),
    ...(atts.length ? { attachments: atts } : {}),
    ...(m.reasoning != null ? { reasoning: m.reasoning } : {}),
    ...(m.toolSteps != null ? { toolSteps: m.toolSteps as unknown[] } : {}),
    ...(m.stats != null ? { stats: m.stats as Record<string, unknown> } : {}),
    ...meta,
  }
}

function toWireConversation(c: typeof conversations.$inferSelect) {
  return {
    id: c.id,
    title: c.title,
    autoTitle: c.autoTitle,
    systemPrompt: c.systemPrompt,
    ...(c.summary != null ? { summary: c.summary } : {}),
    pinned: c.pinned,
    createdAt: c.createdAt.getTime(),
    updatedAt: c.updatedAt.getTime(),
  }
}

function ownConversation(userId: string, id: string) {
  return db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
    .get()
}

// ----- Writing -----

function validateMeta(x: unknown): WireConversationMeta {
  const m = x as Partial<WireConversationMeta>
  if (!m || typeof m !== 'object') throw new BadRequest('conversation must be an object')
  if (typeof m.title !== 'string' || m.title.length > 500) throw new BadRequest('invalid title')
  if (typeof m.systemPrompt !== 'string' || m.systemPrompt.length > 200_000) throw new BadRequest('invalid systemPrompt')
  if (typeof m.createdAt !== 'number' || typeof m.updatedAt !== 'number') throw new BadRequest('invalid timestamps')
  return {
    title: m.title,
    autoTitle: Boolean(m.autoTitle),
    systemPrompt: m.systemPrompt,
    summary: m.summary ?? null,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  }
}

function validateMessage(x: unknown): WireMessage {
  const m = x as Partial<WireMessage>
  if (!m || typeof m !== 'object') throw new BadRequest('message must be an object')
  if (typeof m.id !== 'string' || !ID_RE.test(m.id)) throw new BadRequest('invalid message id')
  if (m.role !== 'user' && m.role !== 'assistant') throw new BadRequest('invalid role')
  if (typeof m.content !== 'string') throw new BadRequest('invalid content')
  if (typeof m.createdAt !== 'number') throw new BadRequest('invalid createdAt')
  if (m.attachments != null && (!Array.isArray(m.attachments) || m.attachments.length > 32)) throw new BadRequest('invalid attachments')
  return m as WireMessage
}

/** Writes new image bytes to disk; returns the files row to insert. Existing (already uploaded) ids return null. */
function prepareAttachment(userId: string, messageId: string, a: Att, position: number, existing: Map<string, typeof files.$inferSelect>) {
  if (typeof a?.id !== 'string' || !ID_RE.test(a.id)) throw new BadRequest('invalid attachment id')
  const prev = existing.get(a.id)
  if (prev) {
    if (prev.userId !== userId) throw new BadRequest('invalid attachment id')
    return { update: { id: a.id, messageId, position } }
  }
  const name = String(a.name ?? 'file').slice(0, 300)
  if (a.kind === 'image') {
    const m = /^data:([a-z0-9.+/-]+);base64,(.*)$/s.exec(a.dataUrl ?? '')
    if (!m) throw new BadRequest(`image "${name}" has no data`)
    const mime = m[1]
    if (!IMAGE_MIMES.has(mime)) throw new BadRequest(`unsupported image type ${mime}`)
    const bytes = Buffer.from(m[2], 'base64')
    if (bytes.length > MAX_IMAGE_BYTES) throw new BadRequest(`image "${name}" is too large`)
    fs.mkdirSync(userDir(userId), { recursive: true, mode: 0o700 })
    const rel = path.join(userId, a.id)
    fs.writeFileSync(path.join(config.filesDir, rel), bytes, { mode: 0o600 })
    return {
      insert: {
        id: a.id,
        userId,
        messageId,
        position,
        kind: 'image',
        name,
        mime,
        size: bytes.length,
        path: rel,
        width: Math.round(Number(a.width) || 0),
        height: Math.round(Number(a.height) || 0),
      } satisfies typeof files.$inferInsert,
    }
  }
  if (a.kind === 'document') {
    if (typeof a.text !== 'string' || a.text.length > 1_000_000) throw new BadRequest(`document "${name}" has no text`)
    return {
      insert: {
        id: a.id,
        userId,
        messageId,
        position,
        kind: 'document',
        name,
        mime: String(a.mime ?? 'text/plain').slice(0, 100),
        size: Math.round(Number(a.size) || a.text.length),
        text: a.text,
        pages: a.pages != null ? Math.round(Number(a.pages)) : null,
        truncated: Boolean(a.truncated),
      } satisfies typeof files.$inferInsert,
    }
  }
  throw new BadRequest('unknown attachment kind')
}

// ----- Routes -----

export const chatRoutes = new Hono<AppEnv>()

chatRoutes.get('/api/chats', (c) => {
  const rows = db
    .select()
    .from(conversations)
    .where(and(eq(conversations.userId, c.get('user')!.id), eq(conversations.archived, false)))
    .orderBy(desc(conversations.updatedAt))
    .all()
  return c.json(rows.map((r) => ({ ...toWireConversation(r), ...(activeGeneration(r.id) ? { generating: true } : {}) })))
})

/** A conversation with messages and attachments (images inline as data URLs), or null if it isn't the user's. */
export function loadConversationWire(userId: string, id: string) {
  const conv = ownConversation(userId, id)
  if (!conv) return null
  const msgs = db.select().from(messages).where(eq(messages.conversationId, conv.id)).orderBy(asc(messages.seq)).all()
  const ids = msgs.map((m) => m.id)
  const fileRows = ids.length
    ? db.select().from(files).where(inArray(files.messageId, ids)).orderBy(asc(files.position)).all()
    : []
  const byMsg = new Map<string, Att[]>()
  for (const f of fileRows) {
    const a = toWireAttachment(f)
    if (a && f.messageId) byMsg.set(f.messageId, [...(byMsg.get(f.messageId) ?? []), a])
  }
  return { ...toWireConversation(conv), messages: msgs.map((m) => toWireMessage(m, byMsg.get(m.id) ?? [])) }
}

chatRoutes.get('/api/chats/:id', (c) => {
  const conv = loadConversationWire(c.get('user')!.id, c.req.param('id'))
  if (!conv) return jsonError(404, 'forbidden', 'Conversation not found')
  const gen = activeGeneration(conv.id)
  // While a reply is being written, show its latest state (the database copy lags by up to a second).
  return c.json({
    ...conv,
    generating: Boolean(gen),
    messages: gen ? conv.messages.map((m) => (m.id === gen.message.id ? gen.message : m)) : conv.messages,
  })
})

chatRoutes.post('/api/chats/:id/sync', async (c) => {
  const userId = c.get('user')!.id
  const id = c.req.param('id')
  if (!ID_RE.test(id)) return jsonError(400, 'upstream', 'Invalid conversation id')
  let body: { conversation?: unknown; upserts?: { message: unknown; seq: number }[]; deletes?: string[] }
  try {
    body = await c.req.json()
  } catch {
    return jsonError(400, 'upstream', 'Invalid JSON')
  }

  try {
    const existing = db.select().from(conversations).where(eq(conversations.id, id)).get()
    if (existing && existing.userId !== userId) return jsonError(404, 'forbidden', 'Conversation not found')
    const meta = body.conversation != null ? validateMeta(body.conversation) : null
    if (!existing && !meta) return jsonError(404, 'forbidden', 'Conversation not found')

    if (activeGeneration(id) && ((body.upserts ?? []).length || (body.deletes ?? []).length)) {
      return jsonError(409, 'upstream', 'A reply is being written in this chat. Try again when it finishes.')
    }
    const upserts = (body.upserts ?? []).map((u) => ({ message: validateMessage(u?.message), seq: Math.round(Number(u?.seq)) }))
    if (upserts.some((u) => !Number.isFinite(u.seq) || u.seq < 0)) throw new BadRequest('invalid seq')
    const deletes = (body.deletes ?? []).filter((d) => typeof d === 'string' && ID_RE.test(d))

    // Messages that already exist must belong to this conversation.
    const touched = [...upserts.map((u) => u.message.id), ...deletes]
    const existingMsgs = touched.length ? db.select().from(messages).where(inArray(messages.id, touched)).all() : []
    for (const m of existingMsgs) if (m.conversationId !== id) throw new BadRequest('message belongs to another conversation')

    // Attachments: write new images to disk before the transaction (cleaned up below if it fails).
    const attIds = upserts.flatMap((u) => (u.message.attachments ?? []).map((a) => String(a?.id)))
    const existingFiles = new Map(
      (attIds.length ? db.select().from(files).where(inArray(files.id, attIds)).all() : []).map((f) => [f.id, f]),
    )
    const fileOps = upserts.flatMap((u) =>
      u.message.role === 'user'
        ? (u.message.attachments ?? []).map((a, i) => prepareAttachment(userId, u.message.id, a, i, existingFiles))
        : [],
    )
    const removedPaths = deletes.length
      ? db.select({ path: files.path }).from(files).where(inArray(files.messageId, deletes)).all().map((f) => f.path)
      : []

    try {
      db.transaction((tx) => {
        if (meta) {
          const values = {
            title: meta.title,
            autoTitle: meta.autoTitle,
            systemPrompt: meta.systemPrompt,
            summary: meta.summary,
            updatedAt: new Date(meta.updatedAt),
          }
          if (existing) tx.update(conversations).set(values).where(eq(conversations.id, id)).run()
          else tx.insert(conversations).values({ id, userId, ...values, createdAt: new Date(meta.createdAt) }).run()
        }
        if (deletes.length) tx.delete(messages).where(and(eq(messages.conversationId, id), inArray(messages.id, deletes))).run()
        for (const { message: m, seq } of upserts) {
          const extra: Record<string, unknown> = {}
          for (const k of META_KEYS) if (m[k] !== undefined) extra[k] = m[k]
          const values = {
            conversationId: id,
            seq,
            role: m.role,
            content: m.content,
            reasoning: m.reasoning ?? null,
            toolSteps: m.toolSteps ?? null,
            stats: m.stats ?? null,
            meta: Object.keys(extra).length ? extra : null,
            createdAt: new Date(m.createdAt),
            updatedAt: new Date(),
          }
          tx.insert(messages)
            .values({ id: m.id, ...values })
            .onConflictDoUpdate({ target: messages.id, set: values })
            .run()
        }
        for (const op of fileOps) {
          if ('insert' in op && op.insert) tx.insert(files).values(op.insert).run()
          else if ('update' in op && op.update) {
            tx.update(files).set({ messageId: op.update.messageId, position: op.update.position }).where(eq(files.id, op.update.id)).run()
          }
        }
        if (!meta && (upserts.length || deletes.length)) {
          tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, id)).run()
        }
      })
    } catch (e) {
      for (const op of fileOps) if ('insert' in op && op.insert?.path) unlinkQuiet(op.insert.path)
      throw e
    }
    removedPaths.forEach(unlinkQuiet)
    return c.json({ ok: true })
  } catch (e) {
    if (e instanceof BadRequest) return jsonError(400, 'upstream', e.message)
    throw e
  }
})

chatRoutes.delete('/api/chats/:id', (c) => {
  const userId = c.get('user')!.id
  const conv = ownConversation(userId, c.req.param('id'))
  if (!conv) return jsonError(404, 'forbidden', 'Conversation not found')
  activeGeneration(conv.id)?.abort.abort() // stop a reply being written in it
  const paths = db
    .select({ path: files.path })
    .from(files)
    .innerJoin(messages, eq(files.messageId, messages.id))
    .where(eq(messages.conversationId, conv.id))
    .all()
    .map((r) => r.path)
  db.delete(conversations).where(eq(conversations.id, conv.id)).run()
  paths.forEach(unlinkQuiet)
  return c.json({ ok: true })
})

chatRoutes.get('/api/me/settings', (c) => {
  const row = db
    .select()
    .from(userSettings)
    .where(and(eq(userSettings.userId, c.get('user')!.id), eq(userSettings.key, 'app')))
    .get()
  return c.json({ settings: row?.value ?? null })
})

chatRoutes.put('/api/me/settings', async (c) => {
  const userId = c.get('user')!.id
  const text = await c.req.text()
  if (text.length > 64 * 1024) return jsonError(413, 'upstream', 'Settings too large')
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return jsonError(400, 'upstream', 'Invalid JSON')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return jsonError(400, 'upstream', 'Settings must be an object')
  db.insert(userSettings)
    .values({ userId, key: 'app', value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: [userSettings.userId, userSettings.key], set: { value, updatedAt: new Date() } })
    .run()
  return c.json({ ok: true })
})
