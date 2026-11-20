// qt-work: follow and drive your qt-code terminal sessions (started with `qt --remote`) from the browser or a
// phone. Server side: server/routes/work.ts. Events are qt-code's dual-output stream (Claude-style messages).

import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react'
import { api } from '../lib/auth'
import type { CurrentUser } from '../types'
import { CheckIcon, ChevronIcon, CodeIcon, PaperclipIcon, SendIcon, TrashIcon, XIcon } from './icons'
import { Markdown } from './Markdown'
import { SidebarHeader } from './SidebarHeader'
import { ThinkingPanel } from './ThinkingPanel'

// ----- Types -----

type Status = 'working' | 'waiting' | 'idle' | 'ended'

interface SessionInfo {
  id: string
  hostname: string
  cwd: string
  model: string | null
  title: string | null
  status: Status
  connected: boolean
  waiting: number
  createdAt: number
  lastSeenAt: number
  endedAt: number | null
}

type Block =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; is_error?: boolean; content: unknown }
  | { type: string; [k: string]: unknown }

interface WorkEvent {
  type: string
  subtype?: string
  uuid?: string
  message?: { id?: string; role?: string; content?: Block[] | string }
  event?: { type: string; index?: number; content_block?: { type: string }; delta?: { type: string; text?: string; thinking?: string } }
  request_id?: string
  request?: { subtype?: string; tool_name?: string; tool_use_id?: string; input?: Record<string, unknown> }
  response?: { request_id?: string; tool_use_id?: string; response?: { allowed?: boolean; answers?: Record<string, string> }; subtype?: string }
  file?: WorkFile
}

/** A figure, PDF or document the session made (uploaded by the qt-code bridge). */
interface WorkFile {
  id: string
  path: string
  name: string
  ext: string
  size: number
  inline: boolean
}

interface Detail {
  session: SessionInfo
  events: WorkEvent[]
  truncated: boolean
  open: WorkEvent[]
  partial: WorkEvent[]
}

// ----- Helpers -----

const UPLOAD_REF = /@(\S*qt-work-uploads\S*)/g
const FILES_MARKER = '--- Content from referenced files ---'

function basename(p: string) {
  const parts = p.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? p
}

function ago(ms: number) {
  const s = Math.round((Date.now() - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(ms).toLocaleDateString()
}

/** The prompt as typed: without file contents qt-code expanded, and with uploaded images counted. */
function cleanPrompt(text: string): { text: string; images: number } {
  const before = text.split(FILES_MARKER)[0]
  const images = [...before.matchAll(UPLOAD_REF)].length
  return { text: before.replace(UPLOAD_REF, '').trim(), images }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : ''))
      .filter(Boolean)
      .join('\n')
  }
  return content == null ? '' : JSON.stringify(content, null, 2)
}

/** One line describing a tool call. */
function toolSummary(name: string, input: Record<string, unknown> = {}): string {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
  if (name === 'ask_user_question') return questionsOf(input).map((q) => q.question).join(' · ') || 'Question'
  return (
    s('command') ||
    s('file_path') ||
    s('absolute_path') ||
    s('path') ||
    s('pattern') ||
    s('query') ||
    s('url') ||
    s('description') ||
    s('prompt').slice(0, 120) ||
    (Object.keys(input).length ? JSON.stringify(input).slice(0, 160) : name)
  )
}

interface AskQuestion {
  question: string
  header: string
  options: { label: string; description?: string }[]
  multiSelect?: boolean
}

/** The questions in an ask_user_question call, ignoring anything malformed. */
function questionsOf(input: Record<string, unknown>): AskQuestion[] {
  const qs = Array.isArray(input.questions) ? input.questions : []
  return qs
    .filter((q): q is AskQuestion => !!q && typeof q === 'object' && typeof (q as AskQuestion).question === 'string')
    .map((q) => ({ ...q, options: Array.isArray(q.options) ? q.options.filter((o) => o && typeof o.label === 'string') : [] }))
}

const STATUS_LABEL: Record<Status, string> = { working: 'Working', waiting: 'Needs approval', idle: 'Idle', ended: 'Ended' }

function StatusPill({ status, connected }: { status: Status; connected: boolean }) {
  const offline = status !== 'ended' && !connected
  const cls =
    status === 'waiting'
      ? 'border-warning/50 text-warning'
      : status === 'working' && !offline
        ? 'border-accent/50 text-accent'
        : 'border-line text-faint'
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${cls}`}>
      <span
        className={`size-1.5 rounded-full ${
          status === 'waiting' ? 'bg-warning' : status === 'working' && !offline ? 'animate-pulse bg-accent' : status === 'idle' && !offline ? 'bg-success' : 'bg-faint'
        }`}
      />
      {offline ? 'Reconnecting…' : STATUS_LABEL[status]}
    </span>
  )
}

// ----- Transcript model -----

type Item =
  | { kind: 'user'; key: string; text: string; images: number }
  | { kind: 'thinking'; key: string; text: string; active: boolean }
  | { kind: 'text'; key: string; text: string; streaming: boolean }
  | { kind: 'tool'; key: string; id: string; name: string; input: Record<string, unknown>; result?: { text: string; error: boolean } }
  | { kind: 'decision'; key: string; allowed: boolean; answered: boolean }
  | { kind: 'file'; key: string; file: WorkFile }

function buildItems(events: WorkEvent[], partial: WorkEvent[]): Item[] {
  const items: Item[] = []
  const tools = new Map<string, Extract<Item, { kind: 'tool' }>>()
  events.forEach((ev, i) => {
    const key = ev.uuid ?? String(i)
    if (ev.type === 'user') {
      const content = ev.message?.content
      if (typeof content === 'string') {
        const p = cleanPrompt(content)
        items.push({ kind: 'user', key, ...p })
        return
      }
      for (const [j, b] of (content ?? []).entries()) {
        if (b.type === 'text' && typeof (b as { text?: unknown }).text === 'string') {
          const p = cleanPrompt((b as { text: string }).text)
          if (p.text || p.images) items.push({ kind: 'user', key: `${key}-${j}`, ...p })
        } else if (b.type === 'tool_result') {
          const r = b as { tool_use_id: string; is_error?: boolean; content: unknown }
          const t = tools.get(r.tool_use_id)
          if (t) t.result = { text: resultText(r.content), error: !!r.is_error }
        }
      }
    } else if (ev.type === 'assistant') {
      const content = Array.isArray(ev.message?.content) ? ev.message.content : []
      for (const [j, b] of content.entries()) {
        const k = `${key}-${j}`
        if (b.type === 'thinking' && (b as { thinking?: string }).thinking) items.push({ kind: 'thinking', key: k, text: String((b as { thinking: string }).thinking), active: false })
        else if (b.type === 'text' && (b as { text?: string }).text) items.push({ kind: 'text', key: k, text: String((b as { text: string }).text), streaming: false })
        else if (b.type === 'tool_use') {
          const u = b as { id: string; name: string; input: Record<string, unknown> }
          const item: Extract<Item, { kind: 'tool' }> = { kind: 'tool', key: k, id: u.id, name: u.name, input: u.input ?? {} }
          tools.set(u.id, item)
          items.push(item)
        }
      }
    } else if (ev.type === 'file' && ev.file) {
      items.push({ kind: 'file', key: `file-${ev.file.id}`, file: ev.file })
    } else if (ev.type === 'control_response') {
      const allowed = ev.response?.response?.allowed
      if (typeof allowed === 'boolean') items.push({ kind: 'decision', key, allowed, answered: !!ev.response?.response?.answers })
      // A denied call never gets a result; show it as cancelled instead of running.
      const t = ev.response?.tool_use_id ? tools.get(ev.response.tool_use_id) : undefined
      if (allowed === false && t && !t.result) t.result = { text: 'Denied', error: true }
    }
  })
  // The assistant message still streaming.
  const blocks = new Map<number, { type: string; text: string }>()
  for (const ev of partial) {
    const e = ev.event
    if (!e || e.index == null) continue
    if (e.type === 'content_block_start') blocks.set(e.index, { type: e.content_block?.type ?? 'text', text: '' })
    else if (e.type === 'content_block_delta') {
      const b = blocks.get(e.index) ?? { type: e.delta?.type === 'thinking_delta' ? 'thinking' : 'text', text: '' }
      b.text += e.delta?.text ?? e.delta?.thinking ?? ''
      blocks.set(e.index, b)
    }
  }
  const order = [...blocks.keys()].sort((a, b) => a - b)
  for (const [n, idx] of order.entries()) {
    const b = blocks.get(idx)!
    const last = n === order.length - 1
    if (b.type === 'thinking' && b.text) items.push({ kind: 'thinking', key: `partial-${idx}`, text: b.text, active: last })
    else if (b.type === 'text' && b.text) items.push({ kind: 'text', key: `partial-${idx}`, text: b.text, streaming: last })
  }
  return items
}

// ----- Pieces -----

/** Paths inside the project are shown relative to it. */
function relativize(text: string, cwd: string) {
  return cwd && cwd !== '/' ? text.split(cwd.replace(/\/+$/, '') + '/').join('') : text
}

function ToolCard({ item, cwd }: { item: Extract<Item, { kind: 'tool' }>; cwd: string }) {
  const [open, setOpen] = useState(false)
  const summary = relativize(toolSummary(item.name, item.input), cwd)
  const running = !item.result
  return (
    <div className="rounded-lg border border-line bg-surface/60 text-sm">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-2 text-left">
        <ChevronIcon className={`size-3.5 shrink-0 text-faint transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="shrink-0 font-medium text-muted">{item.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-faint">{summary}</span>
        {running ? (
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-accent" title="Running" />
        ) : item.result?.error ? (
          <XIcon className="size-4 shrink-0 text-danger" />
        ) : (
          <CheckIcon className="size-4 shrink-0 text-success" />
        )}
      </button>
      {open && (
        <div className="space-y-2 border-t border-line px-3 py-2">
          <pre className="max-h-60 overflow-auto rounded bg-bg/60 p-2 font-mono text-xs whitespace-pre-wrap text-muted">{JSON.stringify(item.input, null, 2)}</pre>
          {item.result && (
            <pre className={`max-h-80 overflow-auto rounded bg-bg/60 p-2 font-mono text-xs whitespace-pre-wrap ${item.result.error ? 'text-danger' : 'text-fg'}`}>
              {item.result.text || '(no output)'}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

const fileUrl = (sessionId: string, f: WorkFile, download = false) =>
  `/api/work/sessions/${encodeURIComponent(sessionId)}/files/${encodeURIComponent(f.id)}${download ? '?download=1' : ''}`

const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])

/** A file the session made: images shown inline, PDFs in a viewer, everything downloadable. */
function FileCard({ sessionId, file }: { sessionId: string; file: WorkFile }) {
  const [showPdf, setShowPdf] = useState(false)
  const isImage = IMAGE_EXTS.has(file.ext)
  return (
    <div className="overflow-hidden border border-line bg-surface/60">
      {isImage && (
        <a href={fileUrl(sessionId, file)} target="_blank" rel="noreferrer" className="block bg-black/40">
          <img src={fileUrl(sessionId, file)} alt={file.name} loading="lazy" className="mx-auto max-h-[28rem] w-auto max-w-full object-contain" />
        </a>
      )}
      {file.ext === 'pdf' && showPdf && <iframe src={fileUrl(sessionId, file)} title={file.name} className="h-[32rem] w-full border-0 bg-white" />}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
        <span className="label-mono shrink-0 text-earth">{file.ext}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={file.path}>
          {file.path}
        </span>
        <span className="text-xs text-faint">{formatSize(file.size)}</span>
        {file.ext === 'pdf' && (
          <button type="button" onClick={() => setShowPdf((v) => !v)} className="text-xs text-accent hover:underline">
            {showPdf ? 'Hide preview' : 'Preview'}
          </button>
        )}
        {file.inline && (
          <a href={fileUrl(sessionId, file)} target="_blank" rel="noreferrer" className="text-xs text-accent hover:underline">
            Open
          </a>
        )}
        <a href={fileUrl(sessionId, file, true)} download={file.name} className="border border-line px-2.5 py-1 text-xs hover:bg-surface-2">
          Download
        </a>
      </div>
    </div>
  )
}

/** Every file the session made, newest version of each path first. */
function FilesPanel({ sessionId, files, onClose }: { sessionId: string; files: WorkFile[]; onClose: () => void }) {
  return (
    <div className="shrink-0 border-b border-line bg-sidebar px-3 py-3">
      <div className="mx-auto max-w-3xl">
        <div className="mb-2 flex items-center justify-between">
          <span className="label-mono text-muted">Files from this session</span>
          <button type="button" onClick={onClose} aria-label="Close files" className="grid size-8 place-items-center text-faint hover:text-fg">
            <XIcon className="size-4" />
          </button>
        </div>
        {files.length === 0 ? (
          <p className="text-sm text-muted">
            None yet. Figures, PDFs and documents qt-code creates or changes in this session's folder show up here.
          </p>
        ) : (
          <ul className="max-h-64 space-y-1 overflow-y-auto">
            {files.map((f) => (
              <li key={f.id} className="flex items-center gap-3 text-sm">
                <span className="label-mono w-10 shrink-0 text-earth">{f.ext}</span>
                <a href={fileUrl(sessionId, f)} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-mono text-xs hover:underline" title={f.path}>
                  {f.path}
                </a>
                <span className="text-xs text-faint">{formatSize(f.size)}</span>
                <a href={fileUrl(sessionId, f, true)} download={f.name} className="text-xs text-accent hover:underline">
                  Download
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/** ask_user_question: the model's questions as choices, like the terminal's dialog. */
function QuestionCard({ questions, onAnswer, busy }: { questions: AskQuestion[]; onAnswer: (answers: Record<string, string> | null) => void; busy: boolean }) {
  const [picked, setPicked] = useState<Record<number, string[]>>({})
  const [other, setOther] = useState<Record<number, string>>({})
  const answerFor = (i: number) => [...(picked[i] ?? []), ...(other[i]?.trim() ? [other[i].trim()] : [])].join(', ')
  const complete = questions.every((_, i) => answerFor(i))
  const toggle = (i: number, label: string, multi: boolean) =>
    setPicked((p) => {
      const cur = p[i] ?? []
      if (multi) return { ...p, [i]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] }
      return { ...p, [i]: cur[0] === label ? [] : [label] }
    })
  return (
    <div className="space-y-4 border border-earth/40 bg-earth/5 p-4 text-sm">
      <div className="label-mono text-earth">qt-code has {questions.length === 1 ? 'a question' : `${questions.length} questions`}</div>
      {questions.map((q, i) => {
        const multi = !!q.multiSelect
        return (
          <fieldset key={i} className="space-y-2">
            <legend className="mb-2 text-[15px] font-medium">
              {q.header && <span className="label-mono mr-2 text-muted">{q.header}</span>}
              {q.question}
              {multi && <span className="ml-2 text-xs text-muted">(pick any)</span>}
            </legend>
            {q.options.map((o) => {
              const on = (picked[i] ?? []).includes(o.label)
              return (
                <button
                  key={o.label}
                  type="button"
                  role={multi ? 'checkbox' : 'radio'}
                  aria-checked={on}
                  onClick={() => toggle(i, o.label, multi)}
                  className={`block w-full border px-3 py-2 text-left transition-colors ${on ? 'border-earth bg-earth/15' : 'border-line hover:border-fg/40'}`}
                >
                  <span className="font-medium">{o.label}</span>
                  {o.description && <span className="mt-0.5 block text-xs text-muted">{o.description}</span>}
                </button>
              )
            })}
            <input
              value={other[i] ?? ''}
              onChange={(e) => {
                const v = e.target.value
                setOther((x) => ({ ...x, [i]: v }))
                if (!multi && v.trim()) setPicked((p) => ({ ...p, [i]: [] }))
              }}
              placeholder="Other: type your own answer"
              aria-label={`Other answer to: ${q.question}`}
              className="h-10 w-full border border-line bg-surface/60 px-3 outline-none placeholder:text-faint focus:border-earth"
            />
          </fieldset>
        )
      })}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy || !complete}
          onClick={() => onAnswer(Object.fromEntries(questions.map((_, i) => [String(i), answerFor(i)])))}
          className="bg-accent-strong px-4 py-2 text-sm font-medium text-accent-fg hover:bg-accent disabled:opacity-50"
        >
          Send answer{questions.length === 1 ? '' : 's'}
        </button>
        <button type="button" disabled={busy} onClick={() => onAnswer(null)} className="border border-line px-4 py-2 text-sm hover:bg-surface-2 disabled:opacity-50">
          Skip
        </button>
      </div>
    </div>
  )
}

function ApprovalCard({ req, onDecide, busy, cwd }: { req: WorkEvent; onDecide: (allowed: boolean, answers?: Record<string, string>) => void; busy: boolean; cwd: string }) {
  const r = req.request ?? {}
  if (r.tool_name === 'ask_user_question') {
    const qs = questionsOf(r.input ?? {})
    if (qs.length) return <QuestionCard questions={qs} busy={busy} onAnswer={(a) => (a ? onDecide(true, a) : onDecide(false))} />
  }
  const input = r.input ?? {}
  const command = typeof input.command === 'string' ? input.command : null
  const file = typeof input.file_path === 'string' ? input.file_path : null
  const oldStr = typeof input.old_string === 'string' ? input.old_string : null
  const newStr = typeof input.new_string === 'string' ? input.new_string : typeof input.content === 'string' ? input.content : null
  return (
    <div className="rounded-xl border border-warning/60 bg-warning/5 p-3 text-sm">
      <div className="mb-2 font-medium">
        qt-code wants to use <span className="font-mono">{r.tool_name ?? 'a tool'}</span>
      </div>
      {command && <pre className="mb-2 overflow-auto rounded bg-bg/70 p-2 font-mono text-xs whitespace-pre-wrap">{command}</pre>}
      {file && <div className="mb-1 truncate font-mono text-xs text-muted" title={file}>{relativize(file, cwd)}</div>}
      {oldStr != null && (
        <pre className="mb-1 max-h-48 overflow-auto rounded bg-danger/10 p-2 font-mono text-xs whitespace-pre-wrap text-danger">{oldStr}</pre>
      )}
      {newStr != null && <pre className="mb-2 max-h-64 overflow-auto rounded bg-success/10 p-2 font-mono text-xs whitespace-pre-wrap text-success">{newStr}</pre>}
      {!command && !file && <pre className="mb-2 max-h-48 overflow-auto rounded bg-bg/70 p-2 font-mono text-xs whitespace-pre-wrap">{JSON.stringify(input, null, 2)}</pre>}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(true)}
          className="rounded-lg bg-accent-strong px-4 py-1.5 text-sm font-medium text-accent-fg hover:bg-accent disabled:opacity-50"
        >
          Approve
        </button>
        <button type="button" disabled={busy} onClick={() => onDecide(false)} className="rounded-lg border border-line px-4 py-1.5 text-sm hover:bg-surface-2 disabled:opacity-50">
          Deny
        </button>
      </div>
    </div>
  )
}

interface PendingImage {
  name: string
  mime: string
  data: string
  url: string
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

function readImage(file: File): Promise<PendingImage> {
  return new Promise((resolve, reject) => {
    if (!IMAGE_TYPES.includes(file.type)) return reject(new Error('Images must be PNG, JPEG, GIF or WebP.'))
    if (file.size > 10 * 1024 * 1024) return reject(new Error(`${file.name} is over 10 MB.`))
    const fr = new FileReader()
    fr.onload = () => {
      const url = String(fr.result)
      resolve({ name: file.name, mime: file.type, data: url.slice(url.indexOf(',') + 1), url })
    }
    fr.onerror = () => reject(new Error(`Couldn't read ${file.name}.`))
    fr.readAsDataURL(file)
  })
}

/** qt-code permission modes (upstream approval modes). YOLO is left out here on purpose: type /approval-mode yolo. */
const MODES = [
  { value: 'plan', label: 'Plan: read-only, no changes' },
  { value: 'default', label: 'Ask: approve edits and commands' },
  { value: 'auto-edit', label: 'Accept edits: ask for commands' },
  { value: 'auto', label: 'Auto: model judges each action' },
]

function Composer({ disabled, onSend }: { disabled: boolean; onSend: (text: string, images: PendingImage[]) => Promise<void> }) {
  // The terminal can change the mode too (Shift+Tab), so this shows the last mode chosen here, not a live value.
  const [mode, setMode] = useState('')
  const setModeTo = async (value: string) => {
    setBusy(true)
    setError(null)
    try {
      await onSend(`/approval-mode ${value}`, [])
      setMode(value)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  const [text, setText] = useState('')
  const [images, setImages] = useState<PendingImage[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const add = async (files: File[]) => {
    setError(null)
    try {
      const read = await Promise.all(files.filter((f) => f.type.startsWith('image/')).map(readImage))
      setImages((cur) => {
        const next = [...cur, ...read]
        if (next.length > 4) setError('At most 4 images per message.')
        return next.slice(0, 4)
      })
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const send = async () => {
    if (busy || disabled || (!text.trim() && images.length === 0)) return
    setBusy(true)
    setError(null)
    try {
      await onSend(text, images)
      setText('')
      setImages([])
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const touch = window.matchMedia('(pointer: coarse)').matches
    if (e.key === 'Enter' && !e.shiftKey && !touch && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }
  const onPaste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files]
    if (files.some((f) => f.type.startsWith('image/'))) {
      e.preventDefault()
      void add(files)
    }
  }
  return (
    <div className="border-t border-line bg-bg p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {images.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {images.map((im, i) => (
            <div key={i} className="relative">
              <img src={im.url} alt={im.name} className="size-16 rounded-lg border border-line object-cover" />
              <button
                type="button"
                onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))}
                className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-surface-3 text-fg"
                aria-label={`Remove ${im.name}`}
              >
                <XIcon className="size-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      {error && <p className="mb-2 text-sm text-danger">{error}</p>}
      <div className="flex items-end gap-2 rounded-2xl border border-line bg-surface px-2 py-1.5 focus-within:border-accent/60">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={disabled}
          className="grid size-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40"
          aria-label="Attach images"
          title="Attach images"
        >
          <PaperclipIcon />
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={IMAGE_TYPES.join(',')}
          multiple
          hidden
          onChange={(e) => {
            void add([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onPaste={onPaste}
          disabled={disabled}
          rows={1}
          placeholder={disabled ? 'This session has ended' : 'Message qt-code…'}
          className="max-h-48 min-h-9 flex-1 resize-none bg-transparent py-2 text-[15px] outline-none placeholder:text-faint disabled:opacity-50"
          style={{ fieldSizing: 'content' } as React.CSSProperties}
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={disabled || busy || (!text.trim() && images.length === 0)}
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-strong text-accent-fg hover:bg-accent disabled:bg-surface-2 disabled:text-faint"
          aria-label="Send"
        >
          <SendIcon />
        </button>
      </div>
      <div className="mt-1.5 flex items-center gap-2">
        <select
          value={mode}
          disabled={disabled || busy}
          onChange={(e) => void setModeTo(e.target.value)}
          className="rounded-md border border-line bg-surface px-1.5 py-1 text-xs text-muted outline-none focus:border-accent/60 disabled:opacity-50"
          aria-label="Permission mode"
          title="Permission mode for this session (same as Shift+Tab in the terminal)"
        >
          <option value="" disabled>
            Mode…
          </option>
          {MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
        <p className="hidden text-xs text-faint md:block">Runs in your terminal session. Slash commands like /compress work too.</p>
      </div>
    </div>
  )
}

// ----- Session view -----

function SessionView({ id, onBack, onDeleted }: { id: string; onBack: () => void; onDeleted: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  const load = useCallback(async () => {
    try {
      setDetail(await api<Detail>(`/api/work/sessions/${encodeURIComponent(id)}`))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [id])

  useEffect(() => {
    setDetail(null)
    stick.current = true
    void load()
    const es = new EventSource(`/api/work/sessions/${encodeURIComponent(id)}/stream`)
    let first = true
    es.addEventListener('open', () => {
      // After a reconnect, re-read so nothing missed while offline is lost.
      if (!first) void load()
      first = false
    })
    es.addEventListener('status', (m) => {
      const s = JSON.parse((m as MessageEvent).data) as { status: Status; connected: boolean }
      setDetail((d) => (d ? { ...d, session: { ...d.session, status: s.status, connected: s.connected } } : d))
    })
    es.addEventListener('requests', (m) => {
      const { open } = JSON.parse((m as MessageEvent).data) as { open: string[] }
      setDetail((d) => (d ? { ...d, open: d.open.filter((o) => open.includes(o.request_id ?? '')) } : d))
    })
    es.addEventListener('event', (m) => {
      const ev = JSON.parse((m as MessageEvent).data) as WorkEvent
      setDetail((d) => {
        if (!d) return d
        if (ev.type === 'stream_event') {
          const t = ev.event?.type
          if (t === 'message_start') return { ...d, partial: [ev] }
          if (t === 'message_stop') return { ...d, partial: [] }
          return { ...d, partial: [...d.partial, ev] }
        }
        const next = { ...d, events: [...d.events, ev] }
        if (ev.type === 'assistant') next.partial = []
        if (ev.type === 'control_request') next.open = [...d.open, ev]
        if (ev.type === 'control_response') next.open = d.open.filter((o) => o.request_id !== ev.response?.request_id)
        if (ev.type === 'user' && !d.session.title) void load()
        return next
      })
    })
    return () => es.close()
  }, [id, load])

  const items = useMemo(() => (detail ? buildItems(detail.events, detail.partial) : []), [detail])
  const [showFiles, setShowFiles] = useState(false)
  const files = useMemo(() => {
    const latest = new Map<string, WorkFile>()
    for (const ev of detail?.events ?? []) if (ev.type === 'file' && ev.file) latest.set(ev.file.path, ev.file)
    return [...latest.values()].reverse()
  }, [detail])

  // Keep following new output unless the reader scrolled up.
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [items, detail?.open.length])

  const send = async (text: string, images: PendingImage[]) => {
    await api(`/api/work/sessions/${encodeURIComponent(id)}/submit`, {
      body: { text, images: images.map(({ name, mime, data }) => ({ name, mime, data })) },
    })
    stick.current = true
  }
  const decide = async (requestId: string, allowed: boolean, answers?: Record<string, string>) => {
    setBusy(true)
    try {
      await api(`/api/work/sessions/${encodeURIComponent(id)}/confirm`, { body: { requestId, allowed, answers } })
      setDetail((d) => (d ? { ...d, open: d.open.filter((o) => o.request_id !== requestId) } : d))
    } catch (e) {
      setError((e as Error).message)
      void load()
    }
    setBusy(false)
  }
  const remove = async () => {
    if (!window.confirm('Delete this session from qt-work? This only removes the history here.')) return
    try {
      await api(`/api/work/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' })
      onDeleted()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  if (!detail) {
    return (
      <div className="grid flex-1 place-items-center p-6 text-sm text-faint">
        {error ? (
          <div className="text-center">
            <p className="text-danger">{error}</p>
            <button type="button" onClick={onBack} className="mt-2 text-accent hover:underline">
              Back to sessions
            </button>
          </div>
        ) : (
          'Loading…'
        )}
      </div>
    )
  }
  const s = detail.session
  const ended = s.status === 'ended'
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <button type="button" onClick={onBack} className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface md:hidden" aria-label="Back">
          <ChevronIcon className="size-4 rotate-180" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{s.title || 'New session'}</div>
          <div className="truncate font-mono text-xs text-faint" title={`${s.hostname}:${s.cwd}`}>
            {s.hostname} · {s.cwd}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowFiles((v) => !v)}
          aria-expanded={showFiles}
          className={`flex h-8 items-center gap-1.5 border px-2.5 text-xs ${showFiles ? 'border-fg/50 text-fg' : 'border-line text-muted hover:text-fg'}`}
        >
          Files{files.length > 0 && <span className="text-earth">{files.length}</span>}
        </button>
        <StatusPill status={s.status} connected={s.connected} />
        {ended && (
          <button type="button" onClick={() => void remove()} className="grid size-8 place-items-center rounded-lg text-faint hover:bg-surface hover:text-danger" aria-label="Delete session" title="Delete">
            <TrashIcon className="size-4" />
          </button>
        )}
      </header>
      {showFiles && <FilesPanel sessionId={id} files={files} onClose={() => setShowFiles(false)} />}
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-3xl space-y-3 px-4 py-4">
          {detail.truncated && <p className="text-center text-xs text-faint">Older events are not shown.</p>}
          {items.length === 0 && (
            <p className="py-10 text-center text-sm text-muted">
              {ended ? 'This session ended without any messages.' : 'Connected. Send a message to start, or type in the terminal.'}
            </p>
          )}
          {items.map((it) => {
            switch (it.kind) {
              case 'user':
                return (
                  <div key={it.key} className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl bg-surface-2 px-3.5 py-2 text-[15px] whitespace-pre-wrap">
                      {it.text}
                      {it.images > 0 && (
                        <div className={`${it.text ? 'mt-1' : ''} text-xs text-muted`}>
                          📎 {it.images} image{it.images === 1 ? '' : 's'}
                        </div>
                      )}
                    </div>
                  </div>
                )
              case 'thinking':
                return <ThinkingPanel key={it.key} reasoning={it.text} active={it.active} />
              case 'text':
                return <Markdown key={it.key} text={it.text} className={it.streaming ? 'streaming' : ''} />
              case 'tool':
                return <ToolCard key={it.key} item={it} cwd={s.cwd} />
              case 'file':
                return <FileCard key={it.key} sessionId={id} file={it.file} />
              case 'decision':
                return (
                  <div key={it.key} className="text-center text-xs text-faint">
                    {it.answered ? '✓ Answered' : it.allowed ? '✓ Approved' : '✕ Denied'}
                  </div>
                )
            }
          })}
          {detail.open.map((req) => (
            <ApprovalCard key={req.request_id} req={req} busy={busy} cwd={s.cwd} onDecide={(allowed, answers) => void decide(req.request_id!, allowed, answers)} />
          ))}
          {error && <p className="text-center text-sm text-danger">{error}</p>}
        </div>
      </div>
      <Composer disabled={ended} onSend={send} />
    </div>
  )
}

// ----- Page -----

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
      <code className="min-w-0 flex-1 overflow-x-auto font-mono text-[13px] whitespace-nowrap text-fg">{text}</code>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }}
        className="shrink-0 rounded-md px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

function NewSessionPanel({ onBack, children }: { onBack?: () => void; children?: ReactNode }) {
  const steps: [string, ReactNode][] = [
    ['Install qt-code (once per computer)', <CopyLine key="i" text={`curl -fsSL ${window.location.origin}/install.sh | bash`} />],
    ['Open your project and start a session', <CopyLine key="q" text="cd your-project && qt" />],
    ['Turn on remote control inside the session', <CopyLine key="r" text="/remote-control" />],
  ]
  return (
    <div className="mx-auto w-full max-w-lg p-6">
      {onBack && (
        <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-fg md:hidden">
          <ChevronIcon className="size-4 rotate-180" /> Sessions
        </button>
      )}
      {children}
      <div className="mb-1 flex items-center gap-2">
        <CodeIcon width={20} height={20} className="text-accent" />
        <h2 className="text-lg font-semibold">Start a coding session</h2>
      </div>
      <p className="mb-5 text-sm text-muted">
        qt-code runs on your computer. Turn on remote control and the session appears here, so you can follow it, send messages and images, and
        approve changes from any device.
      </p>
      <ol className="space-y-4">
        {steps.map(([label, body], n) => (
          <li key={label} className="flex gap-3">
            <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-surface-2 text-xs font-semibold text-muted">{n + 1}</span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-sm text-fg">{label}</div>
              {body}
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-5 text-xs text-faint">Already signed in on this computer? Skip step 1. Sessions only you can see.</p>
    </div>
  )
}

export default function WorkPage({ user, initialId }: { user: CurrentUser; initialId: string | null }) {
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null)
  const [selected, setSelected] = useState<string | null>(initialId)
  const [showNew, setShowNew] = useState(false)

  const loadList = useCallback(async () => {
    try {
      setSessions(await api<SessionInfo[]>('/api/work/sessions'))
    } catch {
      // keep the last list
    }
  }, [])
  useEffect(() => {
    void loadList()
    const t = setInterval(() => void loadList(), 5000)
    return () => clearInterval(t)
  }, [loadList])

  useEffect(() => {
    const onPop = () => setSelected(/^\/work\/([^/]+)/.exec(window.location.pathname)?.[1] ?? null)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  const open = (id: string | null) => {
    setShowNew(false)
    setSelected(id)
    window.history.pushState(null, '', id ? `/work/${id}` : '/work')
  }

  useEffect(() => {
    const s = sessions?.find((x) => x.id === selected)
    document.title = s ? `${s.title || 'Session'} · qt-work` : 'qt-work'
  }, [sessions, selected])

  const live = sessions?.filter((s) => s.status !== 'ended') ?? []
  const ended = sessions?.filter((s) => s.status === 'ended') ?? []

  const row = (s: SessionInfo) => (
    <button
      key={s.id}
      type="button"
      onClick={() => open(s.id)}
      className={`flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left hover:bg-surface ${selected === s.id ? 'bg-surface' : ''}`}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">{s.title || 'New session'}</span>
        {s.status === 'waiting' && <span className="size-2 shrink-0 rounded-full bg-warning" title="Needs approval" />}
        {s.status === 'working' && s.connected && <span className="size-2 shrink-0 animate-pulse rounded-full bg-accent" title="Working" />}
      </div>
      <div className="truncate text-xs text-faint">
        {s.hostname} · {basename(s.cwd)} · {ago(s.lastSeenAt)}
      </div>
    </button>
  )

  return (
    <div className="flex h-full bg-bg text-fg">
      <aside className={`${selected || showNew ? 'hidden md:flex' : 'flex'} w-full shrink-0 flex-col border-r border-line bg-sidebar md:w-72`}>
        <SidebarHeader
          mode="code"
          newLabel="New session"
          onNew={() => {
            setSelected(null)
            setShowNew(true)
            window.history.pushState(null, '', '/work')
          }}
        />
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {sessions === null ? (
            <p className="p-3 text-sm text-faint">Loading…</p>
          ) : sessions.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-faint">No coding sessions yet. Tap New session to start one.</p>
          ) : (
            <>
              {live.length > 0 && <div className="px-2.5 pt-1 pb-1 text-xs font-medium tracking-wide text-faint uppercase">Running</div>}
              {live.map(row)}
              {ended.length > 0 && <div className="px-2.5 pt-3 pb-1 text-xs font-medium tracking-wide text-faint uppercase">Ended</div>}
              {ended.map(row)}
            </>
          )}
        </div>
        <div className="flex items-center gap-2.5 border-t border-line px-4 py-3 text-sm text-muted">
          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-3 text-[11px] font-semibold text-fg">
            {(user.name || user.email).slice(0, 1).toUpperCase()}
          </span>
          <span className="truncate">{user.name || user.email}</span>
        </div>
      </aside>
      <main className={`${selected || showNew ? 'flex' : 'hidden md:flex'} min-w-0 flex-1`}>
        {selected ? (
          <SessionView
            key={selected}
            id={selected}
            onBack={() => open(null)}
            onDeleted={() => {
              open(null)
              void loadList()
            }}
          />
        ) : (
          <div className="flex-1 overflow-y-auto">
            <NewSessionPanel onBack={() => setShowNew(false)}>
              {!showNew && sessions && sessions.length > 0 && <p className="mb-6 text-sm text-muted">Pick a session on the left, or start a new one:</p>}
            </NewSessionPanel>
          </div>
        )}
      </main>
    </div>
  )
}
