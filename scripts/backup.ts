// Back up the database and uploaded files: `npm run backup` (run nightly by the qt-backup timer).
//
// Writes data/backups/<timestamp>/{qt-chat.db, files.tar.gz} and keeps the newest 14 backups.
// The database copy uses SQLite's online backup API, so it's consistent even while the server is running.
// If BACKUP_COPY_DIR is set, the backup is also copied there (another disk or machine), checked, and the newest
// BACKUP_COPY_KEEP (default 90) are kept. A failed copy leaves the local backup in place and exits with status 1.
// Restore: stop the server, copy qt-chat.db over DATABASE_PATH, extract files.tar.gz next to it, start again.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { config } from '../server/config.ts'

const KEEP = 14
const STAMP = /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/
const dataDir = path.dirname(config.databasePath)
const root = path.join(dataDir, 'backups')
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16)
const dir = path.join(root, stamp)
fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

const db = new Database(config.databasePath, { readonly: true, fileMustExist: true })
await db.backup(path.join(dir, 'qt-chat.db'))
db.close()
// The copy inherits WAL mode; switch it to a single self-contained file so opening it later leaves no -wal/-shm files.
const snap = new Database(path.join(dir, 'qt-chat.db'))
snap.pragma('journal_mode = DELETE')
snap.close()
fs.chmodSync(path.join(dir, 'qt-chat.db'), 0o600)

if (fs.existsSync(config.filesDir)) {
  execFileSync('tar', ['-czf', path.join(dir, 'files.tar.gz'), '-C', path.dirname(config.filesDir), path.basename(config.filesDir)])
  fs.chmodSync(path.join(dir, 'files.tar.gz'), 0o600)
}

/** Delete all but the newest `keep` timestamped backups in `parent`; returns how many were removed. */
function prune(parent: string, keep: number) {
  const old = fs
    .readdirSync(parent)
    .filter((d) => STAMP.test(d))
    .sort()
    .slice(0, -keep)
  for (const d of old) fs.rmSync(path.join(parent, d), { recursive: true, force: true })
  return old.length
}

const size = (p: string) => (fs.existsSync(p) ? fs.statSync(p).size : 0)
const kb = (p: string) => `${(size(p) / 1024).toFixed(0)} KB`
console.log(`✓ backup ${dir} (db ${kb(path.join(dir, 'qt-chat.db'))}, files ${kb(path.join(dir, 'files.tar.gz'))}); removed ${prune(root, KEEP)} old`)

if (config.backupCopyDir) {
  const dest = path.join(config.backupCopyDir, stamp)
  // Copy into a hidden folder first and rename at the end, so a half-written copy never looks like a backup.
  const tmp = path.join(config.backupCopyDir, `.${stamp}.partial`)
  try {
    fs.mkdirSync(config.backupCopyDir, { recursive: true, mode: 0o700 })
    fs.rmSync(tmp, { recursive: true, force: true })
    fs.mkdirSync(tmp, { mode: 0o700 })
    for (const name of fs.readdirSync(dir)) {
      fs.copyFileSync(path.join(dir, name), path.join(tmp, name))
      fs.chmodSync(path.join(tmp, name), 0o600)
      if (size(path.join(tmp, name)) !== size(path.join(dir, name))) throw new Error(`${name}: size differs after copy`)
    }
    const copy = new Database(path.join(tmp, 'qt-chat.db'), { readonly: true, fileMustExist: true })
    const check = copy.pragma('quick_check', { simple: true })
    copy.close()
    if (check !== 'ok') throw new Error(`copied database failed its check: ${check}`)
    fs.rmSync(dest, { recursive: true, force: true })
    fs.renameSync(tmp, dest)
    console.log(`✓ copied to ${dest}; removed ${prune(config.backupCopyDir, config.backupCopyKeep)} old`)
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true })
    console.error(`✗ copy to ${config.backupCopyDir} failed: ${(e as Error).message} (the local backup is fine)`)
    process.exit(1)
  }
}
