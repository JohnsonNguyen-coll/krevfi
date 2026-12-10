import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { fundingResponse } from './backend/funding.js';

export default defineConfig({
  root: fileURLToPath(new URL('./frontend/', import.meta.url)),
  envDir: fileURLToPath(new URL('./', import.meta.url)),
  build: { outDir: '../dist', emptyOutDir: true },
  esbuild: { jsx: 'automatic' },
  plugins: [{
    name: 'krevfi-funding-api',
    configureServer(server) { server.middlewares.use(fundingResponse); },
    configurePreviewServer(server) { server.middlewares.use(fundingResponse); },
  }],
});
