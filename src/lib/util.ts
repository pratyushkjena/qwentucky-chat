import type { Conversation } from '../types'

export const uid = () => crypto.randomUUID()

export function autoTitle(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  if (!line) return 'New chat'
  if (line.length <= 48) return line
  const cut = line.slice(0, 48)
  const space = cut.lastIndexOf(' ')
  return `${(space > 24 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, '')}…`
}

const DAY = 86_400_000

export function groupByDate(convs: Conversation[]): { label: string; items: Conversation[] }[] {
  const startOfToday = new Date().setHours(0, 0, 0, 0)
  const buckets: [string, (t: number) => boolean][] = [
    ['Today', (t) => t >= startOfToday],
    ['Yesterday', (t) => t >= startOfToday - DAY],
    ['Previous 7 days', (t) => t >= startOfToday - 7 * DAY],
    ['Previous 30 days', (t) => t >= startOfToday - 30 * DAY],
    ['Older', () => true],
  ]
  const groups = buckets.map(([label]) => ({ label, items: [] as Conversation[] }))
  for (const c of convs) {
    const i = buckets.findIndex(([, test]) => test(c.updatedAt))
    groups[i].items.push(c)
  }
  return groups.filter((g) => g.items.length)
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`
}

export const formatInt = (n: number) => n.toLocaleString('en-US')

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'chat'
  )
}
