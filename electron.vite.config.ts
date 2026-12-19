import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { CSP, DEV_CSP } from './src/main/security'

// Writes the CSP meta tag: strict for builds, relaxed only on the dev server.
const csp: Plugin = {
  name: 'eva-csp',
  transformIndexHtml: (html, ctx) => html.replace('%EVA_CSP%', ctx.server ? DEV_CSP : CSP)
}

export default defineConfig({
  main: {
    build: { rollupOptions: { input: resolve(__dirname, 'src/main/index.ts') } }
  },
  preload: {
    // Sandboxed preloads must be a single CommonJS file.
    build: { rollupOptions: { input: resolve(__dirname, 'src/preload/index.ts') } }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: { rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
    plugins: [react(), csp]
  }
})
