import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Attachment, Conversation } from '../types'
import { exportConversation } from '../lib/export'
import type { ContextUsage } from '../lib/context'
import { ContextMeter, contextLevel } from './ContextMeter'
import { Markdown } from './Markdown'
import { sentImageIds } from '../lib/attachments'
import { Composer, type ComposerHandle } from './Composer'
import { Message } from './Message'
import type { ConnectionState } from './Sidebar'
import { ArrowDownIcon, DownloadIcon, SidebarIcon, TerminalIcon, UploadIcon } from './icons'

interface Props {
  conversation: Conversation | null
  /** System prompt for a chat that hasn't been created yet. */
  draftSystemPrompt: string
  onSystemPromptChange: (text: string) => void
  streamingMsgId: string | null
  thinking: boolean
  onToggleThinking: () => void
  webSearch: boolean
  onToggleWebSearch: () => void
  searchAvailable: boolean
  python: boolean
  onTogglePython: () => void
  usage: ContextUsage | null
  summarising: boolean
  summaryError: string | null
  canSummarise: boolean
  summarisedCount: number
  onSummarise: () => void
  onUndoSummary: () => void
  onSend: (text: string, attachments: Attachment[]) => void
  onStop: () => void
  onEdit: (msgId: string, text: string) => void
  onRegenerate: () => void
  onOpenSettings: () => void
  onToggleSidebar: () => void
  model: string
  maxTokens: number
  connection: ConnectionState
  composerRef: RefObject<ComposerHandle | null>
}

function ExportMenu({ conversation, model }: { conversation: Conversation; model: string }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Export chat"
        className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm text-muted hover:bg-surface hover:text-fg"
      >
        <DownloadIcon /> <span className="hidden md:inline">Export</span>
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-1 w-40 overflow-hidden rounded-lg border border-line bg-surface py-1 text-sm shadow-xl">
          {(
            [
              ['md', 'Markdown (.md)'],
              ['json', 'JSON (.json)'],
            ] as const
          ).map(([fmt, label]) => (
            <button
              key={fmt}
              type="button"
              onClick={() => {
                exportConversation(conversation, fmt, model)
                setOpen(false)
              }}
              className="block w-full px-3 py-1.5 text-left hover:bg-surface-2"
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function ChatView(props: Props) {
  const { conversation: conv, streamingMsgId, connection } = props
  const [showSystem, setShowSystem] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const systemPrompt = conv ? conv.systemPrompt : props.draftSystemPrompt
  const busy = streamingMsgId !== null

  // Reset scroll + panels when switching chats.
  useLayoutEffect(() => {
    stick.current = true
    setShowSystem(false)
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [conv?.id])

  // Keep pinned to the bottom while streaming, unless the user scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [conv?.messages])

  const scrollToBottom = () => {
    stick.current = true
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })
  }

  const messages = conv?.messages ?? []
  const sentImages = useMemo(() => sentImageIds(messages.slice(props.summarisedCount)), [messages, props.summarisedCount])
  const [showSummary, setShowSummary] = useState(false)
  const level = props.usage ? contextLevel(props.usage, props.maxTokens) : null
  const contextFull = level?.tone === 'danger'

  // Drag & drop files anywhere on the chat. Counter handles dragenter/leave firing on child elements.
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files')

  return (
    <main
      className="relative flex h-full min-w-0 flex-1 flex-col"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        dragDepth.current++
        setDragging(true)
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault()
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragging(false)
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        props.composerRef.current?.addFiles([...e.dataTransfer.files])
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-3 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-accent bg-bg/85 backdrop-blur-sm">
          <div className="text-center">
            <UploadIcon width={32} height={32} className="mx-auto text-accent" />
            <div className="mt-2 font-medium">Drop to attach</div>
            <div className="mt-1 text-sm text-muted">Images (up to 4), PDF, Word (.docx), text and code files</div>
          </div>
        </div>
      )}
      <header className="flex h-13 shrink-0 items-center gap-2 border-b border-line px-3">
        <button
          type="button"
          onClick={props.onToggleSidebar}
          title="Toggle sidebar"
          aria-label="Toggle sidebar"
          className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-fg"
        >
          <SidebarIcon />
        </button>
        <h1 className="min-w-0 truncate text-sm font-medium">{conv?.title ?? 'New chat'}</h1>
        <div className="ml-auto flex items-center gap-1">
          {conv && props.usage && (
            <ContextMeter
              usage={props.usage}
              maxTokens={props.maxTokens}
              canSummarise={props.canSummarise}
              summarising={props.summarising}
              summarisedCount={props.summarisedCount}
              onSummarise={props.onSummarise}
              onUndoSummary={props.onUndoSummary}
            />
          )}
          <button
            type="button"
            onClick={() => setShowSystem((s) => !s)}
            aria-expanded={showSystem}
            title="System prompt for this chat"
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm hover:bg-surface hover:text-fg ${
              showSystem ? 'bg-surface text-fg' : 'text-muted'
            }`}
          >
            <TerminalIcon />
            <span className="hidden md:inline">System prompt</span>
            {systemPrompt.trim() && <span className="size-1.5 rounded-full bg-accent" />}
          </button>
          {conv && conv.messages.length > 0 && <ExportMenu conversation={conv} model={props.model} />}
        </div>
      </header>

      {showSystem && (
        <div className="shrink-0 border-b border-line bg-sidebar px-4 py-3">
          <div className="mx-auto max-w-3xl">
            <textarea
              autoFocus
              value={systemPrompt}
              onChange={(e) => props.onSystemPromptChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setShowSystem(false)
                }
              }}
              rows={4}
              placeholder="System prompt for this chat (optional). Applies to the next message."
              className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none placeholder:text-faint focus:border-accent/70"
            />
          </div>
        </div>
      )}

      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          stick.current = near
          if (near !== atBottom) setAtBottom(near)
        }}
        className="flex-1 overflow-y-auto"
      >
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <div className="mb-4 grid size-12 place-items-center rounded-2xl bg-accent-strong text-xl font-bold text-accent-fg">Q</div>
            <h2 className="text-2xl font-semibold">How can I help?</h2>
            <p className="mt-2 font-mono text-xs text-faint">{props.model}</p>
            {connection.status === 'error' && (
              <button
                type="button"
                onClick={props.onOpenSettings}
                className="mt-5 rounded-lg border border-danger/40 bg-danger/10 px-4 py-2 text-sm text-danger hover:bg-danger/15"
              >
                Server unreachable: {connection.message}. Open Settings
              </button>
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-6 px-4 pt-6 pb-10">
            {messages.map((m, i) => (
              <Fragment key={m.id}>
              <div className={i < props.summarisedCount ? 'opacity-45' : undefined}>
              <Message
                key={m.id}
                message={m}
                isLast={i === messages.length - 1}
                streaming={m.id === streamingMsgId}
                busy={busy}
                sentImageIds={sentImages}
                maxTokens={props.maxTokens}
                onEdit={props.onEdit}
                onRegenerate={props.onRegenerate}
                onOpenSettings={props.onOpenSettings}
              />
              </div>
              {i === props.summarisedCount - 1 && conv?.summary && (
                <div className="rounded-xl border border-dashed border-line px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-muted">
                      ↑ {props.summarisedCount} earlier messages summarised. The model sees the summary instead.
                    </span>
                    <button type="button" onClick={() => setShowSummary((s) => !s)} className="text-accent hover:underline">
                      {showSummary ? 'Hide summary' : 'Show summary'}
                    </button>
                    <button type="button" onClick={props.onUndoSummary} className="text-muted hover:text-fg hover:underline">
                      Undo
                    </button>
                  </div>
                  {showSummary && <Markdown text={conv.summary.text} className="mt-3 text-[13px] text-muted" />}
                </div>
              )}
              </Fragment>
            ))}
          </div>
        )}
      </div>

      {!atBottom && messages.length > 0 && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label="Scroll to bottom"
          className="absolute bottom-36 left-1/2 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-line bg-surface text-muted shadow-lg hover:text-fg"
        >
          <ArrowDownIcon />
        </button>
      )}

      <div className="shrink-0 px-4 pb-4">
        <div className="mx-auto max-w-3xl">
          {(props.summaryError || props.summarising || (level && level.tone !== 'ok')) && (
            <div
              className={`mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-2 text-xs ${
                props.summaryError || contextFull ? 'border-danger/40 bg-danger/10 text-danger' : 'border-warning/30 bg-warning/10 text-warning'
              }`}
            >
              <span className="flex-1">
                {props.summarising
                  ? 'Summarising older messages…'
                  : props.summaryError
                    ? props.summaryError
                    : contextFull
                      ? 'This chat no longer fits in the model\'s context. Summarise older messages (or start a new chat) to continue.'
                      : `This chat uses ${Math.round((level?.pct ?? 0) * 100)}% of the model's context. Replies get slower as it grows.`}
              </span>
              {!props.summarising && props.canSummarise && (
                <button type="button" onClick={props.onSummarise} className="rounded-lg bg-surface-2 px-3 py-1 font-medium text-fg hover:bg-surface-3">
                  Summarise older messages
                </button>
              )}
            </div>
          )}
          <Composer
            ref={props.composerRef}
            streaming={busy}
            thinking={props.thinking}
            webSearch={props.webSearch}
            onToggleWebSearch={props.onToggleWebSearch}
            searchAvailable={props.searchAvailable}
            python={props.python}
            onTogglePython={props.onTogglePython}
            blocked={contextFull ? 'This chat no longer fits in the context. Summarise it or start a new chat.' : undefined}
            maxTokens={props.maxTokens}
            onToggleThinking={props.onToggleThinking}
            onSend={(t, atts) => {
              stick.current = true
              props.onSend(t, atts)
            }}
            onStop={props.onStop}
          />
        </div>
      </div>
    </main>
  )
}
