import { memo, useMemo, useState, type ComponentProps, type ReactElement } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import hljs from 'highlight.js/lib/common'
import { copyText } from '../lib/util'
import { CheckIcon, CopyIcon } from './icons'

/**
 * Many models write LaTeX as \( … \) and \[ … \]; remark-math only understands $ / $$.
 * Convert outside of code fences and inline code.
 */
export function normalizeMath(src: string): string {
  const parts = src.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part // code
      return part
        .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
        .replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m.trim()}$`)
    })
    .join('')
}

export function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const html = useMemo(() => {
    try {
      if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
      if (code.length < 20_000) return hljs.highlightAuto(code).value
    } catch {
      // fall through to plain text
    }
    return null
  }, [lang, code])

  return (
    <div className="code-block group/code overflow-hidden rounded-xl border border-line bg-[var(--code-bg)]">
      <div className="flex items-center justify-between border-b border-line px-3 py-1.5 text-xs text-faint">
        <span className="font-mono">{lang || 'text'}</span>
        <button
          type="button"
          onClick={async () => {
            if (await copyText(code)) {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            }
          }}
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-faint hover:bg-surface-2 hover:text-fg"
        >
          {copied ? <CheckIcon width={13} height={13} /> : <CopyIcon width={13} height={13} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 text-[13px] leading-relaxed">
        {html !== null ? (
          <code className="hljs font-mono" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <code className="font-mono">{code}</code>
        )}
      </pre>
    </div>
  )
}

function Pre({ children }: ComponentProps<'pre'>) {
  const child = children as ReactElement<{ className?: string; children?: unknown }> | undefined
  const className = child?.props?.className ?? ''
  const lang = /language-([\w+#-]+)/.exec(className)?.[1] ?? ''
  const raw = child?.props?.children
  const code = (Array.isArray(raw) ? raw.join('') : String(raw ?? '')).replace(/\n$/, '')
  return <CodeBlock lang={lang} code={code} />
}

const components = {
  pre: Pre,
  a: (props: ComponentProps<'a'>) => <a {...props} target="_blank" rel="noreferrer noopener" />,
}

export const Markdown = memo(function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const normalized = useMemo(() => normalizeMath(text), [text])
  return (
    <div className={`md ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: true }]]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: 'ignore' }]]}
        components={components}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  )
})
