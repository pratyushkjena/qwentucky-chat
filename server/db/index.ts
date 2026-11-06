import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { config, ROOT } from '../config.ts'
import * as schema from './schema.ts'

fs.mkdirSync(path.dirname(config.databasePath), { recursive: true, mode: 0o700 })
fs.mkdirSync(config.filesDir, { recursive: true, mode: 0o700 })

export const sqlite = new Database(config.databasePath)
sqlite.pragma('journal_mode = WAL')
sqlite.pragma('foreign_keys = ON')
sqlite.pragma('busy_timeout = 5000')
sqlite.pragma('synchronous = NORMAL')
try {
  fs.chmodSync(config.databasePath, 0o600)
} catch {
  // best effort
}

export const db = drizzle(sqlite, { schema })
export type DB = typeof db

/** Apply pending migrations from ./drizzle (written by `npm run db:generate`). */
export function runMigrations() {
  migrate(db, { migrationsFolder: path.join(ROOT, 'drizzle') })
}

export { schema }
