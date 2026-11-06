import type { ApiErrorInfo, ErrorKind, ServerConfig } from '../types'
import { readChatStream, type StreamEvent } from './sse'
import type { ApiMessage } from './attachments'

export class ApiError extends Error implements ApiErrorInfo {
  kind: ErrorKind
  status: number
  detail?: string

  constructor(info: ApiErrorInfo) {
    super(info.message)
    this.kind = info.kind
    this.status = info.status
    this.detail = info.detail
  }

  toInfo(): ApiErrorInfo {
    return { kind: this.kind, status: this.status, message: this.message, detail: this.detail }
  }
}

async function errorFrom(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => '')
  try {
    const e = JSON.parse(text).error
    if (e?.message) return new ApiError({ kind: e.kind ?? 'upstream', status: res.status, message: e.message, detail: e.detail })
  } catch {
    // not our JSON error; fall through
  }
  return new ApiError({ kind: 'upstream', status: res.status, message: `HTTP ${res.status}`, detail: text.slice(0, 300) })
}

async function request(input: string, init?: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetch(input, init)
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    throw new ApiError({
      kind: 'proxy',
      status: 0,
      message: 'Lost contact with the qt-chat server. Check your internet connection.',
    })
  }
  if (res.status === 401) window.dispatchEvent(new Event('qt:signed-out'))
  if (!res.ok) throw await errorFrom(res)
  return res
}

export async function getServerConfig(): Promise<ServerConfig> {
  return (await request('/local/config')).json()
}

export async function saveBaseUrl(baseUrl: string): Promise<ServerConfig> {
  const res = await request('/local/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl }),
  })
  return res.json()
}

export interface ModelInfo {
  id: string
  max_model_len?: number
}

export async function testConnection(): Promise<{ models: ModelInfo[]; latencyMs: number }> {
  const t0 = performance.now()
  const res = await request('/api/models')
  const json = (await res.json()) as { data?: ModelInfo[] }
  return { models: json.data ?? [], latencyMs: Math.round(performance.now() - t0) }
}

export interface ChatRequest {
  messages: ApiMessage[]
  thinking: boolean
  temperature: number
  topP: number
  maxTokens: number
  /** OpenAI tool definitions; `toolChoice: 'none'` forces a final text answer. */
  tools?: unknown[]
  toolChoice?: 'auto' | 'none'
}

export async function* streamChat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  const res = await request('/api/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    signal,
    body: JSON.stringify({
      messages: req.messages,
      stream: true,
      stream_options: { include_usage: true },
      temperature: req.temperature,
      top_p: req.topP,
      max_tokens: req.maxTokens,
      chat_template_kwargs: { enable_thinking: req.thinking },
      ...(req.tools ? { tools: req.tools, tool_choice: req.toolChoice ?? 'auto' } : {}),
    }),
  })
  if (!res.body) throw new ApiError({ kind: 'upstream', status: res.status, message: 'Empty response body' })
  yield* readChatStream(res.body)
}

/** Human-friendly explanation + hint for each error kind. */
export function describeError(e: ApiErrorInfo): { title: string; hint?: string } {
  switch (e.kind) {
    case 'auth':
      return { title: 'Signed out', hint: 'Your session ended. Sign in again to continue.' }
    case 'down':
      return {
        title: 'Model server unreachable',
        hint: 'The model may be restarting. Try again in a minute; if it keeps happening, tell an admin.',
      }
    case 'config':
      return { title: 'Server configuration problem', hint: 'An admin needs to check the model settings in the server’s .env.' }
    case 'proxy':
      return { title: 'qt-chat server not responding', hint: 'Check your connection, then try again.' }
    case 'interrupted':
      return { title: 'Stream interrupted', hint: 'The connection dropped before the answer finished. Try regenerating.' }
    default:
      return { title: e.status ? `Server error (HTTP ${e.status})` : 'Error' }
  }
}
