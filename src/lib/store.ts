import { clear, createStore, values } from 'idb-keyval'
import type { ChatMessage, Conversation, Settings } from '../types'
import { ApiError } from './api'

// ----- Server storage -----
// Conversations live on the qt-chat server so they follow you across devices.

async function call<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, { credentials: 'same-origin', ...init })
  if (!res.ok) {
    let info = { kind: 'upstream' as const, status: res.status, message: `HTTP ${res.status}` }
    try {
      const e = (await res.json()).error
      if (e?.message) info = { ...info, ...e, status: res.status }
    } catch {
      // not JSON
    }
    if (res.status === 401) window.dispatchEvent(new Event('qt:signed-out'))
    throw new ApiError(info)
  }
  return res.json() as Promise<T>
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

/** Conversation list without messages (`messages` is empty until loadConversation). */
export async function listConversations(): Promise<Conversation[]> {
  const rows = await call<Omit<Conversation, 'messages'>[]>('/api/chats')
  return rows.map((r) => ({ ...r, messages: [] }))
}

export const loadConversation = (id: string) => call<Conversation>(`/api/chats/${encodeURIComponent(id)}`)

export interface SyncPayload {
  conversation?: Pick<Conversation, 'title' | 'autoTitle' | 'systemPrompt' | 'summary' | 'createdAt' | 'updatedAt'>
  upserts?: { message: ChatMessage; seq: number }[]
  deletes?: string[]
}

export const syncConversation = (id: string, payload: SyncPayload) =>
  call<{ ok: true }>(`/api/chats/${encodeURIComponent(id)}/sync`, json(payload))

export const deleteConversation = (id: string) =>
  call<{ ok: true }>(`/api/chats/${encodeURIComponent(id)}`, { method: 'DELETE' })

// ----- Settings -----
// Saved per account on the server; a local copy makes the theme etc. apply instantly on load.

export const DEFAULT_SETTINGS: Settings = {
  thinkingDefault: true,
  webSearchDefault: false,
  pythonDefault: false,
  thinkingOn: { temperature: 0.6, topP: 0.95 },
  thinkingOff: { temperature: 0.7, topP: 0.8 },
  maxTokens: 4096,
  defaultSystemPrompt: '',
  theme: 'dark',
}

// Storage names from v0.1. Kept so settings and old chats saved in a browser are still found.
const SETTINGS_KEY = 'qwen-chat:settings'

export function mergeSettings(s: Partial<Settings> | null | undefined): Settings {
  if (!s || typeof s !== 'object') return DEFAULT_SETTINGS
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    thinkingOn: { ...DEFAULT_SETTINGS.thinkingOn, ...s.thinkingOn },
    thinkingOff: { ...DEFAULT_SETTINGS.thinkingOff, ...s.thinkingOff },
  }
}

/** Last settings seen on this device (instant start); the server copy replaces them once loaded. */
export function loadCachedSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (raw) return mergeSettings(JSON.parse(raw))
  } catch {
    // ignore corrupt / unavailable storage
  }
  return DEFAULT_SETTINGS
}

export async function loadServerSettings(): Promise<Settings | null> {
  const r = await call<{ settings: Partial<Settings> | null }>('/api/me/settings')
  return r.settings ? mergeSettings(r.settings) : null
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
  } catch {
    // ignore
  }
  return call('/api/me/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) })
}

// ----- Import from this browser (v0.1 kept chats in IndexedDB) -----

const legacyStore = () => createStore('qwen-chat', 'conversations')

export async function loadLegacyConversations(): Promise<Conversation[]> {
  try {
    const all = await values<Conversation>(legacyStore())
    return all.filter((c) => c && c.id && Array.isArray(c.messages)).sort((a, b) => a.updatedAt - b.updatedAt)
  } catch {
    return []
  }
}

/** Upload a conversation as-is (keeps its ids). Large chats go in batches so no request gets huge. */
export async function uploadConversation(c: Conversation) {
  const { id, title, autoTitle, systemPrompt, summary, createdAt, updatedAt } = c
  const conversation = { title: title || 'Imported chat', autoTitle: autoTitle ?? false, systemPrompt: systemPrompt ?? '', summary, createdAt, updatedAt }
  const msgs = c.messages.map((message, seq) => ({ message, seq }))
  let batch: typeof msgs = []
  let bytes = 0
  const flush = async (first: boolean) => {
    await syncConversation(id, { ...(first ? { conversation } : {}), upserts: batch })
    batch = []
    bytes = 0
  }
  let first = true
  for (const m of msgs) {
    const size = JSON.stringify(m).length
    if (batch.length && bytes + size > 20 * 1024 * 1024) {
      await flush(first)
      first = false
    }
    batch.push(m)
    bytes += size
  }
  if (first || batch.length) await flush(first)
  // Keep the original "last updated" time (message uploads bump it).
  await syncConversation(id, { conversation })
}

export async function clearLegacyConversations() {
  try {
    await clear(legacyStore())
  } catch {
    // ignore
  }
}

/** Accepts a qt-chat JSON export (one conversation, or an array of them). */
export function parseExport(text: string): Conversation[] {
  const data = JSON.parse(text)
  const list = Array.isArray(data) ? data : [data]
  return list.filter((c): c is Conversation => c && typeof c.id === 'string' && Array.isArray(c.messages))
}
