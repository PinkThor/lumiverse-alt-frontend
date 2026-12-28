import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'

// The backend runs on :7860. Every /api and /uploads request from this app is
// proxied so the browser stays same-origin (cookies just work). The Origin
// header is rewritten to the backend's own origin because better-auth and the
// CORS middleware validate it against the backend's trusted-origins list, which
// includes localhost:7860 but not this dev port.
// LUMIVERSE_BACKEND lets an isolated verification run point at a copied
// backend without touching the live :7860 instance.
const BACKEND = process.env.LUMIVERSE_BACKEND || 'http://localhost:7860'
const backendOrigin = new URL(BACKEND).origin

const proxy = {
  '/api': {
    target: BACKEND,
    changeOrigin: true,
    ws: true,
    headers: { origin: backendOrigin },
  },
  '/uploads': {
    target: BACKEND,
    changeOrigin: true,
    headers: { origin: backendOrigin },
  },
  '/api/spindle-oauth': {
    target: BACKEND,
    changeOrigin: true,
    headers: { origin: backendOrigin },
  },
}

export default defineConfig({
  plugins: [preact()],
  server: {
    host: '0.0.0.0',
    port: 8787,
    strictPort: true,
    proxy,
  },
  preview: {
    host: '0.0.0.0',
    port: 8787,
    strictPort: true,
    proxy,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
})
