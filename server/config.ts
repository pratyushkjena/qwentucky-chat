// Server configuration from .env (re-read for model settings, so editing .env takes effect without a restart).
//
//   MODEL_BASE_URL   OpenAI-compatible server incl. /v1
//   MODEL_API_KEY    its API key
//   MODEL_NAME       optional model id (default: the first model GET /v1/models lists)
//   MODEL_THINKING_SWITCH  how the Thinking switch reaches the model: chat_template_kwargs (default) or none
//   DATABASE_PATH    SQLite file (default ./data/qt-chat.db); uploads go in files/ next to it
//   PUBLIC_URL       URL people open, e.g. https://chat.example.com (cookies + CSRF origin checks)
//   SESSION_SECRET   random string signing session cookies (alias: BETTER_AUTH_SECRET)
//   SEARXNG_URL      web search backend (default http://127.0.0.1:8888)
//   PORT / HOST      where the server listens (default 127.0.0.1:8787)
//   QT_CODE_RELEASES_DIR  qt-code installer + packages to serve (default ./releases/qwentucky-code)
//   BACKUP_COPY_DIR / BACKUP_COPY_KEEP  second copy of each backup (see scripts/backup.ts)
//   TRUSTED_ORIGINS  extra origins allowed to call the API with cookies (comma-separated)
//   AGENT_MAX_PER_USER / AGENT_MAX_TOTAL / AGENT_QUEUE_SECONDS  limits for coding agents (see agentLimits)

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SEARXNG_URL } from './tools.ts'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const ENV_PATH = path.join(ROOT, '.env')

function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '')
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    out[key] = value
  }
  return out
}

function readFileEnv(): Record<string, string> {
  try {
    return parseDotenv(fs.readFileSync(ENV_PATH, 'utf8'))
  } catch {
    return {}
  }
}

/** First non-empty value among the names, from .env then the process environment. */
function pick(file: Record<string, string>, ...names: string[]): string {
  for (const n of names) if (file[n]) return file[n]
  for (const n of names) if (process.env[n]) return process.env[n]!
  return ''
}

export interface ModelEnv {
  baseUrl: string
  apiKey: string
  /** '' to auto-detect from /v1/models. */
  model: string
  /** Send the Thinking switch as chat_template_kwargs.enable_thinking (llama.cpp, vLLM, SGLang), or not at all. */
  thinkingSwitch: 'chat_template_kwargs' | 'none'
  searxngUrl: string
}

/** Model + search settings, re-read from .env on every call. */
export function modelEnv(): ModelEnv {
  const f = readFileEnv()
  // The second name in each pair is the v0.1 name, still read so older .env files keep working.
  return {
    baseUrl: pick(f, 'MODEL_BASE_URL', 'QWEN_BASE_URL').replace(/\/+$/, ''),
    apiKey: pick(f, 'MODEL_API_KEY', 'QWEN_API_KEY'),
    model: pick(f, 'MODEL_NAME', 'QWEN_MODEL'),
    thinkingSwitch: pick(f, 'MODEL_THINKING_SWITCH').toLowerCase() === 'none' ? 'none' : 'chat_template_kwargs',
    searxngUrl: (pick(f, 'SEARXNG_URL') || DEFAULT_SEARXNG_URL).replace(/\/+$/, ''),
  }
}

/**
 * Limits for coding-agent traffic on /v1 (qt-code and other agent CLIs), re-read from .env on every call.
 * Many model servers have only a few parallel slots, shared with chat; agents with subagents can fill them all.
 *   AGENT_MAX_PER_USER   concurrent agent requests per person (default 2)
 *   AGENT_MAX_TOTAL      concurrent agent requests across everyone (default 3, leaving a slot for chat)
 *   AGENT_QUEUE_SECONDS  how long a request waits for a free spot before a 429 (default 300)
 */
export function agentLimits() {
  const f = readFileEnv()
  const num = (name: string, dflt: number) => {
    const v = Number(pick(f, name))
    return Number.isFinite(v) && v > 0 ? v : dflt
  }
  return { perUser: num('AGENT_MAX_PER_USER', 2), total: num('AGENT_MAX_TOTAL', 3), queueMs: num('AGENT_QUEUE_SECONDS', 300) * 1000 }
}

/** Settings fixed for the life of the process. */
function staticConfig() {
  const f = readFileEnv()
  const port = Number(pick(f, 'PORT') || 8787)
  const host = pick(f, 'HOST') || '127.0.0.1'
  const databasePath = path.resolve(ROOT, pick(f, 'DATABASE_PATH') || 'data/qt-chat.db')
  return {
    port,
    host,
    publicUrl: (pick(f, 'PUBLIC_URL') || `http://${host}:${port}`).replace(/\/+$/, ''),
    sessionSecret: pick(f, 'SESSION_SECRET', 'BETTER_AUTH_SECRET'),
    databasePath,
    filesDir: path.join(path.dirname(databasePath), 'files'),
    /** Second place each backup is copied to (ideally another disk or machine); empty = local only. */
    backupCopyDir: pick(f, 'BACKUP_COPY_DIR') ? path.resolve(ROOT, pick(f, 'BACKUP_COPY_DIR')) : '',
    backupCopyKeep: Number(pick(f, 'BACKUP_COPY_KEEP') || 90),
    /** qt-code releases served at /install.sh and /downloads/qwentucky-code/ (see server/routes/downloads.ts). */
    qtCodeReleasesDir: path.resolve(ROOT, pick(f, 'QT_CODE_RELEASES_DIR') || 'releases/qwentucky-code'),
    /** Extra origins allowed to call the API with cookies (comma-separated), e.g. the Vite dev server. */
    extraOrigins: pick(f, 'TRUSTED_ORIGINS')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  }
}

export const config = staticConfig()
