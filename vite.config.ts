import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The API runs as its own server (server/index.ts, port 8787). In development Vite serves the frontend
// and forwards /api and /local to it; in production the API server serves dist/ itself.
const api = { target: 'http://127.0.0.1:8787', changeOrigin: false }

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { host: '127.0.0.1', port: 5173, proxy: { '/api': api, '/local': api } },
  build: { chunkSizeWarningLimit: 1500 },
  // Lazily imported (only when a PDF/.docx is attached); pre-bundle so the dev server doesn't discover them mid-session.
  optimizeDeps: { include: ['pdfjs-dist', 'mammoth'] },
  // The Python worker dynamically imports Pyodide from the CDN, which needs an ES module worker.
  worker: { format: 'es' },
})
