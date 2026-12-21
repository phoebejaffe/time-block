import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const port = Number(process.env.PORT) || 3410

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Relative asset paths so the build works at any URL (e.g. GitHub Pages subpath).
  base: './',
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    warmup: { clientFiles: ['./src/main.tsx'] },
  },
  preview: { port, strictPort: true },
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  test: {
    environment: 'happy-dom',
    setupFiles: ['./src/testSetup.ts'],
    // Keep vitest's default excludes (node_modules, dist…) — a bare list
    // would replace them and pick up tests inside server/node_modules.
    // server/ tests use node:test (plain node — no happy-dom transform).
    exclude: [...configDefaults.exclude, 'e2e/**', 'server/**'],
  },
})
