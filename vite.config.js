import { configuredRadarCache } from './backend/radarCache.js';
import frontend, { envDir } from './vite.frontend.js';
import { defineConfig, loadEnv } from 'vite';
import { createDecibelHistory } from './backend/fundingDecibelHistory.js';
import { tradingPool } from './backend/trading/postgresStore.js';
import { fundingResponse } from './backend/funding.js';
import { registerFundingStream } from './backend/fundingStream.js';
import { createTradingApi } from './backend/trading/api.js';

export default defineConfig(({ mode, isPreview }) => {
  const options = frontend({ mode });
  const config = { ...loadEnv(mode, envDir, ''), ...process.env };
  if (config.VITE_API_URL?.trim()) return options;
  const tradingApi = createTradingApi(config, envDir, { production: Boolean(isPreview && mode === 'production') });
  function register(server) {
    const getLiveRate = registerFundingStream(server.httpServer);
    const pool = config.KREVFI_DATABASE_URL?.trim() ? tradingPool(config) : undefined;
    const radar = configuredRadarCache(config);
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
    ...options,
    plugins: [{ name: 'krevfi-api', configureServer: register, configurePreviewServer: register }],
  };
});
