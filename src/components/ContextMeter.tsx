import { useEffect, useRef, useState } from 'react'
import type { ContextUsage } from '../lib/context'
import { formatInt } from '../lib/util'

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n))

export function contextLevel(usage: ContextUsage, maxTokens: number) {
  const budget = usage.limit - maxTokens
  const pct = budget > 0 ? usage.used / budget : 1
  return { pct, budget, tone: pct >= 1 ? 'danger' : pct >= 0.75 ? 'warning' : 'ok' } as const
}

interface Props {
  usage: ContextUsage
  maxTokens: number
  canSummarise: boolean
  summarising: boolean
  summarisedCount: number
  onSummarise: () => void
  onUndoSummary: () => void
}

export function ContextMeter({ usage, maxTokens, canSummarise, summarising, summarisedCount, onSummarise, onUndoSummary }: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const { pct, budget, tone } = contextLevel(usage, maxTokens)
  const color = tone === 'danger' ? 'var(--danger)' : tone === 'warning' ? 'var(--warning)' : 'var(--accent)'
  const r = 7
  const c = 2 * Math.PI * r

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
        title="Context used by this chat"
        aria-label={`Context ${Math.round(pct * 100)}% used`}
        className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs tabular-nums text-muted hover:bg-surface hover:text-fg"
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
          <circle cx="9" cy="9" r={r} fill="none" stroke="var(--surface-3)" strokeWidth="2.5" />
          <circle
            cx="9"
            cy="9"
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={`${Math.min(pct, 1) * c} ${c}`}
            transform="rotate(-90 9 9)"
          />
        </svg>
        <span className="hidden whitespace-nowrap md:inline">
          {usage.exact ? '' : '~'}
          {k(usage.used)} / {k(budget)}
        </span>
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-1 w-80 rounded-xl border border-line bg-surface p-4 text-sm shadow-xl">
          <div className="font-medium">Context window</div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full rounded-full" style={{ width: `${Math.min(pct, 1) * 100}%`, background: color }} />
          </div>
          <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-xs tabular-nums">
            <dt className="text-muted">This chat (sent with every message)</dt>
            <dd>
              {usage.exact ? '' : '~'}
              {formatInt(usage.used)}
            </dd>
            <dt className="text-muted">Reserved for the answer (max_tokens)</dt>
            <dd>{formatInt(maxTokens)}</dd>
            <dt className="text-muted">Model context</dt>
            <dd>{formatInt(usage.limit)}</dd>
          </dl>
          <p className="mt-3 text-xs text-faint">
            The whole chat is re-sent with every message, so long chats get slower and eventually stop fitting.
            {!usage.exact && ' ~ means estimated (includes images, or the server could not be reached).'}
          </p>
          {summarisedCount > 0 && (
            <p className="mt-2 text-xs text-muted">
              {summarisedCount} earlier message{summarisedCount === 1 ? ' is' : 's are'} replaced by a summary.{' '}
              <button type="button" onClick={onUndoSummary} className="text-accent hover:underline">
                Undo
              </button>
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              onSummarise()
              setOpen(false)
            }}
            disabled={!canSummarise || summarising}
            className="mt-3 w-full rounded-lg bg-surface-2 px-3 py-2 text-sm hover:bg-surface-3 disabled:opacity-50"
          >
            {summarising ? 'Summarising…' : 'Summarise older messages'}
          </button>
          <p className="mt-1.5 text-[11px] text-faint">Keeps the last 4 messages as they are. You can undo it.</p>
        </div>
      )}
    </div>
  )
}
