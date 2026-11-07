import { createAuthClient } from 'better-auth/react'
import { adminClient } from 'better-auth/client/plugins'
import { passkeyClient } from '@better-auth/passkey/client'
import type { CurrentUser } from '../types'

export const authClient = createAuthClient({ basePath: '/api/auth', plugins: [adminClient(), passkeyClient()] })

export const useSession = authClient.useSession

export function toCurrentUser(u: { id: string; name: string; email: string; role?: string | null } | null | undefined): CurrentUser | null {
  if (!u) return null
  return { id: u.id, name: u.name, email: u.email, role: u.role === 'admin' ? 'admin' : 'member' }
}

/** Better Auth errors come back as { message, code }; make them readable. */
export function authErrorMessage(e: { message?: string; code?: string; status?: number } | null | undefined, fallback = 'Something went wrong'): string {
  if (!e) return fallback
  if (e.status === 429) return 'Too many attempts. Wait a minute and try again.'
  if (e.code === 'INVALID_EMAIL_OR_PASSWORD') return 'Wrong email or password.'
  if (e.code === 'BANNED_USER' || /banned/i.test(e.message ?? '')) return 'This account has been disabled. Ask an admin.'
  return e.message || fallback
}

/** WebAuthn needs a secure context (https or localhost) and browser support. */
export const passkeysSupported = () => typeof window !== 'undefined' && window.isSecureContext && 'PublicKeyCredential' in window

export async function signOut() {
  await authClient.signOut()
  window.location.assign('/')
}

/** Small JSON helper for qt-chat's own endpoints. */
export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? (init?.body !== undefined ? 'POST' : 'GET'),
    credentials: 'same-origin',
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`)
  return data as T
}
