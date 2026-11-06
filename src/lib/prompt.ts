// Building exactly what is sent to the model. Shared by the browser and the server (server/generate.ts),
// so keep it free of DOM / Node specifics.

import type { ChatMessage, ConversationSummary, DocumentAttachment, ImageAttachment } from '../types'

/** The model server accepts at most 4 images in the whole request, history included. */
export const MAX_IMAGES_PER_REQUEST = 4

/** Max model turns that may call tools before it must answer. */
export const MAX_TOOL_ROUNDS = 8

export interface ToolOptions {
  search: boolean
  python: boolean
}

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
export interface ToolCallSpec {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}
export type ApiMessage =
  | { role: 'system' | 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCallSpec[] }
  | { role: 'tool'; tool_call_id: string; content: string }

// ----- Tools -----

const WEB_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web. Returns result titles, URLs and short snippets. Use for current events, recent facts, prices, weather, or anything you are unsure about.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Search query, written like you would type it into a search engine' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_page',
      description: 'Fetch a web page and return its readable text. Use on the most relevant search results when snippets are not enough.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Full http(s) URL from the search results' } },
        required: ['url'],
      },
    },
  },
]

const PYTHON_TOOL = {
  type: 'function',
  function: {
    name: 'run_python',
    description:
      'Run Python 3 code in a sandbox and get back printed output, the value of the last expression, any error, and whether charts were produced. Variables persist between calls in this chat.',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string', description: 'Python source code to execute' } },
      required: ['code'],
    },
  },
}

export function toolDefinitions(opts: ToolOptions): unknown[] {
  return [...(opts.search ? WEB_TOOLS : []), ...(opts.python ? [PYTHON_TOOL] : [])]
}

/** Names attached files get in Python's working directory (last one wins for duplicates). */
export function chatFileNames(history: ChatMessage[]): string[] {
  const names = new Set<string>()
  for (const m of history) for (const a of m.attachments ?? []) names.add(a.name.replace(/[/\\]/g, '_'))
  return [...names]
}

/** `timeZone` is the user's (IANA name); defaults to wherever this code runs. */
export function toolInstructions(opts: ToolOptions, history: ChatMessage[], now = new Date(), timeZone?: string): string {
  if (!opts.search && !opts.python) return ''
  const parts: string[] = []
  if (opts.search) {
    let tz = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone
    let local: string
    const fmt = (zone: string) =>
      now.toLocaleString('en-GB', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'longOffset',
        timeZone: zone,
      })
    try {
      local = fmt(tz)
    } catch {
      tz = 'UTC'
      local = fmt(tz)
    }
    parts.push(
      'You can use the web: web_search searches the internet and fetch_page reads a web page.',
      `Current date and time: ${local} (${tz}).`,
      '- Search when the question involves current or recent information, specific facts, prices, weather, news, or anything you are not sure about. Do not search for things you can answer reliably yourself (math, writing, general coding help).',
      '- Search results are only snippets. Use fetch_page on the 1–3 most relevant URLs when you need details.',
      '- In your answer, cite the sources you used inline as markdown links, e.g. [BBC](https://www.bbc.com/...). Only cite pages that appeared in your results.',
    )
  }
  if (opts.python) {
    const files = chatFileNames(history)
    parts.push(
      'You can run Python with the run_python tool (Python 3 via Pyodide, sandboxed in the user\'s browser).',
      '- Use it for arithmetic, statistics, data analysis, unit conversions and charts instead of computing in your head. Check results before reporting them.',
      '- numpy, pandas, matplotlib, scipy, sympy, scikit-learn and other common packages load automatically on import. There is no pip and no internet access from Python.',
      '- Use print() to see values; the last expression\'s value is also returned. matplotlib figures are shown to the user automatically, so don\'t save them to files or call plt.savefig.',
      files.length
        ? `- Files attached in this chat are in the working directory: ${files.map((f) => `"${f}"`).join(', ')} (PDF and Word files are stored as their extracted text).`
        : '- No files are attached in this chat.',
      '- Do not paste the full code into your final answer unless the user asks for it; they can see the code you ran.',
    )
  }
  return parts.join('\n')
}

export function parseToolArgs(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

// ----- Messages -----

/**
 * Ids of images that still fit in the request: the newest MAX_IMAGES_PER_REQUEST across the conversation.
 * Older images are replaced by a short text note when the history is sent.
 */
export function sentImageIds(messages: ChatMessage[]): Set<string> {
  const ids = new Set<string>()
  for (let i = messages.length - 1; i >= 0 && ids.size < MAX_IMAGES_PER_REQUEST; i--) {
    const imgs = (messages[i].attachments ?? []).filter((a) => a.kind === 'image')
    for (let j = imgs.length - 1; j >= 0 && ids.size < MAX_IMAGES_PER_REQUEST; j--) ids.add(imgs[j].id)
  }
  return ids
}

function documentBlock(d: DocumentAttachment): string {
  const meta = [`name="${d.name.replace(/"/g, "'")}"`, d.pages ? `pages="${d.pages}"` : '', d.truncated ? 'truncated="true"' : '']
  return `<document ${meta.filter(Boolean).join(' ')}>\n${d.text}\n</document>`
}

/** Build the request messages. Earlier assistant turns send only `content`, never reasoning. */
export function buildApiMessages(history: ChatMessage[], systemPrompt: string): ApiMessage[] {
  const keep = sentImageIds(history)
  const out: ApiMessage[] = systemPrompt.trim() ? [{ role: 'system', content: systemPrompt }] : []
  for (const m of history) {
    if (m.role === 'assistant') {
      if (m.content.trim()) out.push({ role: 'assistant', content: m.content })
      continue
    }
    const atts = m.attachments ?? []
    const docs = atts.filter((a): a is DocumentAttachment => a.kind === 'document')
    const images = atts.filter((a): a is ImageAttachment => a.kind === 'image')
    const dropped = images.filter((a) => !keep.has(a.id))
    const textParts = [
      ...docs.map(documentBlock),
      ...dropped.map((a) => `[Image "${a.name}" was attached here earlier but is no longer included.]`),
      m.content,
    ].filter((t) => t.trim())
    const text = textParts.join('\n\n')
    const sent = images.filter((a) => keep.has(a.id))
    if (!sent.length) {
      out.push({ role: 'user', content: text })
      continue
    }
    out.push({
      role: 'user',
      content: [
        ...sent.map((a): ContentPart => ({ type: 'image_url', image_url: { url: a.dataUrl } })),
        ...(text ? [{ type: 'text' as const, text }] : []),
      ],
    })
  }
  return out
}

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
  timeZone?: string,
): { messages: ApiMessage[]; tools?: unknown[] } {
  const live = liveMessages(history, summary)
  const summarised = live.length < history.length
  const system = [
    systemPrompt.trim(),
    summarised ? `Summary of the earlier part of this conversation (those messages are no longer shown to you):\n${summary!.text}` : '',
    toolInstructions(opts, history, new Date(), timeZone),
  ]
    .filter(Boolean)
    .join('\n\n')
  const tools = toolDefinitions(opts)
  return { messages: buildApiMessages(live, system), tools: tools.length ? tools : undefined }
}
