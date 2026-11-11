// Public downloads for qt-code, so teammates can install it with one line:
//
//   curl -fsSL https://<PUBLIC_URL>/install.sh | bash
//
//   GET /install.sh                              the installer, with this server's PUBLIC_URL filled in
//   GET /downloads/qwentucky-code/latest.json    { version, file, sha256, size, publishedAt }
//   GET /downloads/qwentucky-code/<file>.tgz     the package
//
// Files come from QT_CODE_RELEASES_DIR (default ./releases/qwentucky-code), filled by the qwentucky-code repo's
// `node qwentucky/scripts/package.js --publish <dir>`. No sign-in needed: it's our build of open-source code, and
// using it still requires `qt-code login`.

import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { config } from '../config.ts'

const TARBALL = /^qwentucky-code-[0-9A-Za-z.+-]+\.tgz$/

const notFound = (what: string) =>
  new Response(`${what} isn't available on this server yet. An admin needs to publish a qt-code release.\n`, {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })

export const downloadRoutes = new Hono<AppEnv>()

downloadRoutes.get('/install.sh', () => {
  let script: string
  try {
    script = fs.readFileSync(path.join(config.qtCodeReleasesDir, 'install.sh'), 'utf8')
  } catch {
    return notFound('The qt-code installer')
  }
  // Only the default is replaced; QT_SERVER=... in the environment still wins.
  script = script.replace('__QT_SERVER__', config.publicUrl)
  return new Response(script, {
    headers: { 'Content-Type': 'text/x-shellscript; charset=utf-8', 'Cache-Control': 'no-cache' },
  })
})

downloadRoutes.get('/downloads/qwentucky-code/latest.json', () => {
  try {
    const text = fs.readFileSync(path.join(config.qtCodeReleasesDir, 'latest.json'), 'utf8')
    return new Response(text, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' } })
  } catch {
    return notFound('A qt-code release')
  }
})

downloadRoutes.get('/downloads/qwentucky-code/:file', (c) => {
  const file = c.req.param('file')
  if (!TARBALL.test(file)) return notFound('That file')
  const full = path.join(config.qtCodeReleasesDir, file)
  let size: number
  try {
    size = fs.statSync(full).size
  } catch {
    return notFound('That release')
  }
  const body = Readable.toWeb(fs.createReadStream(full)) as ReadableStream<Uint8Array>
  return new Response(body, {
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Length': String(size),
      // Release files never change once published (a new version gets a new name).
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Disposition': `attachment; filename="${file}"`,
    },
  })
})
