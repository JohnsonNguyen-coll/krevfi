import { originPolicy } from './origins.js';
import { configuredRadarCache } from './radarCache.js';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import sirv from 'sirv';
import { loadEnv } from 'vite';
import { createDecibelHistory } from './fundingDecibelHistory.js';
import { fundingResponse } from './funding.js';
import { registerFundingStream } from './fundingStream.js';
import { createTradingApi } from './trading/api.js';
import { tradingPool } from './trading/postgresStore.js';

const root = fileURLToPath(new URL('../', import.meta.url));

export function createProductionServer(config, pool, directory = resolve(root, 'dist')) {
  const policy = originPolicy(config.KREVFI_ALLOWED_ORIGINS, directory === null);
  const staticFiles = directory && sirv(directory, {
    single: true, brotli: true, gzip: true, etag: true,
    setHeaders(response, path) {
      response.setHeader('Cache-Control', path.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });
  const radar = configuredRadarCache(config);
  const readDecibel = createDecibelHistory(pool, config.DECIBEL_NODE_API_KEY?.trim());
  const trading = createTradingApi(config, root, { production: true, pool });
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      if (path === '/healthz' && request.method === 'GET') {
        await pool.query('SELECT 1');
        response.setHeader('Cache-Control', 'no-store');
        response.writeHead(200).end('ok');
        return;
      }
      if (path.startsWith('/api/')) {
        if (policy.handle(request, response)) return;
        await fundingResponse(request, response, () => trading(request, response, () => {
          response.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          response.end(JSON.stringify({ error: 'Unknown API endpoint.' }));
        }), getLiveRate, readDecibel, radar);
        return;
      }
      if (!staticFiles) { response.writeHead(404).end(); return; }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end();
        return;
      }
      staticFiles(request, response);
    } catch {
      if (!response.headersSent) response.writeHead(503, { 'Cache-Control': 'no-store' });
      response.end('Service temporarily unavailable.');
    }
  });
  const getLiveRate = registerFundingStream(server, policy);
  server.once('listening', trading.startAutomation);
  if (readDecibel) server.once('listening', readDecibel.start);
  const stopWork = () => Promise.all([trading.stopAutomation(), readDecibel?.stop()]);
  server.once('close', radar.close);
  server.once('close', stopWork);
  server.stopAutomation = stopWork;
  return server;
}

async function start() {
  const apiOnly = process.argv.includes('--api-only');
  const env = { ...loadEnv('production', root, ''), ...process.env };
  if (apiOnly && !env.KREVFI_ALLOWED_ORIGINS?.trim()) throw new Error('Set KREVFI_ALLOWED_ORIGINS for the API server.');
  if (!env.KREVFI_DATABASE_URL?.trim()) throw new Error('Set KREVFI_DATABASE_URL in the production environment.');
  const pool = tradingPool(env);
  try {
    await pool.query(`SELECT
      (SELECT count(*) FROM (SELECT 1 FROM krevfi.connections LIMIT 1) AS connection_check),
      (SELECT count(*) FROM (SELECT 1 FROM krevfi.positions LIMIT 1) AS position_check),
      (SELECT count(*) FROM (SELECT 1 FROM krevfi.quotes LIMIT 1) AS quote_check),
      (SELECT count(*) FROM (SELECT 1 FROM krevfi.reya_signer_setup LIMIT 1) AS setup_check),
      (SELECT count(*) FROM (SELECT 1 FROM krevfi.automation_jobs LIMIT 1) AS automation_check)`);
    const server = createProductionServer(env, pool, apiOnly ? null : undefined);
    server.on('error', () => {
      console.error('Could not start the Krevfi HTTP server.');
      process.exitCode = 1;
      void pool.end();
    });
    server.listen(Number(env.PORT || 4173), env.HOST || '0.0.0.0', () => {
      console.log('Krevfi listening on port ' + server.address().port);
    });
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => {
        const work = server.stopAutomation();
        server.close(() => void work.finally(() => pool.end()));
        const deadline = setTimeout(() => process.exit(1), 45_000);
        deadline.unref();
      });
    }
  } catch {
    await pool.end();
    throw new Error('Could not initialize Krevfi. Check allowed origins, database TLS and SQL migrations.');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch(error => {
    console.error(error instanceof TypeError ? 'Invalid production configuration.' : error.message);
    process.exitCode = 1;
  });
}
