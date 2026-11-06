// Create an admin account from the command line (first run, or if you're locked out).
//
//   npm run create-admin -- --email you@example.com --name "Your Name"
//
// Prints a generated password (change it after signing in). Pass --password to choose one instead.

import { parseArgs } from 'node:util'
import { createUserWithPassword, randomToken } from '../server/auth.ts'
import { runMigrations } from '../server/db/index.ts'

const { values } = parseArgs({
  options: { email: { type: 'string' }, name: { type: 'string' }, password: { type: 'string' } },
})

if (!values.email) {
  console.error('Usage: npm run create-admin -- --email you@example.com [--name "Your Name"] [--password ...]')
  process.exit(1)
}

runMigrations()
const password = values.password ?? randomToken(12)
try {
  const user = await createUserWithPassword({ email: values.email, name: values.name ?? '', password, role: 'admin' })
  console.log(`✓ Admin created: ${user.email}`)
  if (!values.password) console.log(`  Password: ${password}\n  Change it under Account after signing in.`)
  process.exit(0)
} catch (e) {
  console.error(`✗ ${(e as Error).message}`)
  process.exit(1)
}
