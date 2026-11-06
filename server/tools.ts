// Web tools the model can call: web_search (via a local SearXNG instance) and fetch_page.
// Each returns `content` (what the model sees) and `data` (what the UI shows).

import dns from 'node:dns/promises'
import net from 'node:net'
import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'

export const DEFAULT_SEARXNG_URL = 'http://127.0.0.1:8888'
const MAX_RESULTS = 8
const MAX_PAGE_BYTES = 3 * 1024 * 1024
const MAX_PAGE_CHARS = 12_000
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) qt-chat/0.1 (+local assistant)'

export interface ToolResult {
  ok: boolean
  /** Text sent back to the model as the tool message. */
  content: string
  /** Structured data for the UI. */
  data?: unknown
}

export interface SearchHit {
  title: string
  url: string
  snippet: string
  published?: string
  engine?: string
}

// ---------- web_search ----------

export async function webSearch(query: string, searxngUrl: string): Promise<ToolResult> {
  query = query.trim()
  if (!query) return { ok: false, content: 'Error: empty search query.' }
  const url = `${searxngUrl.replace(/\/+$/, '')}/search?${new URLSearchParams({ q: query, format: 'json', safesearch: '0' })}`
  let json: {
    results?: { title?: string; url?: string; content?: string; publishedDate?: string | null; engine?: string }[]
    answers?: (string | { answer?: string; url?: string })[]
    infoboxes?: { infobox?: string; content?: string; urls?: { url: string }[] }[]
    unresponsive_engines?: [string, string][]
  }
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { Accept: 'application/json' } })
    if (res.status === 403) {
      return { ok: false, content: 'Error: SearXNG refused JSON output. Enable `json` under search.formats in searxng/settings.yml.' }
    }
    if (!res.ok) return { ok: false, content: `Error: search failed (HTTP ${res.status}).` }
    json = (await res.json()) as typeof json
  } catch (e) {
    const refused = (e as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED'
    return {
      ok: false,
      content: refused
        ? `Error: the search engine (SearXNG at ${searxngUrl}) is not running. Run \`npm run search:setup\`, then restart \`npm run dev\`.`
        : `Error: search failed (${(e as Error).message}).`,
    }
  }

  const seen = new Set<string>()
  const hits: SearchHit[] = []
  for (const r of json.results ?? []) {
    if (!r.url || seen.has(r.url)) continue
    seen.add(r.url)
    hits.push({
      title: (r.title ?? r.url).trim(),
      url: r.url,
      snippet: (r.content ?? '').replace(/\s+/g, ' ').trim(),
      published: r.publishedDate ?? undefined,
      engine: r.engine,
    })
    if (hits.length >= MAX_RESULTS) break
  }
  const answers = (json.answers ?? []).map((a) => (typeof a === 'string' ? a : (a.answer ?? ''))).filter(Boolean)
  const infobox = json.infoboxes?.[0]

  if (!hits.length && !answers.length) {
    const down = (json.unresponsive_engines ?? []).map(([name, why]) => `${name} (${why})`).join(', ')
    return {
      ok: false,
      content: `No results for "${query}".${down ? ` Search engines that failed: ${down}.` : ''} Try a different query.`,
      data: { query, results: [] },
    }
  }

  const lines: string[] = [`Search results for "${query}":`]
  if (answers.length) lines.push('', `Direct answer: ${answers.join(' | ')}`)
  if (infobox?.content) lines.push('', `Infobox (${infobox.infobox ?? ''}): ${infobox.content.slice(0, 800)}`)
  hits.forEach((h, i) => {
    lines.push('', `[${i + 1}] ${h.title}`, `URL: ${h.url}`)
    if (h.published) lines.push(`Published: ${h.published}`)
    if (h.snippet) lines.push(h.snippet)
  })
  lines.push('', 'Use fetch_page on the most relevant URLs if the snippets are not enough.')
  return { ok: true, content: lines.join('\n'), data: { query, results: hits, answers } }
}

// ---------- fetch_page ----------

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    )
  }
  const v = ip.toLowerCase()
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7))
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')
}

/** Only public http(s) URLs: the model must not be able to reach this Mac or the local network. */
async function assertPublicUrl(u: URL) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only http(s) URLs are allowed')
  if (u.username || u.password) throw new Error('URLs with credentials are not allowed')
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|arpa)$/.test(host)) throw new Error('local addresses are not allowed')
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address)
  if (!addrs.length || addrs.some(isPrivateIp)) throw new Error('private/local network addresses are not allowed')
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', deg: '°', middot: '·', bull: '•',
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim()
  let body = html.replace(/<!--[\s\S]*?-->/g, ' ')
  body = body.replace(/<(script|style|noscript|svg|template|iframe|head|nav|footer|form|aside)\b[\s\S]*?<\/\1>/gi, ' ')
  // Prefer the main content when the page marks it up.
  const main = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(body)
  if (main && main[2].replace(/<[^>]+>/g, '').trim().length > 400) body = main[2]
  body = body
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n: string) => `\n\n${'#'.repeat(Number(n))} `)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article|blockquote|pre|table|ul|ol|dd|dt|header)>/gi, '\n')
    .replace(/<(td|th)\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
  const text = decodeEntities(body)
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { title, text }
}

/** Main-content extraction (Firefox Reader View's algorithm), falling back to plain tag stripping. */
function extractReadable(html: string, url: string): { title: string; text: string } {
  try {
    const { document } = parseHTML(html)
    try {
      Object.defineProperty(document, 'baseURI', { value: url })
    } catch {
      // read-only in some DOM shims; only affects relative links
    }
    const article = new Readability(document as never, { charThreshold: 300 }).parse()
    if (article?.content) {
      const { text } = htmlToText(article.content)
      if (text.length >= 300) return { title: article.title?.trim() || htmlToText(html).title, text }
    }
  } catch {
    // malformed HTML: fall through
  }
  return htmlToText(html)
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.length
    if (total > MAX_PAGE_BYTES) {
      await reader.cancel()
      break
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

export async function fetchPage(rawUrl: string): Promise<ToolResult> {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return { ok: false, content: `Error: "${rawUrl}" is not a valid URL.` }
  }
  try {
    let res: Response | undefined
    for (let hop = 0; hop < 5; hop++) {
      await assertPublicUrl(url)
      res = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' },
      })
      const loc = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && loc) {
        url = new URL(loc, url)
        continue
      }
      break
    }
    if (!res) throw new Error('no response')
    if (res.status >= 300 && res.status < 400) throw new Error('too many redirects')
    if (!res.ok) return { ok: false, content: `Error: ${url.href} returned HTTP ${res.status}.`, data: { url: url.href } }

    const type = (res.headers.get('content-type') ?? '').toLowerCase()
    if (type.includes('application/pdf')) {
      return { ok: false, content: `Error: ${url.href} is a PDF, which fetch_page can't read. Try another source.`, data: { url: url.href } }
    }
    if (type && !/(text\/|html|xml|json)/.test(type)) {
      return { ok: false, content: `Error: ${url.href} is not a web page (${type}).`, data: { url: url.href } }
    }
    const raw = await readCapped(res)
    const { title, text } = type.includes('html') || /^\s*</.test(raw) ? extractReadable(raw, url.href) : { title: '', text: raw.trim() }
    if (text.length < 50) {
      return {
        ok: false,
        content: `Error: no readable text on ${url.href} (the page may need JavaScript or block automated access).`,
        data: { url: url.href, title },
      }
    }
    const truncated = text.length > MAX_PAGE_CHARS
    const body = truncated ? `${text.slice(0, MAX_PAGE_CHARS)}\n\n[…truncated]` : text
    return {
      ok: true,
      content: `Title: ${title || '(none)'}\nURL: ${url.href}\n\n${body}`,
      data: { url: url.href, title, chars: text.length, truncated },
    }
  } catch (e) {
    const msg = (e as Error).name === 'TimeoutError' ? 'timed out' : (e as Error).message
    return { ok: false, content: `Error: couldn't fetch ${url.href}: ${msg}.`, data: { url: url.href } }
  }
}
