import { useState, type ReactNode } from 'react'
import type { ToolStep } from '../types'
import { hostOf } from '../lib/tools'
import { formatDuration } from '../lib/util'
import { CodeBlock } from './Markdown'
import { ChevronIcon, CodeIcon, FileIcon, SearchIcon } from './icons'

function WebStep({ step }: { step: ToolStep }) {
  const [open, setOpen] = useState(false)
  const isSearch = step.name === 'web_search'
  const query = String(step.args.query ?? step.data?.query ?? '')
  const url = String(step.args.url ?? step.data?.url ?? '')
  const results = step.data?.results ?? []
  const running = step.status === 'running'

  const label = isSearch
    ? running
      ? `Searching “${query}”…`
      : `Searched “${query}”`
    : running
      ? `Reading ${hostOf(url)}…`
      : `Read ${step.data?.title || hostOf(url)}`
  const meta = step.status === 'error' ? null : isSearch && !running ? `${results.length} result${results.length === 1 ? '' : 's'}` : null

  return (
    <li>
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        {running ? (
          <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-faint border-t-accent" />
        ) : isSearch ? (
          <SearchIcon width={14} height={14} className="shrink-0 text-faint" />
        ) : (
          <FileIcon width={14} height={14} className="shrink-0 text-faint" />
        )}
        {isSearch && results.length > 0 ? (
          <button type="button" onClick={() => setOpen((o) => !o)} className="flex min-w-0 items-center gap-1.5 text-muted hover:text-fg">
            <span className="truncate">{label}</span>
            <span className="shrink-0 text-faint">· {meta}</span>
            <ChevronIcon width={12} height={12} className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
          </button>
        ) : !isSearch && step.status === 'done' ? (
          <a href={url} target="_blank" rel="noreferrer noopener" className="truncate text-muted hover:text-fg hover:underline" title={url}>
            {label}
          </a>
        ) : (
          <span className={`truncate ${running ? 'text-fg' : 'text-muted'}`}>{label}</span>
        )}
      </div>
      {step.status === 'error' && step.error && (
        <div className="mt-0.5 ml-5.5 text-xs text-danger/90">{step.error.replace(/^Error:\s*/, '')}</div>
      )}
      {open && (
        <ol className="mt-1.5 mb-1 ml-5.5 space-y-2 border-l border-line pl-3">
          {results.map((r) => (
            <li key={r.url} className="min-w-0">
              <a href={r.url} target="_blank" rel="noreferrer noopener" className="block truncate text-[13px] text-fg hover:underline">
                {r.title}
              </a>
              <div className="truncate text-[11px] text-faint">{hostOf(r.url)}</div>
              {r.snippet && <div className="line-clamp-2 text-xs text-muted">{r.snippet}</div>}
            </li>
          ))}
        </ol>
      )}
    </li>
  )
}

function PythonStep({ step }: { step: ToolStep }) {
  const [open, setOpen] = useState(false)
  const d = step.data ?? {}
  const running = step.status === 'running'
  const code = d.code ?? String(step.args.code ?? '')
  const lastErrorLine = (d.pyError ?? step.error ?? '').trim().split('\n').pop()?.replace(/^Error:\s*/, '')
  const output = [d.stdout?.trimEnd(), d.result !== undefined && d.result !== null ? `→ ${d.result}` : '', d.pyError?.trimEnd()]
    .filter(Boolean)
    .join('\n')

  return (
    <div className="mb-3 overflow-hidden rounded-xl border border-line bg-surface/60">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-muted hover:text-fg"
      >
        {running ? (
          <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-faint border-t-accent" />
        ) : (
          <CodeIcon width={14} height={14} className={step.status === 'error' ? 'text-danger' : 'text-faint'} />
        )}
        <span className={`shrink-0 whitespace-nowrap ${running ? 'text-fg' : ''}`}>
          {running ? 'Running Python…' : step.status === 'error' ? 'Python error' : 'Ran Python'}
        </span>
        {d.durationMs != null && !running && <span className="shrink-0 whitespace-nowrap text-faint">· {formatDuration(d.durationMs)}</span>}
        {step.status === 'error' && lastErrorLine && <span className="min-w-0 truncate text-xs text-danger/90">{lastErrorLine}</span>}
        <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-faint">{open ? 'Hide code' : 'Show code'}</span>
        <ChevronIcon width={12} height={12} className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="space-y-2 border-t border-line p-3">
          <CodeBlock lang="python" code={code} />
          {output && (
            <pre className="max-h-72 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted">
              {output}
            </pre>
          )}
        </div>
      )}
      {d.figures?.length ? (
        <div className="space-y-2 border-t border-line bg-white p-2">
          {d.figures.map((src, i) => (
            <a key={i} href={src} target="_blank" rel="noreferrer" title="Open full size">
              <img src={src} alt={`Figure ${i + 1}`} className="mx-auto max-h-[480px] max-w-full" />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** Web steps are grouped into one compact list; each Python run gets its own card (figures stay visible). */
export function ToolSteps({ steps }: { steps: ToolStep[] }) {
  if (!steps.length) return null
  const blocks: ReactNode[] = []
  let web: ToolStep[] = []
  const flush = () => {
    if (!web.length) return
    blocks.push(
      <ul key={`web-${web[0].id}`} className="mb-3 space-y-1.5 rounded-xl border border-line bg-surface/60 px-3 py-2.5" aria-label="Web activity">
        {web.map((s) => (
          <WebStep key={s.id} step={s} />
        ))}
      </ul>,
    )
    web = []
  }
  for (const s of steps) {
    if (s.name === 'run_python') {
      flush()
      blocks.push(<PythonStep key={s.id} step={s} />)
    } else web.push(s)
  }
  flush()
  return <>{blocks}</>
}
