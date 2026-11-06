import { useEffect, useState } from 'react'
import type { Attachment, DocumentAttachment } from '../types'
import { estimateTokens, formatBytes } from '../lib/attachments'
import { formatInt } from '../lib/util'
import { FileIcon, XIcon } from './icons'

function docLabel(d: DocumentAttachment): string {
  const ext = d.name.split('.').pop()?.toUpperCase() ?? 'TXT'
  const tokens = estimateTokens(d.text)
  const t = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : formatInt(tokens)
  return [ext, d.pages ? `${d.pages} page${d.pages === 1 ? '' : 's'}` : formatBytes(d.size), `~${t} tokens`, d.truncated && 'truncated']
    .filter(Boolean)
    .join(' · ')
}

export function PreviewModal({ attachment, onClose }: { attachment: Attachment; onClose: () => void }) {
  useEffect(() => {
    // Capture phase so Esc closes the preview without also stopping a running generation.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close preview"
        className="absolute top-4 right-4 rounded-full bg-black/40 p-2 text-white/80 hover:text-white"
      >
        <XIcon width={20} height={20} />
      </button>
      {attachment.kind === 'image' ? (
        <figure className="flex max-h-full max-w-full flex-col items-center gap-2">
          <img src={attachment.dataUrl} alt={attachment.name} className="max-h-[85vh] max-w-full rounded-lg object-contain shadow-2xl" />
          <figcaption className="text-xs text-white/70">
            {attachment.name} · {attachment.width}×{attachment.height} · {formatBytes(attachment.size)}
          </figcaption>
        </figure>
      ) : (
        <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line bg-bg shadow-2xl">
          <div className="border-b border-line px-4 py-3">
            <div className="truncate font-medium">{attachment.name}</div>
            <div className="text-xs text-faint">
              {docLabel(attachment)}. This is the text the model receives.
            </div>
          </div>
          <pre className="overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted">{attachment.text}</pre>
        </div>
      )}
    </div>
  )
}

/** Thumbnail / chip for one attachment. `onRemove` makes it removable (composer); `dimmed` marks images no longer sent. */
export function AttachmentItem({
  attachment: a,
  onOpen,
  onRemove,
  dimmed,
  size = 'md',
}: {
  attachment: Attachment
  onOpen: () => void
  onRemove?: () => void
  dimmed?: boolean
  size?: 'sm' | 'md'
}) {
  const remove = onRemove && (
    <button
      type="button"
      onClick={onRemove}
      aria-label={`Remove ${a.name}`}
      className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border border-line bg-surface-3 text-fg opacity-0 shadow transition-opacity group-hover/att:opacity-100 focus:opacity-100"
    >
      <XIcon width={11} height={11} />
    </button>
  )
  if (a.kind === 'image') {
    const dim = size === 'sm' ? 'size-14' : 'h-32 max-w-56 min-w-20'
    return (
      <div className="group/att relative shrink-0">
        <button
          type="button"
          onClick={onOpen}
          title={dimmed ? `${a.name}: no longer sent (the server allows 4 images per request)` : a.name}
          className={`block overflow-hidden rounded-xl border border-line bg-surface ${dim} ${dimmed ? 'opacity-40' : ''}`}
        >
          <img src={a.dataUrl} alt={a.name} className="size-full object-cover" />
        </button>
        {remove}
      </div>
    )
  }
  return (
    <div className="group/att relative shrink-0">
      <button
        type="button"
        onClick={onOpen}
        title={`${a.name}. Click to see the extracted text`}
        className={`flex max-w-64 items-center gap-2.5 rounded-xl border border-line bg-surface px-3 text-left hover:bg-surface-2 ${
          size === 'sm' ? 'h-14' : 'py-2.5'
        }`}
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent">
          <FileIcon />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm">{a.name}</span>
          <span className="block truncate text-[11px] text-faint">{docLabel(a)}</span>
        </span>
      </button>
      {remove}
    </div>
  )
}

/** Read-only attachment row shown on a sent user message. */
export function AttachmentGallery({ attachments, sentImageIds }: { attachments: Attachment[]; sentImageIds?: Set<string> }) {
  const [open, setOpen] = useState<Attachment | null>(null)
  return (
    <>
      <div className="flex flex-wrap justify-end gap-2">
        {[...attachments.filter((a) => a.kind === 'image'), ...attachments.filter((a) => a.kind === 'document')].map((a) => (
          <AttachmentItem
            key={a.id}
            attachment={a}
            onOpen={() => setOpen(a)}
            dimmed={a.kind === 'image' && sentImageIds ? !sentImageIds.has(a.id) : false}
          />
        ))}
      </div>
      {open && <PreviewModal attachment={open} onClose={() => setOpen(null)} />}
    </>
  )
}
