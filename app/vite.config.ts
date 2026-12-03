import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: __dirname,
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: { proxy: { '/admin/api': 'http://127.0.0.1:8787', '/api': 'http://127.0.0.1:8787', '/g': 'http://127.0.0.1:8787' } },
});
