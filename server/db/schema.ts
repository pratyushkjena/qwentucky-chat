// Database schema (SQLite via Drizzle). Change it here, then `npm run db:generate` to write a migration.
//
// The first tables are Better Auth's (user/session/account/verification, the admin plugin's role/banned
// columns, and the passkey plugin's passkey table). Their names and columns must match what Better Auth expects.

import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

const now = sql`(cast(unixepoch('subsecond') * 1000 as integer))`
const ts = (name: string) => integer(name, { mode: 'timestamp_ms' })

// ----- Better Auth -----

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: ts('created_at').notNull().default(now),
  updatedAt: ts('updated_at').notNull().default(now),
  /** 'admin' | 'member' */
  role: text('role').default('member'),
  /** Disabled accounts are "banned" in Better Auth's admin plugin. */
  banned: integer('banned', { mode: 'boolean' }).default(false),
  banReason: text('ban_reason'),
  banExpires: ts('ban_expires'),
})

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: ts('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: ts('created_at').notNull().default(now),
    updatedAt: ts('updated_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    impersonatedBy: text('impersonated_by'),
  },
  (t) => [index('session_user_idx').on(t.userId)],
)

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: ts('access_token_expires_at'),
    refreshTokenExpiresAt: ts('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: ts('created_at').notNull().default(now),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('account_user_idx').on(t.userId)],
)

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdAt: ts('created_at').notNull().default(now),
    updatedAt: ts('updated_at').notNull().default(now),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
)

/** WebAuthn credentials (Face ID / Touch ID / Windows Hello / security keys), from Better Auth's passkey plugin. */
export const passkey = sqliteTable(
  'passkey',
  {
    id: text('id').primaryKey(),
    name: text('name'),
    publicKey: text('public_key').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    credentialID: text('credential_id').notNull(),
    counter: integer('counter').notNull(),
    deviceType: text('device_type').notNull(),
    backedUp: integer('backed_up', { mode: 'boolean' }).notNull(),
    transports: text('transports'),
    createdAt: ts('created_at').default(now),
    aaguid: text('aaguid'),
  },
  (t) => [index('passkey_user_idx').on(t.userId), uniqueIndex('passkey_credential_idx').on(t.credentialID)],
)

// ----- qt-chat -----

/** Single-use invite links. Only the SHA-256 of the token is stored. */
export const invites = sqliteTable('invites', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  email: text('email'),
  role: text('role').notNull().default('member'),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().default(now),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  usedBy: text('used_by').references(() => user.id, { onDelete: 'set null' }),
  revokedAt: ts('revoked_at'),
})

export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    autoTitle: integer('auto_title', { mode: 'boolean' }).notNull().default(true),
    systemPrompt: text('system_prompt').notNull().default(''),
    /** ConversationSummary as JSON */
    summary: text('summary', { mode: 'json' }),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('conversations_user_updated_idx').on(t.userId, t.updatedAt)],
)

export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    /** Position in the conversation (0-based). */
    seq: integer('seq').notNull(),
    role: text('role').notNull(),
    content: text('content').notNull().default(''),
    reasoning: text('reasoning'),
    toolSteps: text('tool_steps', { mode: 'json' }),
    stats: text('stats', { mode: 'json' }),
    /** Everything else on ChatMessage (thinking, webSearch, python, finishReason, stopped, error). */
    meta: text('meta', { mode: 'json' }),
    /** For branching later (keeping old versions after edit / regenerate). */
    parentId: text('parent_id'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull().default(now),
  },
  (t) => [index('messages_conversation_seq_idx').on(t.conversationId, t.seq)],
)

/** Attachments. Bytes live on disk (files/<user>/<id>); documents keep their extracted text here. */
export const files = sqliteTable(
  'files',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    messageId: text('message_id').references(() => messages.id, { onDelete: 'cascade' }),
    /** Order among the message's attachments. */
    position: integer('position').notNull().default(0),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    /** Relative to the files directory; null for documents (text only). */
    path: text('path'),
    text: text('text'),
    pages: integer('pages'),
    truncated: integer('truncated', { mode: 'boolean' }),
    width: integer('width'),
    height: integer('height'),
    createdAt: ts('created_at').notNull().default(now),
  },
  (t) => [index('files_message_idx').on(t.messageId)],
)

export const usageEvents = sqliteTable(
  'usage_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id'),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
    durationMs: integer('duration_ms'),
    /** 'chat' | 'api' | 'agent' | 'runner' */
    source: text('source').notNull(),
    /** Which personal API key made the request (source 'api' or 'agent'). */
    apiKeyId: text('api_key_id'),
    /** Prices in effect when this was used, USD per 1M tokens, so changing prices never rewrites past bills. */
    priceIn: real('price_in').notNull().default(0),
    priceOut: real('price_out').notNull().default(0),
    at: ts('at').notNull().default(now),
  },
  (t) => [index('usage_user_at_idx').on(t.userId, t.at), index('usage_at_idx').on(t.at)],
)

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    hash: text('hash').notNull(),
    prefix: text('prefix').notNull(),
    createdAt: ts('created_at').notNull().default(now),
    lastUsedAt: ts('last_used_at'),
    revokedAt: ts('revoked_at'),
  },
  (t) => [uniqueIndex('api_keys_hash_idx').on(t.hash)],
)

/** Global settings: key -> JSON value. */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }),
  updatedAt: ts('updated_at').notNull().default(now),
})

/** Per-user preferences (the app's Settings object). */
export const userSettings = sqliteTable(
  'user_settings',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: text('value', { mode: 'json' }),
    updatedAt: ts('updated_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
)

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    target: text('target'),
    details: text('details', { mode: 'json' }),
    ip: text('ip'),
    at: ts('at').notNull().default(now),
  },
  (t) => [index('audit_at_idx').on(t.at)],
)

// ----- qt-work: remote-controlled qt-code sessions -----

/** A qt-code terminal session started with `qt --remote`, mirrored to the web app (server/routes/work.ts). */
export const workSessions = sqliteTable(
  'work_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** The personal API key (device) the bridge signed in with. */
    apiKeyId: text('api_key_id'),
    hostname: text('hostname').notNull(),
    cwd: text('cwd').notNull(),
    model: text('model'),
    clientVersion: text('client_version'),
    /** First prompt, shortened; shown in the sessions list. */
    title: text('title'),
    /** 'working' | 'waiting' (approval needed) | 'idle' | 'ended' */
    status: text('status').notNull().default('idle'),
    createdAt: ts('created_at').notNull().default(now),
    lastSeenAt: ts('last_seen_at').notNull().default(now),
    endedAt: ts('ended_at'),
  },
  (t) => [index('work_sessions_user_idx').on(t.userId, t.lastSeenAt)],
)

/** Completed events of a work session (messages, tool results, approvals). Streaming deltas are not stored. */
export const workEvents = sqliteTable(
  'work_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id')
      .notNull()
      .references(() => workSessions.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    /** The event as qt-code's dual output emitted it (JSON). */
    data: text('data', { mode: 'json' }).notNull(),
    at: ts('at').notNull().default(now),
  },
  (t) => [index('work_events_session_idx').on(t.sessionId, t.id)],
)
