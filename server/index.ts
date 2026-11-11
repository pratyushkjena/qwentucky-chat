// Production entry point: `npm start`. Serves the API and the built frontend (dist/) from one process.

import fs from 'node:fs'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { createApp } from './app.ts'
import { config, modelEnv, ROOT } from './config.ts'
import { runMigrations } from './db/index.ts'
import { recoverInterruptedGenerations } from './generate.ts'
import { ensureSearxng } from './searxng.ts'
import { recoverWorkSessions } from './routes/work.ts'

runMigrations()
recoverInterruptedGenerations()
recoverWorkSessions()

const app = createApp()
const dist = path.join(ROOT, 'dist')
const indexHtml = path.join(dist, 'index.html')

if (fs.existsSync(indexHtml)) {
  // Hashed assets can be cached forever; index.html must always be fresh.
  app.use('/assets/*', async (c, next) => {
    await next()
    if (c.res.ok) c.header('Cache-Control', 'public, max-age=31536000, immutable')
  })
  app.use('*', serveStatic({ root: path.relative(process.cwd(), dist) || '.' }))
  // Client-side routes (/invite/..., /reset-password, /account) get the app shell.
  app.get('*', (c) => {
    c.header('Cache-Control', 'no-cache')
    return c.html(fs.readFileSync(indexHtml, 'utf8'))
  })
} else {
  console.warn('dist/ not found: run `npm run build` to serve the app (API only for now).')
}

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`qt-chat listening on http://${info.address}:${info.port} (public URL ${config.publicUrl})`)
  ensureSearxng(ROOT, modelEnv().searxngUrl, console.log)
})
