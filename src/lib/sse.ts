// Streaming parser for OpenAI-compatible chat completions, including the reasoning fields that vLLM and llama.cpp add.
// Shared by the UI and scripts/test-stream.ts, so keep it free of DOM / Node specifics.

export interface Usage {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

export type StreamEvent =
  | { type: 'reasoning'; text: string }
  | { type: 'content'; text: string }
  | { type: 'tool_call'; index: number; id?: string; name?: string; args?: string }
  | { type: 'finish'; reason: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'error'; message: string }

/** Incremental SSE decoder: feed it text, get back complete `data:` payloads. */
export class SSEDecoder {
  private buffer = ''

  push(text: string): string[] {
    this.buffer += text
    const out: string[] = []
    // Events are separated by a blank line (\n\n, or \r\n\r\n).
    for (;;) {
      const m = /\r?\n\r?\n/.exec(this.buffer)
      if (!m) break
      const raw = this.buffer.slice(0, m.index)
      this.buffer = this.buffer.slice(m.index + m[0].length)
      const data = extractData(raw)
      if (data !== null) out.push(data)
    }
    return out
  }

  /** Call at end of stream to get a trailing event that had no terminating blank line. */
  flush(): string[] {
    const rest = this.buffer
    this.buffer = ''
    const data = rest.trim() ? extractData(rest) : null
    return data !== null ? [data] : []
  }
}

function extractData(rawEvent: string): string | null {
  const lines: string[] = []
  for (const line of rawEvent.split(/\r?\n/)) {
    if (line.startsWith(':')) continue // comment / keep-alive
    if (line.startsWith('data:')) lines.push(line.slice(line[5] === ' ' ? 6 : 5))
  }
  return lines.length ? lines.join('\n') : null
}

/** Turn one `data:` payload into zero or more events. Returns null for the [DONE] sentinel. */
export function parseChunk(data: string): StreamEvent[] | null {
  if (data.trim() === '[DONE]') return null
  let json: any
  try {
    json = JSON.parse(data)
  } catch {
    return []
  }
  const events: StreamEvent[] = []
  if (json.error) {
    events.push({ type: 'error', message: json.error.message ?? String(json.error) })
    return events
  }
  const choice = json.choices?.[0]
  const delta = choice?.delta ?? {}
  // vLLM >= 0.10 uses `reasoning`; older builds use `reasoning_content`.
  const reasoning = delta.reasoning ?? delta.reasoning_content
  if (typeof reasoning === 'string' && reasoning) events.push({ type: 'reasoning', text: reasoning })
  if (typeof delta.content === 'string' && delta.content) events.push({ type: 'content', text: delta.content })
  // Tool calls stream as fragments keyed by index: id + name first, then pieces of the JSON arguments.
  for (const tc of delta.tool_calls ?? []) {
    events.push({ type: 'tool_call', index: tc.index ?? 0, id: tc.id, name: tc.function?.name, args: tc.function?.arguments })
  }
  if (choice?.finish_reason) events.push({ type: 'finish', reason: choice.finish_reason })
  if (json.usage) events.push({ type: 'usage', usage: json.usage })
  return events
}

/** Read a fetch() response body as a stream of chat events. */
export async function* readChatStream(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const sse = new SSEDecoder()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      const payloads = done ? [...sse.push(decoder.decode()), ...sse.flush()] : sse.push(decoder.decode(value, { stream: true }))
      for (const p of payloads) {
        const events = parseChunk(p)
        if (events === null) return
        yield* events
      }
      if (done) return
    }
  } finally {
    reader.releaseLock()
  }
}
