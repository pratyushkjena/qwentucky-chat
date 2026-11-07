// Accounts and sessions (Better Auth). Invite-only: there is no public sign-up; users are created from
// invite links or `npm run create-admin`. Password resets are one-time links an admin generates.

import crypto from 'node:crypto'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin } from 'better-auth/plugins/admin'
import { passkey } from '@better-auth/passkey'
import { config } from './config.ts'
import { db, schema } from './db/index.ts'

if (!config.sessionSecret || config.sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET is missing or shorter than 32 characters. Add one to .env (e.g. `openssl rand -hex 32`).')
}

/** Reset links are handed to the admin who asked for them, not emailed (there is no mail server). */
const pendingResets = new Map<string, string>()

export const MIN_PASSWORD_LENGTH = 10

export const auth = betterAuth({
  appName: 'qt-chat',
  baseURL: config.publicUrl,
  basePath: '/api/auth',
  secret: config.sessionSecret,
  database: drizzleAdapter(db, {
    provider: 'sqlite',
    schema: { user: schema.user, session: schema.session, account: schema.account, verification: schema.verification, passkey: schema.passkey },
  }),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    maxPasswordLength: 256,
    resetPasswordTokenExpiresIn: 60 * 60 * 24, // 24 h
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, token }) => {
      pendingResets.set(user.id, token)
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30, // 30 days
    updateAge: 60 * 60 * 24, // refresh the expiry once a day of use
  },
  trustedOrigins: [config.publicUrl, ...config.extraOrigins],
  rateLimit: {
    enabled: true,
    window: 60,
    max: 120,
    customRules: {
      '/sign-in/email': { window: 60, max: 10 }, // per IP; a campus NAT can put many people behind one address
      '/reset-password': { window: 60, max: 5 },
      '/change-password': { window: 60, max: 5 },
    },
  },
  advanced: {
    cookiePrefix: 'qt',
    useSecureCookies: config.publicUrl.startsWith('https://'),
    ipAddress: { ipAddressHeaders: ['x-client-ip'] }, // set by the reverse proxy from the trusted end of X-Forwarded-For
  },
  plugins: [
    admin({ defaultRole: 'member', adminRoles: ['admin'] }),
    // Passkeys are bound to the public domain: changing PUBLIC_URL's host means people add them again.
    passkey({ rpID: new URL(config.publicUrl).hostname, rpName: 'qt-chat', origin: config.publicUrl }),
  ],
})

export type SessionUser = typeof auth.$Infer.Session.user
export type Session = typeof auth.$Infer.Session

/** Create an account with an email + password (used by invites and create-admin). */
export async function createUserWithPassword(input: { email: string; name: string; password: string; role: 'admin' | 'member' }) {
  const ctx = await auth.$context
  const email = input.email.trim().toLowerCase()
  if (input.password.length < MIN_PASSWORD_LENGTH) throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  if (await ctx.internalAdapter.findUserByEmail(email)) throw new Error('An account with this email already exists.')
  const hash = await ctx.password.hash(input.password)
  const user = await ctx.internalAdapter.createUser(
    { email, name: input.name.trim() || email.split('@')[0], role: input.role, emailVerified: true },
    { method: 'admin' },
  )
  await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: hash })
  return user
}

/** One-time password reset link for a user (valid 24 h). Signs them out everywhere once used. */
export async function createResetLink(userId: string): Promise<string> {
  const ctx = await auth.$context
  const user = await ctx.internalAdapter.findUserById(userId)
  if (!user) throw new Error('User not found')
  pendingResets.delete(user.id)
  await auth.api.requestPasswordReset({ body: { email: user.email, redirectTo: `${config.publicUrl}/reset-password` } })
  const token = pendingResets.get(user.id)
  pendingResets.delete(user.id)
  if (!token) throw new Error('Could not create a reset token')
  return `${config.publicUrl}/reset-password?token=${encodeURIComponent(token)}`
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url')
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
