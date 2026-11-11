import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ChatMessage } from '../types'
import { describeError } from '../lib/api'
import { copyText, formatDuration, formatInt } from '../lib/util'
import { Markdown } from './Markdown'
import { AttachmentGallery } from './Attachments'
import { ThinkingPanel } from './ThinkingPanel'
import { ToolSteps } from './ToolSteps'
import { AlertIcon, CheckIcon, CopyIcon, OrbitIcon, PencilIcon, RefreshIcon } from './icons'

interface Props {
  message: ChatMessage
  isLast: boolean
  streaming: boolean
  /** Conversation has an active stream (disables edit/regenerate). */
  busy: boolean
  /** Images that still fit in the request (newest 4); older ones are shown dimmed. */
  sentImageIds: Set<string>
  maxTokens: number
  onEdit: (id: string, text: string) => void
  onRegenerate: () => void
  onOpenSettings: () => void
}

function ActionButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="rounded-md p-1.5 text-faint hover:bg-surface-2 hover:text-fg"
    >
      {children}
    </button>
  )
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** "YOU · 14:02" / "QWENTUCKY · 14:02" above each message. */
function Byline({ who, at }: { who: 'you' | 'qwentucky'; at: number }) {
  return (
    <div className={`label-mono flex items-center gap-2 text-muted ${who === 'you' ? 'justify-end' : ''}`} title={new Date(at).toLocaleString()}>
      {who === 'qwentucky' && <OrbitIcon width={16} height={16} className="text-earth" />}
      {who === 'you' ? 'You' : 'Qwentucky'} · {clock(at)}
      {who === 'you' && <span aria-hidden className="size-1.5 bg-mars" />}
    </div>
  )
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <ActionButton
      label={copied ? 'Copied' : 'Copy'}
      onClick={async () => {
        if (await copyText(text)) {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        }
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </ActionButton>
  )
}

function UserMessage({ message, busy, onEdit, sentImageIds }: Pick<Props, 'message' | 'busy' | 'onEdit' | 'sentImageIds'>) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!editing || !ref.current) return
    const el = ref.current
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editing])

  useEffect(() => {
    const el = ref.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, 400)}px`
    }
  }, [draft, editing])

  const atts = message.attachments ?? []
  const submit = () => {
    if (!draft.trim() && !atts.length) return
    setEditing(false)
    onEdit(message.id, draft)
  }

  if (editing) {
    return (
      <div className="ml-auto w-full max-w-[85%] border border-mars/50 bg-surface p-3">
        {atts.length > 0 && (
          <div className="mb-2">
            <AttachmentGallery attachments={atts} />
          </div>
        )}
        <textarea
          ref={ref}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            } else if (e.key === 'Escape') {
              e.stopPropagation()
              setEditing(false)
              setDraft(message.content)
            }
          }}
          rows={1}
          className="w-full resize-none bg-transparent text-[15px] leading-relaxed outline-none"
        />
        <div className="mt-2 flex items-center justify-end gap-2 text-sm">
          <span className="mr-auto text-xs text-faint">Later messages will be replaced.</span>
          <button
            type="button"
            onClick={() => {
              setEditing(false)
              setDraft(message.content)
            }}
            className="rounded-lg px-3 py-1.5 text-muted hover:bg-surface-2 hover:text-fg"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={busy || (!draft.trim() && !atts.length)}
            className="rounded-lg bg-accent-strong px-3 py-1.5 font-medium text-accent-fg hover:bg-accent disabled:opacity-40"
          >
            Send
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="group flex flex-col items-end gap-2">
      <Byline who="you" at={message.createdAt} />
      {atts.length > 0 && (
        <div className="max-w-[85%]">
          <AttachmentGallery attachments={atts} sentImageIds={sentImageIds} />
        </div>
      )}
      {message.content && (
        <div className="max-w-[85%] border border-mars/30 bg-mars/[0.07] px-4 py-3 text-[16px] leading-relaxed whitespace-pre-wrap">
          {message.content}
        </div>
      )}
      <div className="-mt-1 flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        {message.content && <CopyButton text={message.content} />}
        {!busy && (
          <ActionButton
            label="Edit and resend"
            onClick={() => {
              setDraft(message.content)
              setEditing(true)
            }}
          >
            <PencilIcon />
          </ActionButton>
        )}
      </div>
    </div>
  )
}

function Stats({ m }: { m: ChatMessage }) {
  const s = m.stats
  if (!s) return null
  const parts: string[] = []
  if (s.tokensPerSec) parts.push(`${s.tokensPerSec.toFixed(1)} tok/s`)
  if (s.completionTokens != null) parts.push(`${s.estimated ? '~' : ''}${formatInt(s.completionTokens)} tokens`)
  if (s.durationMs) parts.push(formatDuration(s.durationMs))
  const detail = [
    s.promptTokens != null && `Prompt: ${formatInt(s.promptTokens)} tokens`,
    s.completionTokens != null && `Completion: ${s.estimated ? '~' : ''}${formatInt(s.completionTokens)} tokens`,
    s.totalTokens != null && `Total: ${formatInt(s.totalTokens)} tokens`,
    s.ttftMs != null && `Time to first token: ${formatDuration(s.ttftMs)}`,
    s.reasoningMs != null && `Thinking: ${formatDuration(s.reasoningMs)}`,
    s.durationMs != null && `Total time: ${formatDuration(s.durationMs)}`,
    s.estimated && 'Token count estimated (stopped before usage was reported)',
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <span className="cursor-default text-xs tabular-nums text-faint" title={detail}>
      {parts.join(' · ')}
      {s.promptTokens != null && <span className="hidden sm:inline"> · prompt {formatInt(s.promptTokens)}</span>}
    </span>
  )
}

function AssistantMessage({ message: m, isLast, streaming, busy, maxTokens, onRegenerate, onOpenSettings }: Props) {
  const thinkingActive = streaming && !m.content && m.thinking !== false
  const showThinking = Boolean(m.reasoning) || thinkingActive
  const steps = m.toolSteps ?? []
  const waiting = streaming && !m.content && !m.reasoning && !m.thinking && !steps.some((s) => s.status === 'running')
  const err = m.error ? describeError(m.error) : null

  return (
    <div className="group">
      <div className="mb-3">
        <Byline who="qwentucky" at={m.createdAt} />
      </div>
      {showThinking && <ThinkingPanel reasoning={m.reasoning ?? ''} active={thinkingActive} durationMs={m.stats?.reasoningMs} />}

      {steps.length > 0 && <ToolSteps steps={steps} />}

      {waiting && (
        <div role="status" className="label-mono flex items-center gap-2.5 py-2">
          <span aria-hidden className="signal-pulse size-[7px] rounded-full bg-earth shadow-[0_0_10px_var(--earth)]" />
          <span className="shimmer-text">Waiting for the model</span>
        </div>
      )}

      {m.content && <Markdown text={m.content} className={`text-[16px] ${streaming ? 'streaming-caret' : ''}`} />}

      {m.error && err && (
        <div className="mt-2 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm">
          <div className="flex items-center gap-2 font-medium text-danger">
            <AlertIcon /> {err.title}
          </div>
          <div className="mt-1 text-fg/90">{m.error.message}</div>
          {m.error.detail && <div className="mt-1 font-mono text-xs break-all text-muted">{m.error.detail}</div>}
          {err.hint && <div className="mt-2 text-muted">{err.hint}</div>}
          <div className="mt-3 flex gap-2">
            {isLast && !busy && (
              <button type="button" onClick={onRegenerate} className="rounded-lg bg-surface-2 px-3 py-1.5 hover:bg-surface-3">
                Retry
              </button>
            )}
            {['down', 'auth', 'config'].includes(m.error.kind) && (
              <button type="button" onClick={onOpenSettings} className="rounded-lg bg-surface-2 px-3 py-1.5 hover:bg-surface-3">
                Open Settings
              </button>
            )}
          </div>
        </div>
      )}

      {!streaming && m.finishReason === 'length' && (
        <div className="mt-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          {m.content
            ? `Cut off at the max_tokens limit (${formatInt(maxTokens)}).`
            : `Ran out of tokens while thinking (max_tokens ${formatInt(maxTokens)}).`}{' '}
          Raise max_tokens in Settings, or turn thinking off.
        </div>
      )}

      {!streaming && (
        <div className={`mt-1.5 flex items-center gap-0.5 ${isLast ? '' : 'opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100'}`}>
          {m.content && <CopyButton text={m.content} />}
          {isLast && !busy && (
            <ActionButton label="Regenerate" onClick={onRegenerate}>
              <RefreshIcon />
            </ActionButton>
          )}
          {m.stopped && <span className="mx-1.5 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">Stopped</span>}
          {m.thinking === false && <span className="mx-1.5 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">No thinking</span>}
          {m.webSearch && <span className="mx-1.5 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">Web</span>}
          {m.python && <span className="mx-1.5 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">Python</span>}
          <span className="ml-1.5">
            <Stats m={m} />
          </span>
        </div>
      )}
    </div>
  )
}

export const Message = memo(function Message(props: Props) {
  return props.message.role === 'user' ? <UserMessage {...props} /> : <AssistantMessage {...props} />
})
