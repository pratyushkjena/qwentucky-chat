// Back up the database and uploaded files: `npm run backup` (run nightly by the qt-chat-backup timer).
//
// Writes data/backups/<timestamp>/{qt-chat.db, files.tar.gz} and keeps the newest 14 backups.
// The database copy uses SQLite's online backup API, so it's consistent even while the server is running.
// Restore: stop the server, copy qt-chat.db over DATABASE_PATH, extract files.tar.gz next to it, start again.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { config } from '../server/config.ts'

const KEEP = 14
const dataDir = path.dirname(config.databasePath)
const root = path.join(dataDir, 'backups')
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16)
const dir = path.join(root, stamp)
fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

const db = new Database(config.databasePath, { readonly: true, fileMustExist: true })
await db.backup(path.join(dir, 'qt-chat.db'))
db.close()
fs.chmodSync(path.join(dir, 'qt-chat.db'), 0o600)

if (fs.existsSync(config.filesDir)) {
  execFileSync('tar', ['-czf', path.join(dir, 'files.tar.gz'), '-C', path.dirname(config.filesDir), path.basename(config.filesDir)])
  fs.chmodSync(path.join(dir, 'files.tar.gz'), 0o600)
}

const old = fs
  .readdirSync(root)
  .filter((d) => /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/.test(d))
  .sort()
  .slice(0, -KEEP)
for (const d of old) fs.rmSync(path.join(root, d), { recursive: true, force: true })

const size = (p: string) => (fs.existsSync(p) ? fs.statSync(p).size : 0)
console.log(
  `✓ backup ${dir} (db ${(size(path.join(dir, 'qt-chat.db')) / 1024).toFixed(0)} KB, files ${(size(path.join(dir, 'files.tar.gz')) / 1024).toFixed(0)} KB); removed ${old.length} old`,
)
