import type { ChatMessage, ConversationSummary } from '../types'
import { buildApiMessages, CONTEXT_TOKENS, estimateTokens, sentImageIds, type ApiMessage } from './attachments'
import { streamChat } from './api'
import { toolDefinitions, toolInstructions, type ToolOptions } from './tools'

/** Messages after the summary cut (or all of them). */
export function liveMessages(history: ChatMessage[], summary?: ConversationSummary): ChatMessage[] {
  const cut = summary ? history.findIndex((m) => m.id === summary.upToId) : -1
  return cut >= 0 ? history.slice(cut + 1) : history
}

/** Build exactly what is sent to the model: system prompt (+ summary + tool instructions), live messages, tools. */
export function prepareRequest(
  history: ChatMessage[],
  systemPrompt: string,
  summary: ConversationSummary | undefined,
  opts: ToolOptions,
): { messages: ApiMessage[]; tools?: unknown[] } {
  const live = liveMessages(history, summary)
  const summarised = live.length < history.length
  const system = [
    systemPrompt.trim(),
    summarised ? `Summary of the earlier part of this conversation (those messages are no longer shown to you):\n${summary!.text}` : '',
    toolInstructions(opts, history),
  ]
    .filter(Boolean)
    .join('\n\n')
  const tools = toolDefinitions(opts)
  return { messages: buildApiMessages(live, system), tools: tools.length ? tools : undefined }
}

/** Qwen3-VL: one token per 32×32 pixel block (16px patches merged 2×2), plus start/end markers. */
const imageTokens = (w: number, h: number) => Math.ceil(w / 32) * Math.ceil(h / 32) + 2

export interface ContextUsage {
  /** Prompt tokens the next message would start from (before the user types anything). */
  used: number
  limit: number
  /** False if counted with the local estimate (server unreachable) or images are involved. */
  exact: boolean
}

/** Count tokens via the server's tokenizer; images are estimated from their size, since tokenizing them would upload them. */
export async function countContext(
  history: ChatMessage[],
  systemPrompt: string,
  summary: ConversationSummary | undefined,
  opts: ToolOptions,
  signal?: AbortSignal,
): Promise<ContextUsage> {
  const live = liveMessages(history, summary)
  const { messages, tools } = prepareRequest(history, systemPrompt, summary, opts)
  const keep = sentImageIds(live)
  let imgTokens = 0
  for (const m of live) for (const a of m.attachments ?? []) if (a.kind === 'image' && keep.has(a.id)) imgTokens += imageTokens(a.width, a.height)

  const textOnly = messages.map((m) =>
    Array.isArray(m.content) && m.role === 'user'
      ? { ...m, content: m.content.filter((p) => p.type === 'text').map((p) => (p.type === 'text' ? p.text : '')).join('\n\n') }
      : m,
  )
  try {
    const res = await fetch('/local/tokenize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: textOnly, ...(tools ? { tools } : {}) }),
      signal,
    })
    if (!res.ok) throw new Error(String(res.status))
    const { count, maxModelLen } = (await res.json()) as { count: number; maxModelLen?: number }
    if (typeof count !== 'number') throw new Error('no token count') // server without a usable /tokenize: estimate
    return { used: count + imgTokens, limit: maxModelLen ?? CONTEXT_TOKENS, exact: imgTokens === 0 }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    const text = JSON.stringify(textOnly) + (tools ? JSON.stringify(tools) : '')
    return { used: estimateTokens(text) + imgTokens, limit: CONTEXT_TOKENS, exact: false }
  }
}

/** Keep this many most-recent messages verbatim when summarising. */
export const KEEP_RECENT = 4

/** Messages a new summary would cover (everything live except the last KEEP_RECENT). */
export function summarisable(history: ChatMessage[], summary?: ConversationSummary): ChatMessage[] {
  const live = liveMessages(history, summary)
  return live.slice(0, Math.max(0, live.length - KEEP_RECENT))
}

function transcript(messages: ChatMessage[]): string {
  return messages
    .map((m) => {
      if (m.role === 'assistant') return `Assistant: ${m.content || '(no answer)'}`
      const atts = (m.attachments ?? []).map((a) =>
        a.kind === 'image'
          ? `[Image: ${a.name}]`
          : `[Document: ${a.name}]\n${a.text.length > 20_000 ? `${a.text.slice(0, 20_000)}\n[…document truncated]` : a.text}`,
      )
      return `User: ${[...atts, m.content].filter(Boolean).join('\n')}`
    })
    .join('\n\n')
}

/** Ask the model for a dense summary of `messages` (folding in any previous summary). */
export async function summarise(messages: ChatMessage[], previous: ConversationSummary | undefined, signal: AbortSignal): Promise<string> {
  const input = [
    previous ? `Summary of everything before this:\n${previous.text}` : '',
    `<conversation>\n${transcript(messages)}\n</conversation>`,
  ]
    .filter(Boolean)
    .join('\n\n')
  const stream = streamChat(
    {
      messages: [
        {
          role: 'system',
          content:
            'You compress chat histories. Write a summary that will replace the original messages as context for continuing the conversation. ' +
            'Keep every fact, decision, name, number, date, requirement, preference, code identifier and open question that could matter later; ' +
            'drop greetings and repetition. Use concise bullet points grouped by topic, in the third person ("The user…", "The assistant…"). ' +
            'Include short code snippets only if they are needed to continue. Aim for under 700 words.',
        },
        { role: 'user', content: input },
      ],
      thinking: false,
      temperature: 0.3,
      topP: 0.8,
      maxTokens: 2048,
    },
    signal,
  )
  let text = ''
  for await (const ev of stream) {
    if (ev.type === 'content') text += ev.text
    if (ev.type === 'error') throw new Error(ev.message)
  }
  if (!text.trim()) throw new Error('The model returned an empty summary.')
  return text.trim()
}
