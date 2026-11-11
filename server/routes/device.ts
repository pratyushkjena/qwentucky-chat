// Device pairing: sign a CLI (qt-code) in without copying API keys around. Modelled on the OAuth device flow
// (RFC 8628).
//
//   POST /device/code               (no auth)  the CLI asks for a code   -> device_code (secret), user_code (shown)
//   POST /device/token              (no auth)  the CLI polls with device_code -> pending | denied | expired | key
//   GET  /api/device/:userCode      (signed in) what is asking: client name, host, IP, age
//   POST /api/device/:userCode/approve | /deny   (signed in) the person decides in the web app at /device
//
// On approve, a personal API key named after the device is created for the person and handed to the CLI once.
// Pending requests live in memory for 10 minutes; a server restart just means running `qt-code login` again.

import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { randomToken, sha256 } from '../auth.ts'
import { config, modelEnv } from '../config.ts'
import { jsonError, resolveModel } from '../model.ts'
import { audit } from './accounts.ts'
import { createApiKey } from './apikeys.ts'

const TTL_MS = 10 * 60 * 1000
const POLL_INTERVAL_S = 3
const MAX_PENDING = 500
const PER_IP_PER_WINDOW = 20
// No vowels or look-alikes, so codes can't spell words or be misread (RFC 8628 §6.1).
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'

interface Pending {
  userCode: string
  clientName: string
  hostname: string
  ip: string
  createdAt: number
  status: 'pending' | 'approved' | 'denied'
  /** Set on approve; handed to the CLI once, then the entry is deleted. */
  key?: string
  approvedBy?: { name: string; email: string }
}

/** sha256(device_code) -> request. The device code itself is never stored. */
const byDevice = new Map<string, Pending>()
/** user code -> sha256(device_code) */
const byUser = new Map<string, string>()
const ipHits = new Map<string, { count: number; first: number }>()

function newUserCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const s = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('')
  return `${s.slice(0, 4)}-${s.slice(4)}`
}

/** "abcd1234", "ABCD 1234", "abcd-1234" -> "ABCD-1234" */
function normalizeUserCode(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z]/g, '')
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : ''
}

// Set by our own proxy (nginx); X-Forwarded-For is client-controlled, so it isn't trusted.
const clientIp = (req: Request) => req.headers.get('x-client-ip') ?? 'local'

function sweep() {
  const now = Date.now()
  for (const [h, p] of byDevice) {
    if (now - p.createdAt > TTL_MS) {
      byDevice.delete(h)
      byUser.delete(p.userCode)
    }
  }
  for (const [ip, v] of ipHits) if (now - v.first > TTL_MS) ipHits.delete(ip)
}
setInterval(sweep, 60 * 1000).unref()

const clean = (v: unknown, max: number) =>
  String(v ?? '')
    .replace(/[^\w .@()/:+-]/g, '')
    .trim()
    .slice(0, max)

const oauthError = (status: number, error: string, description: string) => Response.json({ error, error_description: description }, { status })

// ----- CLI side (public) -----

export const deviceCliRoutes = new Hono<AppEnv>()

deviceCliRoutes.post('/device/code', async (c) => {
  sweep()
  const ip = clientIp(c.req.raw)
  const now = Date.now()
  const hits = ipHits.get(ip)
  const cur = hits && now - hits.first < TTL_MS ? hits : { count: 0, first: now }
  if (++cur.count > PER_IP_PER_WINDOW) return oauthError(429, 'slow_down', 'Too many sign-in attempts from this address. Try again in a few minutes.')
  ipHits.set(ip, cur)
  if (byDevice.size >= MAX_PENDING) return oauthError(503, 'temporarily_unavailable', 'Too many pending sign-ins. Try again shortly.')

  const body = (await c.req.json().catch(() => ({}))) as { client_name?: string; hostname?: string }
  let userCode = newUserCode()
  while (byUser.has(userCode)) userCode = newUserCode()
  const deviceCode = randomToken(32)
  const hash = sha256(deviceCode)
  byDevice.set(hash, {
    userCode,
    clientName: clean(body.client_name, 60) || 'CLI',
    hostname: clean(body.hostname, 80) || 'unknown host',
    ip,
    createdAt: now,
    status: 'pending',
  })
  byUser.set(userCode, hash)
  const verify = `${config.publicUrl}/device`
  return c.json({
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: verify,
    verification_uri_complete: `${verify}?code=${userCode}`,
    expires_in: TTL_MS / 1000,
    interval: POLL_INTERVAL_S,
  })
})

deviceCliRoutes.post('/device/token', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { device_code?: string }
  const hash = sha256(String(body.device_code ?? ''))
  const p = byDevice.get(hash)
  if (!p || Date.now() - p.createdAt > TTL_MS) {
    if (p) {
      byDevice.delete(hash)
      byUser.delete(p.userCode)
    }
    return oauthError(400, 'expired_token', 'This sign-in code expired. Run login again.')
  }
  if (p.status === 'pending') return oauthError(400, 'authorization_pending', 'Waiting for approval in the browser.')
  byDevice.delete(hash)
  byUser.delete(p.userCode)
  if (p.status === 'denied' || !p.key) return oauthError(400, 'access_denied', 'The sign-in was denied.')
  const env = modelEnv()
  return c.json({
    api_key: p.key,
    base_url: `${config.publicUrl}/v1`,
    model: await resolveModel(env).catch(() => env.model || ''),
    user: p.approvedBy,
  })
})

// ----- Browser side (signed in) -----

export const deviceRoutes = new Hono<AppEnv>()

function lookup(raw: string): { hash: string; p: Pending } | null {
  const code = normalizeUserCode(raw)
  const hash = code ? byUser.get(code) : undefined
  const p = hash ? byDevice.get(hash) : undefined
  if (!hash || !p || p.status !== 'pending' || Date.now() - p.createdAt > TTL_MS) return null
  return { hash, p }
}

const NOT_FOUND = "That code isn't valid or has expired. Check it, or run login again for a new one."

deviceRoutes.get('/api/device/:code', (c) => {
  const hit = lookup(c.req.param('code'))
  if (!hit) return jsonError(404, 'forbidden', NOT_FOUND)
  const { p } = hit
  return c.json({ userCode: p.userCode, clientName: p.clientName, hostname: p.hostname, ip: p.ip, createdAt: p.createdAt })
})

deviceRoutes.post('/api/device/:code/approve', (c) => {
  const u = c.get('user')!
  const hit = lookup(c.req.param('code'))
  if (!hit) return jsonError(404, 'forbidden', NOT_FOUND)
  const { p } = hit
  const created = createApiKey(u.id, `${p.clientName} · ${p.hostname}`.slice(0, 60))
  if ('error' in created) return jsonError(400, 'upstream', created.error)
  p.status = 'approved'
  p.key = created.key
  p.approvedBy = { name: u.name, email: u.email }
  audit(u.id, 'device.approve', created.id, { client: p.clientName, host: p.hostname, ip: p.ip }, c.req.raw)
  return c.json({ ok: true })
})

deviceRoutes.post('/api/device/:code/deny', (c) => {
  const u = c.get('user')!
  const hit = lookup(c.req.param('code'))
  if (!hit) return jsonError(404, 'forbidden', NOT_FOUND)
  hit.p.status = 'denied'
  audit(u.id, 'device.deny', null, { client: hit.p.clientName, host: hit.p.hostname, ip: hit.p.ip }, c.req.raw)
  return c.json({ ok: true })
})
