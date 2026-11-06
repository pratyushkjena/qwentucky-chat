import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { Attachment } from '../types'
import { ACCEPT, CONTEXT_TOKENS, MAX_IMAGES_PER_REQUEST, estimateTokens, fileKind, fileToAttachment } from '../lib/attachments'
import { formatInt, uid } from '../lib/util'
import { AttachmentItem, PreviewModal } from './Attachments'
import { BrainIcon, CodeIcon, GlobeIcon, PaperclipIcon, SendIcon, StopIcon, XIcon } from './icons'

export interface ComposerHandle {
  focus: () => void
  addFiles: (files: File[]) => void
}

interface Props {
  streaming: boolean
  thinking: boolean
  webSearch: boolean
  searchAvailable: boolean
  python: boolean
  onTogglePython: () => void
  /** Reason sending is disabled (e.g. the chat no longer fits in the context). */
  blocked?: string
  maxTokens: number
  onToggleThinking: () => void
  onToggleWebSearch: () => void
  onSend: (text: string, attachments: Attachment[]) => void
  onStop: () => void
}

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  { streaming, thinking, webSearch, searchAvailable, python, onTogglePython, blocked, maxTokens, onToggleThinking, onToggleWebSearch, onSend, onStop },
  ref,
) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [pending, setPending] = useState<{ id: string; name: string }[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [preview, setPreview] = useState<Attachment | null>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const imageCount = useRef(0)
  imageCount.current = attachments.filter((a) => a.kind === 'image').length
  const pendingImages = useRef(0)

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 7000)
    return () => clearTimeout(t)
  }, [notice])

  const addFiles = (files: File[]) => {
    const problems: string[] = []
    for (const file of files) {
      const isImage = fileKind(file) === 'image'
      if (isImage) {
        if (imageCount.current + pendingImages.current >= MAX_IMAGES_PER_REQUEST) {
          problems.push(`Skipped "${file.name}": at most ${MAX_IMAGES_PER_REQUEST} images per message.`)
          continue
        }
        pendingImages.current++
      }
      const id = uid()
      setPending((p) => [...p, { id, name: file.name }])
      fileToAttachment(file)
        .then((a) => {
          if (a.kind === 'image') imageCount.current++
          setAttachments((prev) => [...prev, a])
        })
        .catch((e: Error) => setNotice(e.message))
        .finally(() => {
          if (isImage) pendingImages.current--
          setPending((p) => p.filter((x) => x.id !== id))
        })
    }
    if (problems.length) setNotice(problems.join(' '))
    ta.current?.focus()
  }

  useImperativeHandle(ref, () => ({ focus: () => ta.current?.focus(), addFiles }))

  useEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 280)}px`
  }, [text])

  const docTokens = attachments.reduce((n, a) => n + (a.kind === 'document' ? estimateTokens(a.text) : 0), 0) + estimateTokens(text)
  const overBudget = docTokens > CONTEXT_TOKENS - maxTokens - 1024
  const canSend = !streaming && !blocked && !pending.length && !overBudget && (text.trim().length > 0 || attachments.length > 0)

  const send = () => {
    if (!canSend) return
    onSend(text, attachments)
    setText('')
    setAttachments([])
    setNotice(null)
  }

  const hasTray = attachments.length > 0 || pending.length > 0

  return (
    <div className="rounded-2xl border border-line bg-surface shadow-lg shadow-black/10 focus-within:border-accent/60">
      {notice && (
        <div className="flex items-start gap-2 border-b border-line px-4 py-2 text-xs text-warning">
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="text-faint hover:text-fg">
            <XIcon width={12} height={12} />
          </button>
        </div>
      )}
      {hasTray && (
        <div className="flex gap-2.5 overflow-x-auto px-3 pt-3 pb-1">
          {attachments.map((a) => (
            <AttachmentItem
              key={a.id}
              attachment={a}
              size="sm"
              onOpen={() => setPreview(a)}
              onRemove={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}
            />
          ))}
          {pending.map((p) => (
            <div key={p.id} className="flex h-14 max-w-56 shrink-0 items-center gap-2 rounded-xl border border-dashed border-line px-3 text-xs text-muted">
              <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-faint border-t-accent" />
              <span className="truncate">Reading {p.name}…</span>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={ta}
        value={text}
        autoFocus
        rows={1}
        placeholder="Message qt-chat…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
        }}
        onPaste={(e) => {
          // Copying from Word/Excel puts both text and an image of it on the clipboard: prefer the text.
          const files = [...e.clipboardData.files]
          if (files.length && !e.clipboardData.getData('text/plain')) {
            e.preventDefault()
            addFiles(files)
          }
        }}
        className="block max-h-[280px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed outline-none placeholder:text-faint"
      />
      {overBudget && (
        <div className="px-4 pb-1 text-xs text-danger">
          Attachments are ~{formatInt(docTokens)} tokens, which won't fit in the {formatInt(CONTEXT_TOKENS)}-token context with max_tokens{' '}
          {formatInt(maxTokens)}. Remove a file or lower max_tokens in Settings.
        </div>
      )}
      <div className="flex items-center gap-2 px-2.5 pb-2.5">
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            addFiles([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          title="Attach images or documents (or paste / drop them)"
          aria-label="Attach files"
          className="grid size-8 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"
        >
          <PaperclipIcon />
        </button>
        <button
          type="button"
          onClick={onToggleThinking}
          aria-pressed={thinking}
          title="Toggle thinking for the next message"
          className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
            thinking ? 'border-accent/50 bg-accent/15 text-accent' : 'border-line text-faint hover:text-muted'
          }`}
        >
          <BrainIcon width={14} height={14} />
          Thinking {thinking ? 'on' : 'off'}
        </button>
        <button
          type="button"
          onClick={onToggleWebSearch}
          aria-pressed={webSearch}
          title={
            searchAvailable
              ? 'Let the model search the web and read pages'
              : 'Web search engine (SearXNG) is not running. Run `npm run search:setup`, then restart `npm run dev`.'
          }
          className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
            webSearch ? 'border-accent/50 bg-accent/15 text-accent' : 'border-line text-faint hover:text-muted'
          }`}
        >
          <GlobeIcon width={14} height={14} />
          Search
          {webSearch && !searchAvailable && <span className="size-1.5 rounded-full bg-warning" aria-label="search engine not running" />}
        </button>
        <button
          type="button"
          onClick={onTogglePython}
          aria-pressed={python}
          title="Let the model run Python code (calculations, data analysis, charts) in your browser"
          className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
            python ? 'border-accent/50 bg-accent/15 text-accent' : 'border-line text-faint hover:text-muted'
          }`}
        >
          <CodeIcon width={14} height={14} />
          Python
        </button>
        <span className="ml-auto hidden text-[11px] text-faint sm:block">
          <kbd className="font-sans">Enter</kbd> send · <kbd className="font-sans">Shift+Enter</kbd> newline
        </span>
        {streaming ? (
          <button
            type="button"
            onClick={onStop}
            title="Stop (Esc)"
            aria-label="Stop generating"
            className="grid size-8 place-items-center rounded-full bg-fg text-bg hover:opacity-85"
          >
            <StopIcon width={14} height={14} />
          </button>
        ) : (
          <button
            type="button"
            onClick={send}
            disabled={!canSend}
            title={blocked}
            aria-label="Send"
            className="grid size-8 place-items-center rounded-full bg-accent-strong text-accent-fg hover:bg-accent disabled:bg-surface-3 disabled:text-faint"
          >
            <SendIcon />
          </button>
        )}
      </div>
      {preview && <PreviewModal attachment={preview} onClose={() => setPreview(null)} />}
    </div>
  )
})
