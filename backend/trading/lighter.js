import { ConnectionError } from './connectionErrors.js';
import { referenceAssetTicker } from '../referenceMarkets.js';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { amount, requestJson } from '../fundingSources.js';
import { dec, onStep, positiveLevels } from './book.js';

const signerScript = fileURLToPath(new URL('./lighterSigner.py', import.meta.url));

function invokeSigner(python, input) {
  return new Promise((resolveSigner, reject) => {
    const child = spawn(python, [signerScript], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 8_000);
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.length > 20_000) child.kill();
    });
    child.stdin.on('error', () => {});
    child.on('error', () => reject(new ConnectionError('The Lighter signer runtime is unavailable.', 'lighter_runtime', 503)));
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) return reject(new ConnectionError('Lighter signer timed out. Retry shortly.', 'lighter_timeout', 504));
      try {
        const data = JSON.parse(output);
        if (data.error === 'runtime') return reject(new ConnectionError('Lighter SDK unavailable on this server.', 'lighter_runtime', 503));
        if (data.error === 'check') return reject(new ConnectionError(
          'Lighter could not confirm this key. Check account index, API key index and network.', 'lighter_check'));
        if (code === 0 && typeof data.token === 'string' && data.token) return resolveSigner(data);
      } catch {}
      reject(new ConnectionError('Lighter could not verify or sign with this API key.'));
    });
    child.stdin.end(JSON.stringify(input));
  });
}

function minorUnits(value, places, maximum) {
  const scaled = dec(value).mul(dec(10).pow(places));
  if (!scaled.isInteger() || scaled.lte(0) || scaled.gt(maximum)) throw new Error('Invalid Lighter order size or price.');
  return scaled.toNumber();
}

function lighterFailure(reply) {
  if (reply?.code === 21100)
    return new ConnectionError('Lighter account index not found on this network.', 'lighter_account');
  if (reply?.code === 71001)
    return new ConnectionError('Renew the expired Lighter trading key.', 'lighter_expired');
}

export function lighterAdapter(network, env, root, runSigner = invokeSigner) {
  const host = network === 'testnet' ? 'https://api.testnet.lighter.xyz' : 'https://mainnet.zklighter.elliot.ai';
  const virtualPython = resolve(root, process.platform === 'win32' ? 'work/lighter-python/Scripts/python.exe' : 'work/lighter-python/bin/python');
  const python = env.KREVFI_LIGHTER_PYTHON?.trim() || (existsSync(virtualPython) ? virtualPython : 'python');
  const get = (action, params, authorization) =>
    requestJson(host, '/api/v1/' + action, params, {
      headers: authorization ? { Authorization: authorization } : {}, mapHttpError: lighterFailure,
    });
  const signer = (connection, action, order) => runSigner(python, {
    host, action, order, accountIndex: Number(connection.accountIndex), keyIndex: Number(connection.keyIndex),
    apiPrivateKey: connection.apiPrivateKey.replace(/^0x/i, ''),
  });

  async function readAccount(index) {
    const payload = await get('account', { by: 'index', value: index });
    const error = lighterFailure(payload);
    if (error) throw error;
    const account = payload.accounts?.find(row => (row.index ?? row.account_index) === index);
    if (payload.code !== 200 || !account || !Array.isArray(account.positions)) throw new ConnectionError('Lighter account is unavailable.', 'lighter_response', 502);
    return account;
  }

  async function validate(connection) {
    const index = Number(connection.accountIndex);
    const key = Number(connection.keyIndex);
    if (!/^\d+$/.test(connection.accountIndex) || !Number.isSafeInteger(index) || index < 1 || index >= 2 ** 48
        || !/^\d+$/.test(connection.keyIndex) || key < 4 || key > 254
        || !/^(?:0x)?(?:[0-9a-f]{64}|[0-9a-f]{80})$/i.test(connection.apiPrivateKey)) {
      throw new ConnectionError('Enter the Lighter account index and a separate trading API key.');
    }
    const [account, signing] = await Promise.allSettled([readAccount(index), signer(connection, 'validate')]);
    if (account.status === 'rejected') throw account.reason;
    if (signing.status === 'rejected') throw signing.reason;
    return String(index);
  }

  async function market(id, liveBook) {
    const asset = referenceAssetTicker('lighter', id);
    if (!asset) throw new Error('Market is unavailable for pairing.');
    const [payload, live] = await Promise.all([
      get('orderBookDetails', {}), liveBook?.(),
    ]);
    const row = payload.order_book_details?.find(item => item.symbol === asset && item.market_type === 'perp'
      && item.status === 'active' && item.multiplier === '1.000000000000000000' && !item.is_frozen);
    if (!row || !Number.isInteger(row.market_id) || !Number.isInteger(row.size_decimals) || !Number.isInteger(row.price_decimals)) {
      throw new Error('Lighter market is unavailable for pairing.');
    }
    let book = live;
    if (!book) {
      const time = Date.now();
      const snapshot = await get('orderBookOrders', { market_id: row.market_id, limit: 100 });
      if (snapshot.code !== 200) throw new Error('Lighter order book is unavailable.');
      const levels = side => positiveLevels(snapshot[side].map(value => [value.price, value.remaining_base_amount]));
      book = { time, bids: levels('bids'), asks: levels('asks') };
    }
    const tick = dec(10).pow(-row.price_decimals);
    return {
      symbol: asset, marketId: row.market_id, ...book, sizePlaces: row.size_decimals, pricePlaces: row.price_decimals,
      step: dec(10).pow(-row.size_decimals), minimum: dec(row.min_base_amount), minimumNotional: row.min_quote_amount,
      reduceOnly: Boolean(row.market_config?.force_reduce_only),
      priceLimit: (cap, side) => side === 'buy' ? onStep(cap, tick) : cap.div(tick).ceil().mul(tick),
    };
  }

  async function positionState(connection, contract) {
    const account = await readAccount(Number(connection.accountIndex));
    const position = account.positions.find(row => row.market_id === contract.marketId);
    if (position && ![-1, 1].includes(position.sign) && !dec(position.position).isZero()) throw new Error('Lighter returned an invalid position.');
    return {
      size: position ? dec(position.position).abs().mul(position.sign).toFixed() : '0',
      available: account.available_balance,
      openOrders: Number(account.pending_order_count) > 0 || Number(position?.open_order_count ?? 0) > 0
        || Number(position?.pending_order_count ?? 0) > 0 || Number(position?.position_tied_order_count ?? 0) > 0,
      takerFee: null,
    };
  }

  async function submit(connection, leg, reduceOnly, id, market) {
    const accountIndex = Number(connection.accountIndex);
    const { nonce } = await get('nextNonce', { account_index: accountIndex, api_key_index: Number(connection.keyIndex) });
    const clientIndex = Number.parseInt(id.slice(0, 12), 16);
    if (!Number.isSafeInteger(nonce) || nonce < 0 || !Number.isSafeInteger(clientIndex) || clientIndex === 0) {
      throw new Error('Lighter did not return a usable order nonce.');
    }
    const signed = await signer(connection, 'sign', {
      market: leg.marketId, id: clientIndex, postOnly: leg.postOnly, expiry: leg.postOnly ? Date.now() + 120_000 : undefined,
      sell: leg.side === 'sell', reduceOnly, nonce,
      baseAmount: minorUnits(leg.quantity, market.sizePlaces, Number.MAX_SAFE_INTEGER),
      price: minorUnits(leg.limit, market.pricePlaces, 2 ** 32 - 1),
    });
    if (!Number.isInteger(signed.txType) || typeof signed.txInfo !== 'string') throw new Error('Lighter signer returned no transaction.');
    const body = new URLSearchParams();
    body.set('tx_type', String(signed.txType));
    body.set('tx_info', signed.txInfo);
    const sent = await requestJson(host, '/api/v1/sendTx', {}, { method: 'POST', body });
    if (sent.code !== 200 || typeof sent.tx_hash !== 'string') throw new Error('Lighter acknowledgement needs reconciliation.');

    if (leg.postOnly) return sent.tx_hash;
    for (let attempt = 0; attempt < 4; attempt++) {
      const history = await get('accountInactiveOrders', { account_index: accountIndex, market_id: leg.marketId, limit: 20 }, signed.token);
      const order = history.orders?.find(row => row.client_order_index === clientIndex && row.market_index === leg.marketId
        && row.owner_account_index === accountIndex && row.time_in_force === 'immediate-or-cancel');
      if (order && (order.status === 'filled' || order.status?.startsWith('canceled'))) {
        const size = amount(order.filled_base_amount);
        if (Number.isFinite(size) && size >= 0 && dec(order.filled_base_amount).lte(leg.quantity)) {
          return { size: order.filled_base_amount, id: order.order_id };
        }
        break;
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, 350));
    }
    throw new Error('Lighter IOC fill needs reconciliation.');
  }

  const postQuote = (c, q, market) => submit(c, { ...q, limit: q.price, postOnly: true }, false, q.id, market);
  async function lookup(c, q, active) {
    const { token } = await signer(c, 'token');
    const params = { account_index: Number(c.accountIndex), market_id: q.marketId, ...(!active && { limit: 100 }) };
    const data = await get(active ? 'accountActiveOrders' : 'accountInactiveOrders', params, token);
    return data.orders.find(r => r.client_order_index === Number.parseInt(q.id.slice(0, 12), 16)
      && r.market_index === q.marketId && r.owner_account_index === params.account_index);
  }
  async function cancelQuote(c, q) {
    const row = await lookup(c, q, true);
    if (!row || !Number.isSafeInteger(row.order_index)) return;
    const { nonce } = await get('nextNonce', { account_index: Number(c.accountIndex), api_key_index: Number(c.keyIndex) });
    if (!Number.isSafeInteger(nonce) || nonce < 0) throw new Error('Missing nonce.');
    const signed = await signer(c, 'cancel', { market: q.marketId, index: row.order_index, nonce });
    const body = new URLSearchParams({ tx_type: signed.txType, tx_info: signed.txInfo });
    const canceled = await requestJson(host, '/api/v1/sendTx', {}, { method: 'POST', body });
    if (canceled.code !== 200 || !canceled.tx_hash) throw new Error('Lighter cancel needs reconciliation.');
  }
  async function settledQuote(c, q) {
    const row = await lookup(c, q, false);
    if (row?.status === 'filled' || row?.status?.startsWith('canceled')) return row.filled_base_amount;
  }

  async function makerState(c, market, inspect = false) {
    const index = Number(c.accountIndex);
    const [state, active] = await Promise.all([
      positionState(c, market),
      signer(c, 'token').then(({ token }) => get('accountActiveOrders', {
        account_index: index, market_id: market.marketId,
      }, token)),
    ]);
    const working = active.orders;
    if (active.code !== 200 || !Array.isArray(working) || working.some(r => r.owner_account_index !== index || r.market_index !== market.marketId)) {
      throw new Error('Lighter open orders are unavailable.');
    }
    return { ...state, openOrders: state.openOrders || working.length > 0, ...(inspect && { working }) };
  }

  return { validate, market, accountState: makerState, submit, makerState, postQuote, cancelQuote, settledQuote };
}
