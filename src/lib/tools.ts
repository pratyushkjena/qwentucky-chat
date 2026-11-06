import type { ChatMessage, ToolStep } from '../types'
import { chatFiles, runPython } from './python'

export interface ToolOptions {
  search: boolean
  python: boolean
}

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

/** Max model turns that may call tools before it must answer. */
export const MAX_TOOL_ROUNDS = 8

export function toolDefinitions(opts: ToolOptions): unknown[] {
  return [...(opts.search ? WEB_TOOLS : []), ...(opts.python ? [PYTHON_TOOL] : [])]
}

export function toolInstructions(opts: ToolOptions, history: ChatMessage[], now = new Date()): string {
  if (!opts.search && !opts.python) return ''
  const parts: string[] = []
  if (opts.search) {
    const local = now.toLocaleString('en-GB', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'longOffset',
    })
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    parts.push(
      'You can use the web: web_search searches the internet and fetch_page reads a web page.',
      `Current date and time: ${local} (${tz}).`,
      '- Search when the question involves current or recent information, specific facts, prices, weather, news, or anything you are not sure about. Do not search for things you can answer reliably yourself (math, writing, general coding help).',
      '- Search results are only snippets. Use fetch_page on the 1–3 most relevant URLs when you need details.',
      '- In your answer, cite the sources you used inline as markdown links, e.g. [BBC](https://www.bbc.com/...). Only cite pages that appeared in your results.',
    )
  }
  if (opts.python) {
    const files = chatFiles(history).map((f) => f.name)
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

export interface ToolRun {
  ok: boolean
  content: string
  data?: ToolStep['data']
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…[${s.length - n} more characters truncated]` : s)

async function runPythonTool(args: Record<string, unknown>, session: string, history: ChatMessage[], signal: AbortSignal): Promise<ToolRun> {
  const code = String(args.code ?? '')
  if (!code.trim()) return { ok: false, content: 'Error: no code given.', data: { code } }
  try {
    const r = await runPython(session, code, chatFiles(history), signal)
    const parts: string[] = []
    if (r.stdout) parts.push(`Output:\n${clip(r.stdout, 8000)}`)
    if (r.result !== undefined) parts.push(`Result: ${clip(r.result, 4000)}`)
    if (r.error) parts.push(`Error:\n${clip(r.error, 4000)}`)
    if (r.figures.length) parts.push(`[${r.figures.length} figure${r.figures.length > 1 ? 's were' : ' was'} displayed to the user]`)
    if (!parts.length) parts.push('(no output; use print() to show values)')
    return {
      ok: !r.error,
      content: parts.join('\n\n'),
      data: { code, stdout: r.stdout, result: r.result, pyError: r.error, figures: r.figures, durationMs: r.durationMs },
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    return { ok: false, content: `Error: Python failed to run: ${(e as Error).message}`, data: { code, pyError: (e as Error).message } }
  }
}

async function runWebTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolRun> {
  const res = await fetch(`/local/tools/${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal,
  })
  if (!res.ok) return { ok: false, content: `Error: tool call failed (HTTP ${res.status}).` }
  return res.json()
}

export interface ToolContext {
  /** Python namespace key: one per chat. */
  session: string
  history: ChatMessage[]
  signal: AbortSignal
}

export function executeTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolRun> {
  if (name === 'run_python') return runPythonTool(args, ctx.session, ctx.history, ctx.signal)
  if (name === 'web_search' || name === 'fetch_page') return runWebTool(name, args, ctx.signal)
  return Promise.resolve({ ok: false, content: `Error: unknown tool "${name}".` })
}

export function parseToolArgs(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}
