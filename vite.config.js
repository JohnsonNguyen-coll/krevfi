import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { fundingResponse } from './backend/funding.js';
import { registerFundingStream } from './backend/fundingStream.js';
import { createTradingApi } from './backend/trading/api.js';

export default defineConfig(({ mode }) => {
  const envDir = fileURLToPath(new URL('./', import.meta.url));
  const config = { ...loadEnv(mode, envDir, ''), ...process.env };
  const tradingApi = createTradingApi(config, envDir);
  function register(server) {
    const getLiveRate = registerFundingStream(server.httpServer);
    server.middlewares.use((request, response, next) => fundingResponse(request, response, next, config, getLiveRate));
    server.middlewares.use(tradingApi);
  }
  return {
    root: fileURLToPath(new URL('./frontend/', import.meta.url)),
    envDir,
    build: { outDir: '../dist', emptyOutDir: true },
    esbuild: { jsx: 'automatic' },
    plugins: [{ name: 'krevfi-api', configureServer: register, configurePreviewServer: register }],
  };
});
