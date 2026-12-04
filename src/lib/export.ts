import type { Conversation } from '../types'
import { download, slugify } from './util'

export function toMarkdown(c: Conversation, model: string): string {
  const out: string[] = [`# ${c.title}`, '', `_Model: ${model || 'unknown'} · Exported ${new Date().toISOString()}_`, '']
  if (c.systemPrompt.trim()) out.push('## System', '', c.systemPrompt.trim(), '')
  for (const m of c.messages) {
    if (m.role === 'user') {
      out.push('## User', '')
      for (const a of m.attachments ?? []) {
        if (a.kind === 'image') out.push(`_[Image: ${a.name}, ${a.width}×${a.height}]_`, '')
        else out.push('<details>', `<summary>Document: ${a.name}</summary>`, '', '```', a.text, '```', '', '</details>', '')
      }
      if (m.content) out.push(m.content, '')
      continue
    }
    out.push('## Assistant', '')
    for (const s of m.toolSteps ?? []) {
      if (s.name === 'run_python') {
        const d = s.data ?? {}
        const output = [d.stdout?.trimEnd(), d.result != null ? `→ ${d.result}` : '', d.pyError?.trimEnd()].filter(Boolean).join('\n')
        out.push('', '<details>', '<summary>Ran Python</summary>', '', '```python', d.code ?? String(s.args.code ?? ''), '```')
        if (output) out.push('', '```text', output, '```')
        out.push('', '</details>', '')
        for (let i = 0; i < (d.figures?.length ?? 0); i++) out.push(`_[Figure ${i + 1}]_`)
        continue
      }
      const what = s.name === 'web_search' ? `Searched: ${String(s.args.query ?? '')}` : `Read: ${String(s.args.url ?? '')}`
      out.push(`> ${what}${s.status === 'error' ? ' (failed)' : ''}`)
    }
    if (m.toolSteps?.length) out.push('')
    if (m.reasoning?.trim()) {
      out.push('<details>', '<summary>Thinking</summary>', '', m.reasoning.trim(), '', '</details>', '')
    }
    if (m.content) out.push(m.content, '')
    if (m.error) out.push(`> **Error:** ${m.error.message}`, '')
  }
  return out.join('\n')
}

export function exportConversation(c: Conversation, format: 'md' | 'json', model: string) {
  const name = slugify(c.title)
  if (format === 'md') {
    download(`${name}.md`, toMarkdown(c, model), 'text/markdown')
  } else {
    download(`${name}.json`, JSON.stringify({ model, exportedAt: new Date().toISOString(), ...c }, null, 2), 'application/json')
  }
}
