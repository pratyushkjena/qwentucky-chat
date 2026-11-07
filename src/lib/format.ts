// Number formatting shared by the dashboard and the account dialog.

const intl = new Intl.NumberFormat()

export const num = (n: number) => intl.format(Math.round(n))

/** 950 · 34.5k · 1.2M · 3.4B */
export function compact(n: number): string {
  const a = Math.abs(n)
  if (a < 1000) return String(Math.round(n * 10) / 10)
  for (const [d, s] of [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'k'],
  ] as const) {
    if (a >= d) {
      const v = n / d
      return `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10}${s}`
    }
  }
  return String(n)
}

/** Dollars, with enough decimals that small amounts don't round to $0.00. */
export function usd(n: number): string {
  if (n === 0) return '$0.00'
  const a = Math.abs(n)
  if (a < 0.0001) return '<$0.0001'
  if (a < 0.01) return `$${n.toFixed(4)}`
  if (a < 1000) return `$${n.toFixed(2)}`
  return `$${intl.format(Math.round(n))}`
}

/** Dollars for an axis: $0, $0.005, $1.2k */
export const usdAxis = (n: number) => (n === 0 ? '$0' : n < 1 ? `$${+n.toPrecision(2)}` : `$${compact(n)}`)

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`
  const u = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${u[i]}`
}

export function duration(ms: number | null | undefined): string {
  if (ms == null) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.floor(ms / 60_000)} m ${Math.round((ms % 60_000) / 1000)} s`
}

/** Change from prev to cur: '+12%', '−3%', 'new', or null when both are zero. */
export function delta(cur: number, prev: number): { text: string; up: boolean } | null {
  if (!prev && !cur) return null
  if (!prev) return { text: 'new', up: true }
  const pct = ((cur - prev) / prev) * 100
  const r = Math.abs(pct) >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10
  if (r === 0) return { text: 'no change', up: true }
  return { text: `${r > 0 ? '+' : '−'}${Math.abs(r)}%`, up: pct > 0 }
}

export function ago(t: number | null | undefined): string {
  if (!t) return 'never'
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`
  return new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' })
}

/** 'YYYY-MM-DD' -> 'Nov 3' */
export const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
/** 'YYYY-MM' -> 'November 2026' */
export const monthLabel = (m: string) => new Date(`${m}-15T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })

export const tzOffset = () => new Date().getTimezoneOffset()
