import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { fundingResponse } from './backend/funding.js';

export default defineConfig(({ mode }) => {
  const envDir = fileURLToPath(new URL('./', import.meta.url));
  const config = { ...loadEnv(mode, envDir, ''), ...process.env };
  const middleware = (request, response, next) => fundingResponse(request, response, next, config);
  return {
  root: fileURLToPath(new URL('./frontend/', import.meta.url)),
  envDir,
  build: { outDir: '../dist', emptyOutDir: true },
  esbuild: { jsx: 'automatic' },
  plugins: [{
    name: 'krevfi-funding-api',
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  }],
  };
});
