import { resolve } from 'node:path';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { pairService, active, tradeAssets } from './pairs.js';
import { qfexAdapter } from './qfex.js';
import { lighterAdapter } from './lighter.js';
import { decibelAdapter } from './decibel.js';
import { reyaAdapter } from './reya.js';
import { bulletAdapter } from './bullet.js';
import { ondoAdapter } from './ondo.js';
import { arcusAdapter } from './arcus.js';
import { riseAdapter } from './risex.js';
import { txFlowAdapter } from './txflow.js';
import { tradingStore } from './store.js';
import { tradeXyzAdapter } from './tradexyz.js';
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

export function createTradingApi(env, root) {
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
  const orderBooks = network === 'mainnet' ? createOrderBookStreams() : undefined;
  const keys = appId && createRemoteJWKSet(new URL('https://api.privy.io/v1/apps/' + encodeURIComponent(appId) + '/jwks.json'));
  const configured = key.length === 32 && Boolean(keys);
  const pending = new Set();
  const reyaSigners = new Map();
  let store, pairs;

  return async function tradingApi(request, response, next) {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (!path.startsWith('/api/trading/')) return next();
    const send = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    if (request.method === 'GET' && path === '/api/trading/config') {
      return send(200, { configured, network, enabled: configured && enabled, venues: allowed, assetsByVenue: Object.fromEntries(allowed.map(venue => [venue, tradeAssets[venue]])) });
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
    const mutate = request.method === 'POST';
    if (mutate && pending.has(owner)) return send(409, { error: 'A trading request is already in progress.' });
    if (mutate) pending.add(owner);
    try {
      store ??= tradingStore(resolve(root, env.KREVFI_TRADING_DB || 'work/trading.sqlite'), key, network);
      pairs ??= pairService(store, adapters, enabled, orderBooks);
      if (request.method === 'GET' && path === '/api/trading/account') {
        return send(200, { connections: store.listConnections(owner), positions: store.listPositions(owner) });
      }
      if (!mutate) return send(404, { error: 'Unknown trading endpoint.' });
      if (!String(request.headers['content-type']).startsWith('application/json')) return send(415, { error: 'Use JSON.' });
      const input = await readJson(request);
      if (path === '/api/trading/reya-signer') {
        if (!adapters.reya) return send(400, { error: 'Reya trading is available on mainnet.' });
        if (store.getConnection(owner, 'reya')) return send(409, { error: 'Disconnect the existing Reya signer first.' });
        const now = Date.now();
        for (const [user, entry] of reyaSigners) if (entry.expires <= now) reyaSigners.delete(user);
        let signer = reyaSigners.get(owner);
        if (!signer) {
          if (reyaSigners.size >= 1_000) return send(503, { error: 'Signer setup is busy. Try again later.' });
          const agentKey = generatePrivateKey();
          signer = { agentKey, address: privateKeyToAccount(agentKey).address, expires: now + 30 * 60_000 };
          reyaSigners.set(owner, signer);
        }
        return send(200, { address: signer.address });
      }
      if (path === '/api/trading/connect' || path === '/api/trading/disconnect') {
        const { venue } = input;
        if (!allowed.includes(venue)) return send(400, { error: 'This trading venue is unavailable.' });
        const previous = store.getConnection(owner, venue);
        const inUse = store.listPositions(owner).some(row => active(row) && row.legs.some(leg => leg.venue === venue));
        if (path.endsWith('/disconnect')) {
          if (inUse) return send(409, { error: 'Close or reconcile the active pair before disconnecting this venue.' });
          store.removeConnection(owner, venue);
        } else {
          const fields = venue === 'lighter' ? ['accountIndex', 'keyIndex', 'apiPrivateKey']
            : venue === 'reya' ? ['ownerWallet', 'accountId']
            : venue === 'ondo' ? ['keyId', 'apiSecret']
            : venue === 'bullet' ? ['ownerAddress', 'delegateSeed']
            : venue === 'decibel' ? ['subaccount', 'apiWalletKey']
            : venue === 'arcus' ? ['address', 'accountIndex', 'seed']
            : venue === 'qfex' ? ['publicKey', 'secret'] : ['account', 'agentKey'];
          const credentials = Object.fromEntries(fields.map(field => [field, typeof input[field] === 'string' ? input[field].trim() : '']));
          if (venue === 'reya') {
            const signer = reyaSigners.get(owner);
            if (!signer || signer.expires <= Date.now()) {
              reyaSigners.delete(owner);
              return send(400, { error: 'Generate a new Reya signer before verifying its authorization.' });
            }
            credentials.agentKey = signer.agentKey;
          }
          try {
            const account = await adapters[venue].validate(credentials);
            if (inUse && previous?.account !== account) return send(409, { error: 'An active pair uses the current venue account.' });
            store.putConnection(owner, venue, account, credentials);
            if (venue === 'reya') reyaSigners.delete(owner);
          } catch {
            return send(400, { error: 'Could not verify the venue account. Check the permissions, credentials and network.' });
          }
        }
        return send(200, { connections: store.listConnections(owner) });
      }
      if (path === '/api/trading/quote') return send(200, await pairs.quote(owner, input));
      if (path === '/api/trading/execute') return send(200, await pairs.execute(owner, input.id));
      if (path === '/api/trading/refresh') return send(200, await pairs.refresh(owner, input.id));
      return send(404, { error: 'Unknown trading endpoint.' });
    } catch (error) {
      const message = error instanceof SyntaxError || !(error instanceof Error) || /SQLITE|constraint|JSON|DecimalError|Unexpected|decrypt|upstream/i.test(error.message)
        ? 'Trading request could not be completed. Refresh both positions before retrying.' : error.message;
      return send(400, { error: message });
    } finally {
      if (mutate) pending.delete(owner);
    }
  };
}
