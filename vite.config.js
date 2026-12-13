import { createRadarCache } from './backend/radarCache.js';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { createDecibelHistory } from './backend/fundingDecibelHistory.js';
import { tradingPool } from './backend/trading/postgresStore.js';
import { fundingResponse } from './backend/funding.js';
import { registerFundingStream } from './backend/fundingStream.js';
import { createTradingApi } from './backend/trading/api.js';

export default defineConfig(({ mode, isPreview }) => {
  const envDir = fileURLToPath(new URL('./', import.meta.url));
  const config = { ...loadEnv(mode, envDir, ''), ...process.env };
  const tradingApi = createTradingApi(config, envDir, { production: Boolean(isPreview && mode === 'production') });
  function register(server) {
    const getLiveRate = registerFundingStream(server.httpServer);
    const pool = config.KREVFI_DATABASE_URL?.trim() ? tradingPool(config) : undefined;
    const radar = createRadarCache(config.KREVFI_REDIS_URL);
    const readDecibel = createDecibelHistory(pool, config.DECIBEL_NODE_API_KEY?.trim());
    server.httpServer?.once('close', async () => {
      radar.close();
      await readDecibel?.stop();
      await pool?.end();
    });
    server.middlewares.use((request, response, next) => fundingResponse(request, response, next, getLiveRate, readDecibel, radar));
    server.middlewares.use(tradingApi);
    server.httpServer?.once('listening', tradingApi.startAutomation);
    server.httpServer?.once('close', tradingApi.stopAutomation);
  }
  return {
    root: fileURLToPath(new URL('./frontend/', import.meta.url)),
    envDir,
    build: { outDir: '../dist', emptyOutDir: true },
    esbuild: { jsx: 'automatic' },
    plugins: [{ name: 'krevfi-api', configureServer: register, configurePreviewServer: register }],
  };
});
