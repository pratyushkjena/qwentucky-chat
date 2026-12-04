// Tests the streaming parser against the real API.
//
//   npm run test:stream                                  # direct to MODEL_BASE_URL from .env
//   npm run test:stream -- --proxy http://127.0.0.1:5173 # through the local proxy (dev server must be running)

import fs from 'node:fs'
import assert from 'node:assert/strict'
import { SSEDecoder, parseChunk, readChatStream, type StreamEvent, type Usage } from '../src/lib/sse.ts'

const env: Record<string, string> = {}
for (const line of fs.readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
  const m = /^\s*([A-Z_]+)\s*=\s*(.*)\s*$/.exec(line)
  if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
}
const proxyArg = process.argv.indexOf('--proxy')
const viaProxy = proxyArg > 0 ? process.argv[proxyArg + 1] : null
// Same names as server/config.ts (the v0.1 names are still read as a fallback).
const baseUrl = env.MODEL_BASE_URL || env.QWEN_BASE_URL || ''
const apiKey = env.MODEL_API_KEY || env.QWEN_API_KEY || ''
const modelName = env.MODEL_NAME || env.QWEN_MODEL || ''
const base = viaProxy ? `${viaProxy.replace(/\/+$/, '')}/api` : baseUrl.replace(/\/+$/, '')
const headers: Record<string, string> = { 'Content-Type': 'application/json' }
if (!viaProxy) headers.Authorization = `Bearer ${apiKey}`
// Same rule as the server: MODEL_NAME if served, otherwise the first model the server lists.
const served = ((await (await fetch(`${base}/models`, { headers })).json()) as { data: { id: string }[] }).data.map((m) => m.id)
const model = modelName && served.includes(modelName) ? modelName : served[0]

let failures = 0
async function test(name: string, fn: () => Promise<void> | void) {
  const t0 = Date.now()
  try {
    await fn()
    console.log(`  ✓ ${name} (${Date.now() - t0} ms)`)
  } catch (e) {
    failures++
    console.log(`  ✗ ${name}\n    ${(e as Error).message}`)
  }
}

// ---------- offline parser tests ----------
console.log('Parser (offline)')

const sample = [
  'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}',
  'data: {"choices":[{"index":0,"delta":{"reasoning":"Let me think"},"finish_reason":null}]}',
  ': keep-alive comment',
  'data: {"choices":[{"index":0,"delta":{"reasoning_content":" more"},"finish_reason":null}]}',
  'data: {"choices":[{"index":0,"delta":{"content":"Héllo 👋"},"finish_reason":null}]}',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
  'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":7,"total_tokens":12}}',
  'data: [DONE]',
].join('\n\n') + '\n\n'

function collect(chunks: string[]) {
  const dec = new SSEDecoder()
  const events: StreamEvent[] = []
  let done = false
  for (const c of [...chunks.flatMap((c) => dec.push(c)), ...dec.flush()]) {
    const ev = parseChunk(c)
    if (ev === null) done = true
    else events.push(...ev)
  }
  return { events, done }
}

await test('whole buffer', () => {
  const { events, done } = collect([sample])
  assert.equal(done, true)
  assert.deepEqual(events, [
    { type: 'reasoning', text: 'Let me think' },
    { type: 'reasoning', text: ' more' },
    { type: 'content', text: 'Héllo 👋' },
    { type: 'finish', reason: 'stop' },
    { type: 'usage', usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 } },
  ])
})

await test('split at every possible boundary + CRLF', () => {
  const crlf = sample.replace(/\n/g, '\r\n')
  const expected = collect([sample]).events
  for (const s of [sample, crlf]) {
    for (let i = 1; i < s.length; i++) {
      assert.deepEqual(collect([s.slice(0, i), s.slice(i)]).events, expected, `split at ${i}`)
    }
  }
})

await test('byte-level UTF-8 splits via readChatStream', async () => {
  const bytes = new TextEncoder().encode(sample)
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3))
      c.close()
    },
  })
  const out: StreamEvent[] = []
  for await (const ev of readChatStream(body)) out.push(ev)
  assert.deepEqual(out, collect([sample]).events)
})

await test('error payload', () => {
  assert.deepEqual(parseChunk('{"error":{"message":"boom"}}'), [{ type: 'error', message: 'boom' }])
})

// ---------- live tests ----------
console.log(`\nLive API (${viaProxy ? `via proxy ${viaProxy}` : base})`)

async function stream(body: object, signal?: AbortSignal) {
  const t0 = performance.now()
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({ model, stream: true, stream_options: { include_usage: true }, ...body }),
  })
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}: ${await res.text()}`)
  let reasoning = ''
  let content = ''
  let usage: Usage | undefined
  let finish = ''
  let firstAt = 0
  let firstContentAt = 0
  let chunks = 0
  let lastAt = 0
  for await (const ev of readChatStream(res.body)) {
    if (ev.type === 'reasoning' || ev.type === 'content') {
      chunks++
      lastAt = performance.now()
      if (!firstAt) firstAt = lastAt
    }
    if (ev.type === 'reasoning') reasoning += ev.text
    if (ev.type === 'content') {
      if (!firstContentAt) firstContentAt = performance.now()
      content += ev.text
    }
    if (ev.type === 'usage') usage = ev.usage
    if (ev.type === 'finish') finish = ev.reason
    if (ev.type === 'error') throw new Error(ev.message)
  }
  const genMs = lastAt - firstAt
  const tps = usage && usage.completion_tokens > 2 && genMs > 100 ? (usage.completion_tokens - 1) / (genMs / 1000) : 0
  return { reasoning, content, usage, finish, chunks, ttft: firstAt - t0, tps, reasoningBeforeContent: !firstContentAt || firstAt <= firstContentAt }
}

await test('GET /models lists the model', async () => {
  const res = await fetch(`${base}/models`, { headers })
  assert.equal(res.status, 200)
  const j = (await res.json()) as { data: { id: string; max_model_len?: number }[] }
  assert.ok(j.data.some((m) => m.id === model), `model ${model} not in ${j.data.map((m) => m.id)}`)
})

await test('thinking ON: reasoning then content, usage reported', async () => {
  const r = await stream({
    messages: [{ role: 'user', content: 'What is 17 * 23? Reply with just the number.' }],
    temperature: 0.6,
    top_p: 0.95,
    max_tokens: 2048,
  })
  assert.ok(r.reasoning.length > 0, 'no reasoning tokens received')
  assert.ok(r.content.includes('391'), `unexpected content: ${JSON.stringify(r.content)}`)
  assert.ok(r.reasoningBeforeContent, 'content arrived before reasoning')
  assert.ok(!r.content.includes('<think>') && !r.content.includes('</think>'), 'think tags leaked into content')
  assert.ok(r.usage && r.usage.completion_tokens > 0, 'no usage chunk')
  assert.equal(r.finish, 'stop')
  console.log(
    `    reasoning ${r.reasoning.length} chars, content ${JSON.stringify(r.content.trim())}, ` +
      `${r.usage!.completion_tokens} tok (${r.chunks} chunks), TTFT ${r.ttft.toFixed(0)} ms, ${r.tps.toFixed(1)} tok/s`,
  )
})

await test('thinking OFF: no reasoning, content only', async () => {
  const r = await stream({
    messages: [
      { role: 'system', content: 'You are terse.' },
      { role: 'user', content: 'Name the capital of France in one word.' },
    ],
    temperature: 0.7,
    top_p: 0.8,
    max_tokens: 64,
    chat_template_kwargs: { enable_thinking: false },
  })
  assert.equal(r.reasoning.trim(), '', `unexpected reasoning: ${r.reasoning.slice(0, 80)}`)
  assert.match(r.content, /paris/i)
  assert.ok(r.usage)
  console.log(`    content ${JSON.stringify(r.content.trim())}, ${r.usage!.completion_tokens} tok, ${r.tps.toFixed(1)} tok/s`)
})

await test('multi-turn: earlier content only (no reasoning) is accepted', async () => {
  const r = await stream({
    messages: [
      { role: 'user', content: 'Remember the word "pineapple".' },
      { role: 'assistant', content: 'Got it.' },
      { role: 'user', content: 'What word did I ask you to remember? One word.' },
    ],
    max_tokens: 64,
    chat_template_kwargs: { enable_thinking: false },
  })
  assert.match(r.content, /pineapple/i)
})

await test('abort mid-stream', async () => {
  const ac = new AbortController()
  let got = 0
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    signal: ac.signal,
    body: JSON.stringify({ model, stream: true, max_tokens: 2000, messages: [{ role: 'user', content: 'Count from 1 to 500.' }], chat_template_kwargs: { enable_thinking: false } }),
  })
  try {
    for await (const ev of readChatStream(res.body!)) {
      if (ev.type === 'content' && ++got >= 10) ac.abort()
    }
    assert.fail('stream did not abort')
  } catch (e) {
    assert.equal((e as Error).name, 'AbortError')
  }
  assert.ok(got >= 10)
})

// 64x64 solid-colour PNG as a data URL
function png(r: number, g: number, b: number) {
  const zlib = process.getBuiltinModule('node:zlib')
  const w = 64
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())])
  const raw = Buffer.concat(Array.from({ length: w }, () => row))
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.concat([Buffer.from(type), data])
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(t))
    return Buffer.concat([len, t, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(w, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  const file = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  return `data:image/png;base64,${file.toString('base64')}`
}

await test('image input (image_url data URL)', async () => {
  const r = await stream({
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: png(220, 20, 20) } },
          { type: 'image_url', image_url: { url: png(20, 40, 220) } },
          { type: 'text', text: 'What colour is each image, in order? Answer like "X, Y".' },
        ],
      },
    ],
    max_tokens: 30,
    chat_template_kwargs: { enable_thinking: false },
  })
  assert.match(r.content, /red/i)
  assert.match(r.content, /blue/i)
  console.log(`    content ${JSON.stringify(r.content.trim())}`)
})

await test('streamed tool call is reassembled', async () => {
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      stream: true,
      max_tokens: 400,
      chat_template_kwargs: { enable_thinking: false },
      tools: [
        {
          type: 'function',
          function: {
            name: 'web_search',
            description: 'Search the web',
            parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
          },
        },
      ],
      messages: [{ role: 'user', content: 'Use web_search to find the current population of Bangalore.' }],
    }),
  })
  const calls: { id?: string; name: string; args: string }[] = []
  let finish = ''
  for await (const ev of readChatStream(res.body!)) {
    if (ev.type === 'tool_call') {
      const c = (calls[ev.index] ??= { name: '', args: '' })
      if (ev.id) c.id = ev.id
      if (ev.name) c.name += ev.name
      if (ev.args) c.args += ev.args
    }
    if (ev.type === 'finish') finish = ev.reason
  }
  assert.equal(finish, 'tool_calls')
  assert.equal(calls[0]?.name, 'web_search')
  assert.ok(calls[0].id, 'tool call has no id')
  const args = JSON.parse(calls[0].args)
  assert.match(args.query, /bangalore|bengaluru/i)
  console.log(`    web_search(${calls[0].args})`)
})

if (viaProxy) {
  await test('proxy rejects cross-origin requests', async () => {
    const res = await fetch(`${base}/models`, { headers: { Origin: 'https://evil.example' } })
    assert.equal(res.status, 403)
  })
  await test('proxy config endpoint never exposes the key', async () => {
    const text = await (await fetch(`${viaProxy}/local/config`)).text()
    assert.ok(!text.includes(apiKey), 'API key leaked')
    assert.ok(JSON.parse(text).hasKey)
  })
} else {
  await test('missing key -> 401', async () => {
    const res = await fetch(`${base}/models`)
    assert.equal(res.status, 401)
  })
}

console.log(failures ? `\n${failures} test(s) failed` : '\nAll tests passed')
process.exit(failures ? 1 : 0)
