import type { ChatMessage, ToolStep } from '../types'
import { chatFiles, runPython } from './python'

export { MAX_TOOL_ROUNDS, parseToolArgs, toolDefinitions, toolInstructions } from './prompt'
export type { ToolOptions } from './prompt'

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

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}
