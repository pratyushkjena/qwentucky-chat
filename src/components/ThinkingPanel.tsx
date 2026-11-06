import { useEffect, useRef, useState } from 'react'
import { formatDuration } from '../lib/util'
import { BrainIcon, ChevronIcon } from './icons'

interface Props {
  reasoning: string
  /** Still receiving reasoning tokens (stream active and no answer yet). */
  active: boolean
  durationMs?: number
}

export function ThinkingPanel({ reasoning, active, durationMs }: Props) {
  const [open, setOpen] = useState(active)
  const bodyRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const wasActive = useRef(active)
  const [elapsed, setElapsed] = useState(0)

  // Open while thinking; collapse as soon as the answer starts.
  useEffect(() => {
    if (active && !wasActive.current) setOpen(true)
    if (!active && wasActive.current) setOpen(false)
    wasActive.current = active
  }, [active])

  // Live timer while thinking.
  useEffect(() => {
    if (!active) return
    const t0 = performance.now()
    const id = setInterval(() => setElapsed(performance.now() - t0), 100)
    return () => clearInterval(id)
  }, [active])

  // Follow the reasoning as it streams, unless the user scrolled up.
  useEffect(() => {
    const el = bodyRef.current
    if (el && open && active && stick.current) el.scrollTop = el.scrollHeight
  }, [reasoning, open, active])

  const label = active
    ? `Thinking… ${elapsed > 1000 ? formatDuration(elapsed) : ''}`
    : durationMs
      ? `Thought for ${formatDuration(durationMs)}`
      : 'Thoughts'

  return (
    <div className="mb-3 rounded-xl border border-line bg-surface/60">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-muted hover:text-fg"
      >
        <BrainIcon className={active ? 'animate-pulse text-accent' : ''} />
        <span className={active ? 'font-medium text-fg' : ''}>{label}</span>
        <ChevronIcon className={`ml-auto transition-transform ${open ? 'rotate-90' : ''}`} width={14} height={14} />
      </button>
      {open && (
        <div
          ref={bodyRef}
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
          }}
          className="max-h-80 overflow-y-auto border-t border-line px-4 py-3 text-[13px] leading-relaxed whitespace-pre-wrap text-muted"
        >
          {reasoning || <span className="italic text-faint">Waiting for the first token…</span>}
        </div>
      )}
    </div>
  )
}
