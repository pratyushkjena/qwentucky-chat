// Server configuration from .env (re-read for model settings, so editing .env takes effect without a restart).
//
//   MODEL_BASE_URL   OpenAI-compatible server incl. /v1   (alias: QWEN_BASE_URL)
//   MODEL_API_KEY    its API key                           (alias: QWEN_API_KEY)
//   MODEL_NAME       optional model id                     (alias: QWEN_MODEL)
//   DATABASE_PATH    SQLite file (default ./data/qt-chat.db); uploads go in files/ next to it
//   PUBLIC_URL       URL people open, e.g. https://chat.example.com (cookies + CSRF origin checks)
//   SESSION_SECRET   random string signing session cookies (alias: BETTER_AUTH_SECRET)
//   SEARXNG_URL      web search backend (default http://127.0.0.1:8888)
//   PORT / HOST      where the server listens (default 127.0.0.1:8787)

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
  searxngUrl: string
}

/** Model + search settings, re-read from .env on every call. */
export function modelEnv(): ModelEnv {
  const f = readFileEnv()
  return {
    baseUrl: pick(f, 'MODEL_BASE_URL', 'QWEN_BASE_URL').replace(/\/+$/, ''),
    apiKey: pick(f, 'MODEL_API_KEY', 'QWEN_API_KEY'),
    model: pick(f, 'MODEL_NAME', 'QWEN_MODEL'),
    searxngUrl: (pick(f, 'SEARXNG_URL') || DEFAULT_SEARXNG_URL).replace(/\/+$/, ''),
  }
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
    /** Extra origins allowed to call the API with cookies (comma-separated), e.g. the Vite dev server. */
    extraOrigins: pick(f, 'TRUSTED_ORIGINS')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  }
}

export const config = staticConfig()
