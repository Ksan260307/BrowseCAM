import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backend = process.env.BROWSECAM_DEV_BACKEND ?? 'http://127.0.0.1:8443';

export default defineConfig({
  plugins: [react()],
  // The built bundle is served by the Python app from browsecam/static.
  build: {
    outDir: '../backend/browsecam/static',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2020',
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target: backend, changeOrigin: false, secure: false },
      '/ws': { target: backend, ws: true, changeOrigin: false, secure: false },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    testTimeout: 10000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/main.tsx', 'src/**/*.d.ts'],
    },
  },
});
