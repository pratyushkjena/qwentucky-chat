// Client for server-side generation (server/generate.ts). The server writes the reply and saves it; this
// follows its event stream, reconnects after network drops, and runs Python when the server asks.

import type { ChatMessage } from '../types'
import { ApiError } from './api'
import { uid } from './util'

/** Identifies this tab, so the server sends Python calls to the tab that started a reply. */
export const CLIENT_ID = uid()

export interface GenerateBody {
  assistantId: string
  thinking: boolean
  search: boolean
  python: boolean
  temperature: number
  topP: number
  maxTokens: number
}

export interface StreamHandlers {
  snapshot: (m: ChatMessage) => void
  delta: (d: { r?: string; c?: string }) => void
  patch: (p: Partial<ChatMessage>) => void
  python: (stepId: string, code: string) => void
  done: (m: ChatMessage) => void
}

/** 'done': finished; 'lost': connection dropped mid-reply; 'none': nothing is being generated. */
export type StreamEnd = 'done' | 'lost' | 'none'

async function errorFrom(res: Response): Promise<ApiError> {
  let info = { kind: 'upstream' as const, status: res.status, message: `HTTP ${res.status}` }
  try {
    const e = (await res.json()).error
    if (e?.message) info = { ...info, ...e, status: res.status }
  } catch {
    // not JSON
  }
  if (res.status === 401) window.dispatchEvent(new Event('qt:signed-out'))
  return new ApiError(info)
}

async function consume(res: Response, h: StreamHandlers): Promise<StreamEnd> {
  if (!res.body) return 'lost'
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return 'lost'
      buf += decoder.decode(value, { stream: true })
      for (;;) {
        const m = /\r?\n\r?\n/.exec(buf)
        if (!m) break
        const block = buf.slice(0, m.index)
        buf = buf.slice(m.index + m[0].length)
        let event = 'message'
        const data: string[] = []
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
        }
        if (!data.length) continue // comment / keep-alive
        const payload = JSON.parse(data.join('\n'))
        if (event === 'snapshot') h.snapshot(payload.message)
        else if (event === 'delta') h.delta(payload)
        else if (event === 'patch') h.patch(payload)
        else if (event === 'python') h.python(payload.stepId, payload.code)
        else if (event === 'done') {
          h.done(payload.message)
          return 'done'
        }
      }
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    return 'lost'
  }
}

/** Start a reply to the conversation's last message and follow it. Throws ApiError if it can't start. */
export async function startGeneration(convId: string, body: GenerateBody, h: StreamHandlers, signal: AbortSignal): Promise<StreamEnd> {
  let res: Response
  try {
    res = await fetch(`/api/chats/${encodeURIComponent(convId)}/generate`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ ...body, clientId: CLIENT_ID, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      signal,
    })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    return 'lost' // the request may or may not have reached the server; the caller reconnects to find out
  }
  if (!res.ok) throw await errorFrom(res)
  return consume(res, h)
}

/** Follow a reply already in progress (started here before a drop, or on another device). */
export async function followGeneration(convId: string, h: StreamHandlers, signal: AbortSignal): Promise<StreamEnd> {
  let res: Response
  try {
    res = await fetch(`/api/chats/${encodeURIComponent(convId)}/stream?clientId=${CLIENT_ID}`, { credentials: 'same-origin', signal })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    return 'lost'
  }
  if (res.status === 204) return 'none'
  if (!res.ok) throw await errorFrom(res)
  return consume(res, h)
}

export async function stopGeneration(convId: string) {
  await fetch(`/api/chats/${encodeURIComponent(convId)}/stop`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }).catch(() => {})
}

export async function sendToolResult(convId: string, stepId: string, result: unknown) {
  await fetch(`/api/chats/${encodeURIComponent(convId)}/python/${encodeURIComponent(stepId)}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(result),
  }).catch(() => {})
}
