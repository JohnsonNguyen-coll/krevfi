import { ConnectionError, connectionFailure, verifyAndSave } from './connectionErrors.js';
import { resolve } from 'node:path';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { pairService, tradeAssets } from './pairs.js';
import { createRadarCostReader } from './radarCosts.js';
import { automationRunner, automationService } from './automation.js';
import { qfexAdapter } from './qfex.js';
import { lighterAdapter } from './lighter.js';
import { decibelAdapter } from './decibel.js';
import { reyaAdapter } from './reya.js';
import { createReyaSetup, ReyaAccountsUnavailable } from './reyaSetup.js';
import { bulletAdapter } from './bullet.js';
import { ondoAdapter } from './ondo.js';
import { arcusAdapter } from './arcus.js';
import { riseAdapter } from './risex.js';
import { txFlowAdapter } from './txflow.js';
import { tradingStore } from './store.js';
import { postgresTradingStore, tradingPool } from './postgresStore.js';
import { tradeXyzAdapter } from './tradexyz.js';
import { marketMakingService, makerVenue } from './marketMaking.js';
import { createOrderBookStreams } from './orderBookStream.js';

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid request.');
  return data;
}

export function createTradingApi(env, root, { production = false, pool } = {}) {
  const appId = env.VITE_PRIVY_APP_ID?.trim();
  const key = Buffer.from(env.KREVFI_CREDENTIAL_KEY ?? '', 'base64');
  const network = env.KREVFI_TRADE_NETWORK === 'testnet' ? 'testnet' : 'mainnet';
  const enabled = env.KREVFI_ENABLE_ORDERS === 'true' && (!env.KREVFI_TRADE_NETWORK || ['mainnet', 'testnet'].includes(env.KREVFI_TRADE_NETWORK));
  const adapters = { lighter: lighterAdapter(network, env, root), qfex: qfexAdapter(network), tradexyz: tradeXyzAdapter(network), arcus: arcusAdapter(network), risex: riseAdapter(network), txflow: txFlowAdapter(network) };
  const decibelToken = env.DECIBEL_NODE_API_KEY?.trim();
  if (network === 'mainnet') {
    adapters.reya = reyaAdapter();
    adapters.bullet = bulletAdapter();
    adapters.ondo = ondoAdapter();
  }
  if (decibelToken && network === 'mainnet') adapters.decibel = decibelAdapter(decibelToken);
  const allowed = Object.keys(adapters);
  const readRadarCosts = createRadarCostReader(adapters);
  const orderBooks = network === 'mainnet' ? createOrderBookStreams() : undefined;
  const keys = appId && createRemoteJWKSet(new URL('https://api.privy.io/v1/apps/' + encodeURIComponent(appId) + '/jwks.json'));
  const connectionUrl = env.KREVFI_DATABASE_URL?.trim();
  const configured = key.length === 32 && Boolean(keys) && (!production || Boolean(connectionUrl));
  let storage;
  function getStore() {
    storage ??= connectionUrl
      ? postgresTradingStore(pool ?? tradingPool({ ...env, KREVFI_DATABASE_URL: connectionUrl }), key, network)
      : tradingStore(resolve(root, env.KREVFI_TRADING_DB || 'work/trading.sqlite'), key, network);
    return storage;
  }

  const pairsFor = store => pairService(store, adapters, enabled, orderBooks);
  const automationFor = store => automationService(store, pairsFor(store), enabled);
  const makerEnabled = enabled && network === 'mainnet';
  const makerContracts = new Map();
  const makerSnapshots = new Map();
  function makerMarket(asset, venue = makerVenue) {
    const key = venue + ':' + asset;
    if (makerSnapshots.get(key)?.until > Date.now()) return makerSnapshots.get(key).data;
    const contract = makerContracts.get(key);
    const data = adapters[venue].market(asset, contract && (() => orderBooks?.read(venue, contract)))
      .then(market => { makerContracts.set(key, market); return market; });
    makerSnapshots.set(key, { data, until: Date.now() + 1_500 });
    return data;
  }
  const makersFor = store => marketMakingService(store, adapters, makerMarket, makerEnabled);
  const runner = automationRunner(getStore, store => ({
    async advance(owner, id) {
      const job = await store.getAutomation(owner, id);
      if (job?.kind === 'market-making') {
        if (job.nextAt != null && job.nextAt <= Date.now()) return makersFor(store).advance(owner, job);
        return;
      }
      return automationFor(store).advance(owner, id);
    },
  }));

  async function tradingApi(request, response, next) {
    const { pathname: path, searchParams } = new URL(request.url, 'http://localhost');
    if (!path.startsWith('/api/trading/')) return next();
    const send = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    if (request.method === 'GET' && path === '/api/trading/radar-costs') {
      const { asset, long, short, capital, slippageBps = '25', pairs } = Object.fromEntries(searchParams);
      const options = { asset, capital: Number(capital), slippageBps: Number(slippageBps) };
      if (!pairs) return send(200, await readRadarCosts({ ...options, long, short }));
      const keys = [...new Set(pairs.split(','))];
      if (keys.length > 45 || keys.some(key => !/^[a-z]+:[a-z]+$/.test(key))) {
        return send(400, { error: 'Choose valid venue pairs.' });
      }
      const estimates = await Promise.all(keys.map(async key => {
        const [long, short] = key.split(':');
        return [key, await readRadarCosts({ ...options, long, short })];
      }));
      return send(200, { estimates });
    }
    if (request.method === 'GET' && path === '/api/trading/mm-book') {
      const asset = searchParams.get('asset');
      const venue = searchParams.get('venue') ?? makerVenue;
      if (network !== 'mainnet' || !allowed.includes(venue) || !tradeAssets[venue].includes(asset)) return send(400, { error: 'Choose an available market.' });
      try {
        const market = await makerMarket(asset, venue);
        if (market.time < Date.now() - 5_000 || !market.bids.length || !market.asks.length || market.bids[0][0].gte(market.asks[0][0])) {
          throw new Error('Stale book');
        }
        const levels = side => side.slice(0, 5).map(row => row.map(value => value.toFixed()));
        return send(200, { bids: levels(market.bids), asks: levels(market.asks), asOf: market.time });
      } catch {
        return send(503, { error: 'Order book temporarily unavailable.' });
      }
    }
    if (request.method === 'GET' && path === '/api/trading/config') {
      return send(200, { configured, network, enabled: configured && enabled, marketMaking: configured && makerEnabled, venues: allowed, assetsByVenue: Object.fromEntries(allowed.map(venue => [venue, tradeAssets[venue]])) });
    }
    if (!configured) return send(503, { error: 'Trading connections are not configured on this server.' });
    let owner;
    try {
      const token = request.headers.authorization;
      if (!token?.startsWith('Bearer ')) throw new Error();
      const { payload } = await jwtVerify(token.slice(7), keys, {
        issuer: 'privy.io', audience: appId, algorithms: ['ES256'], typ: 'JWT', requiredClaims: ['sub', 'exp', 'iat'],
      });
      if (!payload.sub.startsWith('did:privy:')) throw new Error();
      owner = payload.sub;
    } catch {
      return send(401, { error: 'Please sign in again.' });
    }
    try {
      const storage = getStore();
      if (request.method === 'GET' && path === '/api/trading/account') {
        const [connections, positions] = await Promise.all([storage.listConnections(owner), storage.listPositions(owner)]);
        return send(200, { connections, positions });
      }
      if (request.method === 'GET' && path === '/api/trading/bots') {
        const jobs = await storage.listAutomation(owner);
        return send(200, { bots: jobs.filter(job => job.kind !== 'market-making') });
      }
      if (request.method === 'GET' && path === '/api/trading/mm-sessions') {
        const jobs = await storage.listAutomation(owner);
        return send(200, { sessions: jobs.filter(job => job.kind === 'market-making') });
      }
      if (request.method !== 'POST') return send(404, { error: 'Unknown trading endpoint.' });
      if (!String(request.headers['content-type']).startsWith('application/json')) return send(415, { error: 'Use JSON.' });
      const input = await readJson(request);
      if (path === '/api/trading/decibel-subaccounts') {
        if (!adapters.decibel) return send(503, { error: 'Decibel is unavailable on this server.' });
        try {
          return send(200, { accounts: await adapters.decibel.subaccounts(input.owner) });
        } catch (error) { throw connectionFailure(error, 'decibel'); }
      }
      if (path === '/api/trading/reya-accounts') {
        if (!adapters.reya) return send(400, { error: 'Reya trading is available on mainnet.' });
        return send(200, { accounts: await createReyaSetup(storage).list(input.ownerWallet) });
      }
      const handled = await storage.withOwner(owner, store => mutate(store, owner, path, input, send));
      if (!handled) return send(409, { error: 'A trading request is already in progress.' });
    } catch (error) {
      if (error instanceof ConnectionError && !response.headersSent) {
        return send(error.status, { error: error.message, code: error.code });
      }
      if (error instanceof ReyaAccountsUnavailable && !response.headersSent) return send(503, { error: error.message });
      const storageError = error?.code && /^(?:[0-9A-Z]{5}|E[A-Z]+|ERR_.*)$/.test(error.code);
      const message = error instanceof SyntaxError || !(error instanceof Error) || storageError ||
        /SQLITE|constraint|JSON|DecimalError|Unexpected|decrypt|upstream|timeout exceeded/i.test(error.message)
        ? 'Trading request could not be completed. Refresh both positions before retrying.' : error.message;
      if (!response.headersSent) return send(400, { error: message });
    }
  }

  tradingApi.startAutomation = () => { if (configured) runner.start(); };
  tradingApi.stopAutomation = () => runner.stop();

  async function mutate(store, owner, path, input, send) {
    if (path.startsWith('/api/trading/reya-')) {
      if (!adapters.reya) return send(400, { error: 'Reya trading is available on mainnet.' });
      const reyaSetup = createReyaSetup(store);
      if (path === '/api/trading/reya-signer') return send(200, await reyaSetup.prepare(owner, input));
      if (path === '/api/trading/reya-authorize') return send(200, await reyaSetup.authorize(owner, input.signature));
      if (path === '/api/trading/reya-status') return send(200, await reyaSetup.finish(owner));
    }
    if (path === '/api/trading/connect' || path === '/api/trading/disconnect') {
      const { venue } = input;
      if (!allowed.includes(venue)) return send(400, { error: 'This trading venue is unavailable.' });
      const [previous, positions] = await Promise.all([store.getConnection(owner, venue), store.listActivePositions(owner)]);
      const makerInUse = (await store.listAutomation(owner))
        .some(job => job.kind === 'market-making' && job.venue === venue && job.nextAt != null);
      if (makerInUse) return send(409, { error: 'Stop Market Making and wait for its quotes to clear first.' });
      const inUse = positions.some(row => row.legs.some(leg => leg.venue === venue));
      if (path.endsWith('/disconnect')) {
        if (inUse) return send(409, { error: 'Close or reconcile the active pair before disconnecting this venue.' });
        await store.removeConnection(owner, venue);
      } else {
        if (venue === 'reya') return send(400, { error: 'Connect Reya with your owner wallet in Create Bot.' });
        if (venue === 'decibel' && input.consent !== true)
          return send(400, { error: 'Confirm API key storage and trading permission before connecting.' });
        const fields = venue === 'lighter' ? ['accountIndex', 'keyIndex', 'apiPrivateKey']
          : venue === 'ondo' ? ['keyId', 'apiSecret']
          : venue === 'bullet' ? ['ownerAddress', 'delegateSeed']
          : venue === 'decibel' ? ['subaccount', 'apiWalletAddress', 'apiWalletKey']
          : venue === 'arcus' ? ['address', 'accountIndex', 'seed']
          : venue === 'qfex' ? ['publicKey', 'secret'] : ['account', 'agentKey'];
        const credentials = Object.fromEntries(fields.map(field => [field, typeof input[field] === 'string' ? input[field].trim() : '']));
        await verifyAndSave(store, owner, venue, adapters[venue], credentials, inUse ? previous?.account ?? null : undefined);
      }
      return send(200, { connections: await store.listConnections(owner) });
    }
    if (path === '/api/trading/mm-start') return send(200, await makersFor(store).start(owner, input));
    if (path === '/api/trading/mm-stop') return send(200, await makersFor(store).stop(owner, input.id));
    if (path === '/api/trading/bot-start') return send(200, await automationFor(store).start(owner, input.id));
    if (path === '/api/trading/bot-stop') return send(200, await automationFor(store).stop(owner, input.id));
    const pairs = pairsFor(store);
    if (path === '/api/trading/quote') return send(200, await pairs.quote(owner, input));
    if (path === '/api/trading/execute') return send(200, await pairs.execute(owner, input.id));
    if (path === '/api/trading/refresh') return send(200, await pairs.refresh(owner, input.id));
    return send(404, { error: 'Unknown trading endpoint.' });
  }
  return tradingApi;
}
