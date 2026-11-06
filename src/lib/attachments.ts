import type { Attachment, ChatMessage, DocumentAttachment, ImageAttachment } from '../types'
import { uid } from './util'

/** vLLM is started with --limit-mm-per-prompt image=4: at most 4 images in the whole request, history included. */
export const MAX_IMAGES_PER_REQUEST = 4
export const CONTEXT_TOKENS = 131_072
const MAX_IMAGE_SIDE = 2048
const MAX_PASSTHROUGH_BYTES = 3 * 1024 * 1024
const MAX_DOC_CHARS = 400_000

const TEXT_EXTENSIONS = new Set(
  (
    'txt md markdown mdx rst tex csv tsv json jsonl ndjson xml yaml yml toml ini cfg conf env log properties ' +
    'html htm css scss less js mjs cjs jsx ts tsx vue svelte py ipynb rb go rs java kt kts scala c h cc cpp hpp cs m mm swift ' +
    'php pl lua r jl dart ex exs erl hs ml sh bash zsh fish ps1 bat sql graphql proto dockerfile makefile gradle'
  ).split(' '),
)

export const ACCEPT = ['image/*', '.pdf', '.docx', 'text/*', ...[...TEXT_EXTENSIONS].map((e) => `.${e}`)].join(',')

const ext = (name: string) => name.toLowerCase().split('.').pop() ?? ''

export function fileKind(file: File): 'image' | 'pdf' | 'docx' | 'text' | null {
  const e = ext(file.name)
  if (file.type.startsWith('image/') || ['heic', 'heif', 'avif'].includes(e)) return 'image'
  if (file.type === 'application/pdf' || e === 'pdf') return 'pdf'
  if (e === 'docx') return 'docx'
  if (file.type.startsWith('text/') || TEXT_EXTENSIONS.has(e) || file.type === 'application/json') return 'text'
  return null
}

/** Rough token estimate for budgeting (~3.5 chars per token for mixed prose/code). */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3.5)

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

async function toImage(file: File): Promise<ImageAttachment> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error(`Can't read "${file.name}". Use PNG, JPEG, WebP or GIF (HEIC isn't supported in this browser).`)
  }
  const { width, height } = bitmap
  const supported = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)
  // Small, common formats go through untouched; everything else is scaled down and re-encoded as JPEG.
  if (supported && Math.max(width, height) <= MAX_IMAGE_SIDE && file.size <= MAX_PASSTHROUGH_BYTES) {
    bitmap.close()
    return { id: uid(), kind: 'image', name: file.name, mime: file.type, dataUrl: await readAsDataUrl(file), width, height, size: file.size }
  }
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width, height))
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff' // flatten transparency for JPEG
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Image encoding failed'))), 'image/jpeg', 0.9),
  )
  return {
    id: uid(),
    kind: 'image',
    name: file.name,
    mime: 'image/jpeg',
    dataUrl: await readAsDataUrl(blob),
    width: w,
    height: h,
    size: blob.size,
  }
}

async function loadModule<T>(load: () => Promise<T>, what: string): Promise<T> {
  try {
    return await load()
  } catch {
    throw new Error(`Couldn't load the ${what} reader. Reload the page and try again.`)
  }
}

async function pdfText(file: File): Promise<{ text: string; pages: number }> {
  const pdfjs = await loadModule(() => import('pdfjs-dist'), 'PDF')
  const { default: workerUrl } = await loadModule(() => import('pdfjs-dist/build/pdf.worker.min.mjs?url'), 'PDF')
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  let doc
  try {
    doc = await task.promise
  } catch (e) {
    const msg = (e as Error).name === 'PasswordException' ? 'it is password-protected' : 'it could not be parsed'
    throw new Error(`Can't read "${file.name}": ${msg}.`)
  }
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const content = await page.getTextContent()
    let text = ''
    for (const item of content.items) {
      if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '')
    }
    pages.push(text.trim())
  }
  await task.destroy()
  const text = pages.map((t, i) => `[Page ${i + 1}]\n${t}`).join('\n\n')
  if (!pages.some((t) => t.length > 0)) {
    throw new Error(`"${file.name}" has no selectable text (probably a scan). Screenshot the pages and attach them as images instead.`)
  }
  return { text, pages: doc.numPages }
}

async function docxText(file: File): Promise<string> {
  const mammoth = await loadModule(() => import('mammoth'), 'Word')
  try {
    const { value } = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })
    return value.replace(/\n{3,}/g, '\n\n').trim()
  } catch {
    throw new Error(`Can't read "${file.name}". Is it a valid .docx file?`)
  }
}

async function toDocument(file: File, kind: 'pdf' | 'docx' | 'text'): Promise<DocumentAttachment> {
  let text: string
  let pages: number | undefined
  if (kind === 'pdf') ({ text, pages } = await pdfText(file))
  else if (kind === 'docx') text = await docxText(file)
  else {
    text = await file.text()
    if (text.includes('\u0000')) throw new Error(`"${file.name}" looks like a binary file, not text.`)
  }
  if (!text.trim()) throw new Error(`"${file.name}" is empty.`)
  const truncated = text.length > MAX_DOC_CHARS
  return {
    id: uid(),
    kind: 'document',
    name: file.name,
    mime: file.type || 'text/plain',
    text: truncated ? text.slice(0, MAX_DOC_CHARS) : text,
    size: file.size,
    pages,
    truncated,
  }
}

/** Convert a dropped/pasted/picked file into an attachment. Throws an Error with a user-facing message. */
export async function fileToAttachment(file: File): Promise<Attachment> {
  const kind = fileKind(file)
  if (kind === 'image') return toImage(file)
  if (kind) return toDocument(file, kind)
  const e = ext(file.name)
  const hint = e === 'doc' ? ' Save it as .docx first.' : ['xlsx', 'xls', 'pptx', 'ppt'].includes(e) ? ' Export it as PDF or CSV first.' : ''
  throw new Error(`"${file.name}": unsupported file type.${hint}`)
}

/**
 * Ids of images that still fit in the request: the newest MAX_IMAGES_PER_REQUEST across the conversation.
 * Older images are replaced by a short text note when the history is sent.
 */
export function sentImageIds(messages: ChatMessage[]): Set<string> {
  const ids = new Set<string>()
  for (let i = messages.length - 1; i >= 0 && ids.size < MAX_IMAGES_PER_REQUEST; i--) {
    const imgs = (messages[i].attachments ?? []).filter((a) => a.kind === 'image')
    for (let j = imgs.length - 1; j >= 0 && ids.size < MAX_IMAGES_PER_REQUEST; j--) ids.add(imgs[j].id)
  }
  return ids
}

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
export interface ToolCallSpec {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}
export type ApiMessage =
  | { role: 'system' | 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCallSpec[] }
  | { role: 'tool'; tool_call_id: string; content: string }

function documentBlock(d: DocumentAttachment): string {
  const meta = [`name="${d.name.replace(/"/g, "'")}"`, d.pages ? `pages="${d.pages}"` : '', d.truncated ? 'truncated="true"' : '']
  return `<document ${meta.filter(Boolean).join(' ')}>\n${d.text}\n</document>`
}

/** Build the request messages. Earlier assistant turns send only `content`, never reasoning. */
export function buildApiMessages(history: ChatMessage[], systemPrompt: string): ApiMessage[] {
  const keep = sentImageIds(history)
  const out: ApiMessage[] = systemPrompt.trim() ? [{ role: 'system', content: systemPrompt }] : []
  for (const m of history) {
    if (m.role === 'assistant') {
      if (m.content.trim()) out.push({ role: 'assistant', content: m.content })
      continue
    }
    const atts = m.attachments ?? []
    const docs = atts.filter((a): a is DocumentAttachment => a.kind === 'document')
    const images = atts.filter((a): a is ImageAttachment => a.kind === 'image')
    const dropped = images.filter((a) => !keep.has(a.id))
    const textParts = [
      ...docs.map(documentBlock),
      ...dropped.map((a) => `[Image "${a.name}" was attached here earlier but is no longer included.]`),
      m.content,
    ].filter((t) => t.trim())
    const text = textParts.join('\n\n')
    const sent = images.filter((a) => keep.has(a.id))
    if (!sent.length) {
      out.push({ role: 'user', content: text })
      continue
    }
    out.push({
      role: 'user',
      content: [
        ...sent.map((a): ContentPart => ({ type: 'image_url', image_url: { url: a.dataUrl } })),
        ...(text ? [{ type: 'text' as const, text }] : []),
      ],
    })
  }
  return out
}
