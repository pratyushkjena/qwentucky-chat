// Usage metering, pricing and admin limits.
//
// Every model call made for a person (chat replies, chat summaries, /v1 API requests) is recorded in usage_events
// with the prices in effect at that moment, so cost = tokens × price is exact even after prices change.

import { eq } from 'drizzle-orm'
import { db, schema } from './db/index.ts'

const { settings, usageEvents } = schema

export interface Pricing {
  currency: 'USD'
  /** USD per 1M input (prompt) tokens */
  inputPerMTok: number
  /** USD per 1M output (completion) tokens */
  outputPerMTok: number
}

export interface Limits {
  /** Upper bound on max_tokens for any one reply or API request; null = no cap beyond the model's context. */
  maxOutputTokens: number | null
}

const DEFAULTS = {
  pricing: { currency: 'USD', inputPerMTok: 0.15, outputPerMTok: 0.5 } as Pricing,
  limits: { maxOutputTokens: null } as Limits,
}

const cache = new Map<string, unknown>()

function readSetting<K extends keyof typeof DEFAULTS>(key: K): (typeof DEFAULTS)[K] {
  if (!cache.has(key)) {
    const row = db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get()
    cache.set(key, { ...DEFAULTS[key], ...((row?.value as object | null) ?? {}) })
  }
  return cache.get(key) as (typeof DEFAULTS)[K]
}

function writeSetting<K extends keyof typeof DEFAULTS>(key: K, value: (typeof DEFAULTS)[K]) {
  db.insert(settings)
    .values({ key, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } })
    .run()
  cache.set(key, value)
}

export const getPricing = () => readSetting('pricing')
export const getLimits = () => readSetting('limits')

const price = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10_000

export function setPricing(p: { inputPerMTok?: unknown; outputPerMTok?: unknown }): Pricing {
  if (!price(p.inputPerMTok) || !price(p.outputPerMTok)) throw new Error('Prices must be numbers between 0 and 10000 (USD per 1M tokens).')
  const next: Pricing = { currency: 'USD', inputPerMTok: p.inputPerMTok as number, outputPerMTok: p.outputPerMTok as number }
  writeSetting('pricing', next)
  return next
}

export function setLimits(l: { maxOutputTokens?: unknown }): Limits {
  const v = l.maxOutputTokens
  if (v !== null && !(typeof v === 'number' && Number.isInteger(v) && v >= 16 && v <= 131_072)) {
    throw new Error('Max output tokens must be a whole number from 16 to 131072, or empty for no cap.')
  }
  const next: Limits = { maxOutputTokens: v as number | null }
  writeSetting('limits', next)
  return next
}

/** Apply the admin cap to a requested max_tokens (undefined = the client didn't ask for a limit). */
export function capMaxTokens(requested: number | undefined): number | undefined {
  const cap = getLimits().maxOutputTokens
  if (cap == null) return requested
  return requested == null ? cap : Math.min(requested, cap)
}

/** USD for some tokens at the given prices. */
export const costOf = (promptTokens: number, completionTokens: number, p: { inputPerMTok: number; outputPerMTok: number }) =>
  (promptTokens * p.inputPerMTok + completionTokens * p.outputPerMTok) / 1e6

export function recordUsage(e: {
  userId: string
  source: 'chat' | 'api' | 'agent' | 'runner'
  promptTokens?: number | null
  completionTokens?: number | null
  durationMs?: number
  conversationId?: string | null
  apiKeyId?: string | null
}) {
  if (!e.promptTokens && !e.completionTokens) return
  const p = getPricing()
  try {
    db.insert(usageEvents)
      .values({
        userId: e.userId,
        conversationId: e.conversationId ?? null,
        promptTokens: e.promptTokens ?? null,
        completionTokens: e.completionTokens ?? null,
        durationMs: e.durationMs == null ? null : Math.round(e.durationMs),
        source: e.source,
        apiKeyId: e.apiKeyId ?? null,
        priceIn: p.inputPerMTok,
        priceOut: p.outputPerMTok,
      })
      .run()
  } catch (err) {
    console.error('usage log failed', (err as Error).message)
  }
}

/**
 * Cap max_tokens and ask for usage on streams, on an OpenAI-style request body (in place).
 * `max_completion_tokens` is the newer name for the same thing.
 */
export function prepareModelRequest(json: Record<string, unknown>) {
  const asked = (k: string) => (typeof json[k] === 'number' ? (json[k] as number) : undefined)
  if (json.max_completion_tokens != null) {
    const v = capMaxTokens(asked('max_completion_tokens'))
    if (v != null) json.max_completion_tokens = v
  } else {
    const v = capMaxTokens(asked('max_tokens'))
    if (v != null) json.max_tokens = v
  }
  if (json.stream === true) json.stream_options = { ...(json.stream_options as object), include_usage: true }
}

/**
 * Pass a model response through unchanged while picking up its token usage (a JSON body, or the last SSE chunk
 * carrying "usage"). `onUsage` runs once, when the response ends or the client goes away.
 */
export function meterStream(
  body: ReadableStream<Uint8Array>,
  onUsage: (u: { prompt_tokens?: number; completion_tokens?: number } | undefined) => void,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  let tail = ''
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined
  let done = false
  const finish = () => {
    if (done) return
    done = true
    onUsage(usage)
  }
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
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const { value, done: end } = await reader.read()
        if (end) {
          finish()
          ctrl.close()
          return
        }
        scan(decoder.decode(value, { stream: true }))
        ctrl.enqueue(value)
      } catch (e) {
        finish()
        ctrl.error(e)
      }
    },
    cancel(reason) {
      finish()
      return reader.cancel(reason)
    },
  })
}
