import { defineConfig } from 'vite';
import { fundingResponse } from './server/funding.js';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  plugins: [{
    name: 'krevfi-funding-api',
    configureServer(server) { server.middlewares.use(fundingResponse); },
    configurePreviewServer(server) { server.middlewares.use(fundingResponse); },
  }],
});
