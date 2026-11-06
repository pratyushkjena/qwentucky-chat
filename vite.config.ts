import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { qwenProxy } from './server/proxy.ts'

export default defineConfig({
  plugins: [react(), tailwindcss(), qwenProxy()],
  server: { host: '127.0.0.1', port: 5173 },
  // QT_ALLOWED_HOSTS: comma-separated public hostnames (e.g. "x.ngrok-free.app") when served behind a reverse proxy.
  preview: { host: '127.0.0.1', port: 4173, allowedHosts: process.env.QT_ALLOWED_HOSTS?.split(',').map((h) => h.trim()).filter(Boolean) },
  build: { chunkSizeWarningLimit: 1500 },
  // Lazily imported (only when a PDF/.docx is attached); pre-bundle so the dev server doesn't discover them mid-session.
  optimizeDeps: { include: ['pdfjs-dist', 'mammoth'] },
  // The Python worker dynamically imports Pyodide from the CDN, which needs an ES module worker.
  worker: { format: 'es' },
})
