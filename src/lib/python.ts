import type { ChatMessage } from '../types'
import type { RunRequest } from './python.worker'

export interface PythonResult {
  stdout: string
  result?: string
  error?: string
  /** PNG data URLs of matplotlib figures */
  figures: string[]
  durationMs: number
}

const FIRST_RUN_TIMEOUT = 240_000 // includes downloading Pyodide + packages
const RUN_TIMEOUT = 90_000

let worker: Worker | null = null
let ready = false
let seq = 0
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()

function getWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./python.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (e) => {
    const p = pending.get(e.data.id)
    if (!p) return
    pending.delete(e.data.id)
    ready = true
    p.resolve(e.data)
  }
  worker.onerror = (e) => reset(new Error(`Python worker crashed: ${e.message}`))
  return worker
}

/** Kill the worker (e.g. runaway code); the next run starts a fresh interpreter. */
function reset(reason: Error) {
  worker?.terminate()
  worker = null
  ready = false
  for (const p of pending.values()) p.reject(reason)
  pending.clear()
}

function call(msg: Omit<RunRequest, 'id'>, signal?: AbortSignal): Promise<any> {
  const id = ++seq
  const timeoutMs = ready ? RUN_TIMEOUT : FIRST_RUN_TIMEOUT
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reset(new Error(`timed out after ${timeoutMs / 1000}s (the Python session was restarted)`)), timeoutMs)
    const done = <T,>(fn: (v: T) => void) => (v: T) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn(v)
    }
    const onAbort = () => reset(new DOMException('Aborted', 'AbortError') as unknown as Error)
    signal?.addEventListener('abort', onAbort, { once: true })
    pending.set(id, { resolve: done(resolve), reject: done(reject) })
    getWorker().postMessage({ id, ...msg })
  })
}

/** Start downloading Pyodide in the background so the first run is quicker. */
export function warmUpPython() {
  if (!worker) call({ type: 'warmup' }).catch(() => {})
}

/** Files attached anywhere in the chat, written into Python's working directory (/data). */
export function chatFiles(history: ChatMessage[]): { name: string; data: string | Uint8Array }[] {
  const out = new Map<string, string | Uint8Array>()
  for (const m of history) {
    for (const a of m.attachments ?? []) {
      const name = a.name.replace(/[/\\]/g, '_')
      if (a.kind === 'document') out.set(name, a.text)
      else {
        const b64 = a.dataUrl.slice(a.dataUrl.indexOf(',') + 1)
        out.set(name, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))
      }
    }
  }
  return [...out].map(([name, data]) => ({ name, data }))
}

export async function runPython(
  session: string,
  code: string,
  files: { name: string; data: string | Uint8Array }[],
  signal?: AbortSignal,
): Promise<PythonResult> {
  const t0 = performance.now()
  const r = await call({ type: 'run', session, code, files }, signal)
  if (!r.ok) throw new Error(r.error)
  return {
    stdout: r.stdout ?? '',
    result: r.result ?? undefined,
    error: r.error ?? undefined,
    figures: (r.figures ?? []).map((b: string) => `data:image/png;base64,${b}`),
    durationMs: Math.round(performance.now() - t0),
  }
}
