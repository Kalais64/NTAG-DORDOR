import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { msw } from 'msw/vite';
import { defineConfig } from 'vite';

// Objek (bukan fungsi) karena vitest.config.ts melakukan mergeConfig atas config ini.
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    // Worker MSW hanya disajikan dev server; build produksi tidak memuatnya.
    { ...msw({ mode: 'worker-only' }), apply: 'serve' },
  ],
  server: {
    // VITE_API_MOCK=0 + VITE_API_BASE_URL='' → klien memanggil `/api` di origin halaman (mis. tablet di LAN ke
    // http://<ip-laptop>:5173, `vite --host`) dan proxy ini meneruskannya ke API (default lokal :3000).
    proxy: {
      '/api': {
        target: process.env.API_PROXY_TARGET ?? 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    // Tanpa sourcemap di build produksi (kode sumber tidak ikut tersaji); debug lewat `pnpm dev`.
    sourcemap: false,
  },
});
