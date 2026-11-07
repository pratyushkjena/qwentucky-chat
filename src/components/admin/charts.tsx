// Small, dependency-free SVG charts for the admin dashboard: bar / stacked bar over days, a weekday×hour heatmap,
// and horizontal share bars. Thin marks, recessive grid, hover tooltip on every mark, legend for 2+ series.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export interface Series {
  key: string
  label: string
  /** CSS color, e.g. 'var(--series-1)' */
  color: string
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)))
    ro.observe(el)
    setW(Math.floor(el.getBoundingClientRect().width))
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

/** 1, 2, 2.5, 5 × 10^n ceiling, so axis labels are round. */
function niceMax(v: number) {
  if (v <= 0) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p
  return 10 * p
}

/** A bar whose top corners are rounded (radius r) and bottom is square, anchored to the baseline. */
function barPath(x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0) return ''
  const rr = Math.min(r, w / 2, h)
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`
}

export function Legend({ series, values }: { series: Series[]; values?: Record<string, string> }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {series.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
          {s.label}
          {values?.[s.key] && <span className="font-medium text-fg tabular-nums">{values[s.key]}</span>}
        </span>
      ))}
    </div>
  )
}

/** Sits beside the hovered mark (right of it, or left near the right edge) so it never hides the mark. */
function Tooltip({ x, width, children }: { x: number; width: number; children: ReactNode }) {
  const right = x < width * 0.6
  return (
    <div
      className={`pointer-events-none absolute top-0 z-10 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg ${right ? '' : '-translate-x-full'}`}
      style={{ left: right ? x + 14 : x - 14 }}
    >
      {children}
    </div>
  )
}

export function BarChart({
  data,
  series,
  format,
  labelOf,
  height = 180,
  empty = 'No usage in this period',
}: {
  data: { key: string; values: Record<string, number> }[]
  series: Series[]
  /** Value formatter for axis and tooltip */
  format: (n: number) => string
  /** X label (and tooltip title) for a data key */
  labelOf: (key: string) => string
  height?: number
  empty?: string
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const totals = data.map((d) => series.reduce((a, s) => a + (d.values[s.key] ?? 0), 0))
  const max = niceMax(Math.max(0, ...totals))
  const padL = 44
  const padB = 20
  const padT = 8
  const plotW = Math.max(0, width - padL - 4)
  const plotH = height - padB - padT
  const band = data.length ? plotW / data.length : 0
  const barW = Math.max(1, Math.min(22, band * 0.68))
  const y = (v: number) => padT + plotH - (v / max) * plotH
  const ticks = [0, max / 2, max]
  const labelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(plotW / 64))))
  const allZero = totals.every((t) => t === 0)

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={series.map((s) => s.label).join(', ')} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={width - 4} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth={1} />
              <text x={padL - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--faint)">
                {format(t)}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const cx = padL + band * i + band / 2
            let acc = 0
            const visible = series.filter((s) => (d.values[s.key] ?? 0) > 0)
            return (
              <g key={d.key}>
                {hover === i && <rect x={padL + band * i} y={padT} width={band} height={plotH} fill="var(--surface)" />}
                {visible.map((s, j) => {
                  const v = d.values[s.key] ?? 0
                  const top = y(acc + v)
                  const bottom = y(acc)
                  acc += v
                  const isTop = j === visible.length - 1
                  // 2px surface gap between stacked segments.
                  const h = Math.max(isTop ? 1 : 0, bottom - top - (j > 0 ? 2 : 0))
                  return <path key={s.key} d={isTop ? barPath(cx - barW / 2, bottom - (j > 0 ? 2 : 0) - h, barW, h, 3) : `M${cx - barW / 2},${bottom}h${barW}v${-h}h${-barW}Z`} fill={s.color} />
                })}
                {i % labelEvery === 0 && (
                  <text x={cx} y={height - 5} textAnchor="middle" fontSize={10} fill="var(--faint)">
                    {labelOf(d.key)}
                  </text>
                )}
                <rect x={padL + band * i} y={0} width={band} height={height} fill="transparent" onMouseEnter={() => setHover(i)} />
              </g>
            )
          })}
          <line x1={padL} x2={width - 4} y1={y(0)} y2={y(0)} stroke="var(--border)" strokeWidth={1} />
        </svg>
      )}
      {allZero && <div className="pointer-events-none absolute inset-0 grid place-items-center pb-5 text-xs text-faint">{empty}</div>}
      {hover !== null && data[hover] && (
        <Tooltip x={padL + band * hover + band / 2} width={width}>
          <div className="mb-0.5 font-medium">{labelOf(data[hover].key)}</div>
          {series.map((s) => (
            <div key={s.key} className="flex items-center gap-1.5 text-muted">
              <span className="inline-block h-2 w-2 rounded-sm" style={{ background: s.color }} />
              {s.label}
              <span className="ml-auto pl-3 font-medium text-fg tabular-nums">{format(data[hover].values[s.key] ?? 0)}</span>
            </div>
          ))}
          {series.length > 1 && (
            <div className="mt-0.5 flex border-t border-line pt-0.5 text-muted">
              Total<span className="ml-auto pl-3 font-medium text-fg tabular-nums">{format(totals[hover])}</span>
            </div>
          )}
        </Tooltip>
      )}
    </div>
  )
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** Requests by weekday × hour (viewer's time zone). cells: dow 0 = Sunday, as SQLite's %w gives it. */
export function Heatmap({ cells, unit = 'requests' }: { cells: { dow: number; hour: number; n: number }[]; unit?: string }) {
  const [hover, setHover] = useState<{ d: number; h: number; n: number } | null>(null)
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
  for (const c of cells) grid[(c.dow + 6) % 7][c.hour] = c.n // Monday first
  const max = Math.max(0, ...grid.flat())
  const fill = (n: number) => (n === 0 ? 'var(--surface)' : `color-mix(in oklab, var(--seq-hi) ${Math.round(18 + 82 * (n / max))}%, var(--seq-lo))`)
  return (
    <div className="space-y-1.5">
      <div className="grid gap-[2px]" style={{ gridTemplateColumns: '2.25rem repeat(24, minmax(0, 1fr))' }} onMouseLeave={() => setHover(null)}>
        {grid.map((row, d) => (
          <div key={d} className="contents">
            <div className="pr-1 text-right text-[10px] leading-4 text-faint">{DAYS[d]}</div>
            {row.map((n, h) => (
              <div
                key={h}
                className={`h-4 rounded-[3px] ${hover?.d === d && hover.h === h ? 'ring-2 ring-fg/60' : ''}`}
                style={{ background: fill(n) }}
                onMouseEnter={() => setHover({ d, h, n })}
              />
            ))}
          </div>
        ))}
        <div />
        {Array.from({ length: 24 }, (_, h) => (
          <div key={h} className="text-center text-[10px] text-faint">
            {h % 6 === 0 ? h : ''}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 text-xs text-faint">
        <span className="min-h-4 flex-1 text-muted">
          {hover ? (
            <>
              {DAYS[hover.d]} {String(hover.h).padStart(2, '0')}:00–{String(hover.h).padStart(2, '0')}:59 ·{' '}
              <span className="font-medium text-fg tabular-nums">{hover.n.toLocaleString()}</span> {unit}
            </>
          ) : (
            'Hover a cell for details'
          )}
        </span>
        <span>Fewer</span>
        <span className="h-2.5 w-20 rounded-sm" style={{ background: 'linear-gradient(90deg, var(--seq-lo), var(--seq-hi))' }} />
        <span>More</span>
      </div>
    </div>
  )
}

/** Labelled horizontal bars for a share breakdown (values always printed, so color never carries meaning alone). */
export function ShareBars({ rows, format }: { rows: { label: string; value: number; note?: string }[]; format: (n: number) => string }) {
  const max = Math.max(0, ...rows.map((r) => r.value))
  if (!rows.length) return <p className="text-xs text-faint">No usage in this period</p>
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label} className="space-y-1">
          <div className="flex items-baseline gap-2 text-sm">
            <span>{r.label}</span>
            {r.note && <span className="text-xs text-faint">{r.note}</span>}
            <span className="ml-auto font-medium tabular-nums">{format(r.value)}</span>
          </div>
          <div className="h-1.5 rounded-full bg-surface">
            <div className="h-1.5 rounded-full" style={{ width: `${max ? Math.max(2, (r.value / max) * 100) : 0}%`, background: 'var(--series-1)' }} />
          </div>
        </li>
      ))}
    </ul>
  )
}
