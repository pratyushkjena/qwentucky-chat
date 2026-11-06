// Starts the locally installed SearXNG (see scripts/setup-searxng.sh) alongside the dev/preview server.

import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

let child: ChildProcess | null = null
/** In-flight start, so a search that arrives while SearXNG is booting waits for it instead of failing. */
let starting: Promise<void> | null = null

async function isUp(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

export function ensureSearxng(root: string, url: string, log: (msg: string) => void): Promise<void> {
  starting ??= startSearxng(root, url, log).finally(() => (starting = null))
  return starting
}

async function startSearxng(root: string, url: string, log: (msg: string) => void): Promise<void> {
  const dir = path.join(root, 'searxng')
  const python = path.join(dir, '.venv', 'bin', 'python')
  const settings = path.join(dir, 'settings.yml')
  // Only manage the local default instance, and only if it is installed.
  if (!/^http:\/\/(127\.0\.0\.1|localhost):8888\/?$/.test(url)) return
  if (!fs.existsSync(python) || !fs.existsSync(settings)) {
    log('web search: SearXNG not installed (run `npm run search:setup` to enable 🌐 Search)')
    return
  }
  if (child || (await isUp(url))) return

  const logFile = fs.openSync(path.join(dir, 'searxng.log'), 'a')
  child = spawn(python, ['-m', 'searx.webapp'], {
    cwd: path.join(dir, 'src'),
    env: { ...process.env, SEARXNG_SETTINGS_PATH: settings },
    stdio: ['ignore', logFile, logFile],
  })
  child.on('exit', (code) => {
    if (code) log(`web search: SearXNG exited with code ${code} (see searxng/searxng.log)`)
    child = null
  })
  // Ctrl+C reaches SearXNG directly (same process group); this covers other exits.
  const stop = () => child?.kill()
  process.once('exit', stop)
  process.once('SIGTERM', () => (stop(), process.exit(143)))

  for (let i = 0; i < 40; i++) {
    if (await isUp(url)) {
      log(`web search: SearXNG running at ${url}`)
      return
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  log('web search: SearXNG is taking a while to start (see searxng/searxng.log)')
}
