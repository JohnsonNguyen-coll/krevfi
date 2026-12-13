import { sessionSigner } from './sessionSigner.js';
import { ConnectionError } from './connectionErrors.js';
import { referenceAssetTicker } from '../referenceMarkets.js';
import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import { formatPrice } from '@nktkas/hyperliquid/utils';
import { privateKeyToAccount } from 'viem/accounts';
import { requestJson } from '../fundingSources.js';
import { dec, positiveLevels } from './book.js';

export function tradeXyzAdapter(network) {
  const test = network !== 'mainnet';
  const host = test ? 'https://api.hyperliquid-testnet.xyz' : 'https://api.hyperliquid.xyz';
  const dex = 'xyz';
  const info = (type, params = {}) => requestJson(host, '/info', {}, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, ...params }),
  });

  async function validate({ account, agentKey }) {
    if (!/^0x[a-fA-F0-9]{40}$/.test(account) || !/^0x[a-fA-F0-9]{64}$/.test(agentKey)) {
      throw new ConnectionError('Enter a Hyperliquid account address and a separate API wallet key.');
    }
    const signer = sessionSigner(agentKey, 'TradeXYZ');
    if (signer.address.toLowerCase() === account.toLowerCase()) throw new ConnectionError('Use a separate API wallet key.');
    const agents = await info('extraAgents', { user: account });
    if (!Array.isArray(agents)) throw new ConnectionError('Hyperliquid returned an invalid API wallet list.', 'xyz_listing', 502);
    const agent = agents.find(row => row?.address?.toLowerCase() === signer.address.toLowerCase());
    if (!agent) throw new ConnectionError('Authorize a named API wallet for this account in Hyperliquid.', 'xyz_agent');
    // Hyperliquid extraAgents uses null for a named agent without an expiry.
    if (agent.validUntil !== null) {
      const expiry = Number(agent.validUntil);
      if (!Number.isSafeInteger(expiry) || expiry <= Date.now())
        throw new ConnectionError('Hyperliquid API wallet expired or has an invalid expiry. Renew it before connecting.', 'xyz_expiry');
    }
    return account.toLowerCase();
  }

  async function market(id, liveBook) {
    const asset = referenceAssetTicker('tradexyz', id);
    if (!asset) throw new Error('Market is unavailable for pairing.');
    const symbol = dex + ':' + asset;
    const [perpDexs, meta, book] = await Promise.all([
      info('perpDexs'), info('meta', { dex }), (async () => {
        const live = await liveBook?.();
        if (live) return live;
        const snapshot = await info('l2Book', { coin: symbol });
        if (snapshot?.coin !== symbol) throw new Error('TradeXYZ order book did not match the market.');
        const [bids, asks] = snapshot.levels.map(levels => positiveLevels(levels.map(row => [row.px, row.sz])));
        return { time: snapshot.time, bids, asks };
      })(),
    ]);
    const dexIndex = perpDexs.findIndex(row => row?.name === dex);
    const marketIndex = meta.universe.findIndex(row => row.name === symbol && !row.isDelisted);
    if (dexIndex < 1 || marketIndex < 0 || !book) throw new Error('TradeXYZ market is unavailable on the selected network.');
    const { szDecimals, growthMode, deployerFeeScale } = meta.universe[marketIndex];
    const feeScale = Number(deployerFeeScale);
    const radarTakerRate = feeScale === 1
      ? 0.0009 * (growthMode === 'enabled' ? 0.1 : 1) : undefined;
    const step = dec(10).pow(-szDecimals);
    return {
      symbol, marketId: 100000 + dexIndex * 10000 + marketIndex, step, minimum: step, radarTakerRate,
      ...book,
      priceLimit: (cap, side) => {
        const truncated = dec(formatPrice(cap.toFixed(), szDecimals));
        if (side === 'buy' || truncated.eq(cap)) return truncated;
        const tickPower = Math.max(-6 + szDecimals, Math.floor(Math.log10(cap.toNumber())) - 4);
        return dec(formatPrice(truncated.plus(dec(10).pow(tickPower)).toFixed(), szDecimals));
      },
    };
  }

  async function accountState(connection, contract) {
    const [state, open, fees] = await Promise.all([
      info('clearinghouseState', { user: connection.account, dex }),
      info('openOrders', { user: connection.account, dex }),
      info('userFees', { user: connection.account }),
    ]);
    if (!Array.isArray(state.assetPositions) || !Array.isArray(open) || state.withdrawable == null) {
      throw new Error('TradeXYZ account state is unavailable.');
    }
    return {
      size: state.assetPositions.find(row => row.position.coin === contract.symbol)?.position.szi ?? '0',
      available: state.withdrawable, openOrders: open.some(row => row.coin === contract.symbol),
      takerFee: null,
      baseTakerFee: fees.userCrossRate ?? null,
    };
  }

  async function submit(connection, leg, reduceOnly, id) {
    const wallet = privateKeyToAccount(connection.agentKey);
    const client = new ExchangeClient({ wallet, transport: new HttpTransport({ isTestnet: test, timeout: 8000 }) });
    const outcome = await client.order({
      grouping: 'na',
      orders: [{
        a: leg.marketId, b: leg.side === 'buy', p: leg.limit, s: leg.quantity, r: reduceOnly,
        t: { limit: { tif: 'Ioc' } }, c: '0x' + id,
      }],
    }).catch(error => {
      // The SDK throws on per-order errors as well as transport failures.
      const statuses = error?.response?.response?.data?.statuses;
      if (error?.name === 'ApiRequestError' && statuses?.length === 1 && typeof statuses[0]?.error === 'string') return error.response;
      throw error;
    });
    const status = outcome.response?.data?.statuses?.[0];
    if (status?.filled) return { size: status.filled.totalSz, price: status.filled.avgPx, id: String(status.filled.oid) };
    if (status?.error) return { size: '0', rejected: true };
    throw new Error('TradeXYZ order result needs reconciliation.');
  }

  const makerClient = connection => new ExchangeClient({
    wallet: privateKeyToAccount(connection.agentKey), transport: new HttpTransport({ isTestnet: test, timeout: 8000 }),
  });

  async function makerState(connection, market) {
    const [state, open] = await Promise.all([
      info('clearinghouseState', { user: connection.account, dex }),
      info('openOrders', { user: connection.account, dex }),
    ]);
    if (!Array.isArray(state.assetPositions) || !Array.isArray(open) || state.withdrawable == null) {
      throw new Error('TradeXYZ account state is unavailable.');
    }
    const working = open.filter(row => row.coin === market.symbol);
    return {
      size: state.assetPositions.find(row => row.position.coin === market.symbol)?.position.szi ?? '0',
      available: state.withdrawable, openOrders: working.length > 0, working,
    };
  }

  async function placeMaker(connection, quotes, expiresAfter) {
    const result = await makerClient(connection).order({
      grouping: 'na',
      orders: quotes.map(quote => ({
        a: quote.marketId, b: quote.side === 'buy', p: quote.price, s: quote.quantity,
        r: false, t: { limit: { tif: 'Alo' } }, c: quote.id,
      })),
    }, { expiresAfter });
    const statuses = result.response?.data?.statuses;
    if (statuses?.length !== quotes.length || statuses.some(status => !status?.resting && !status?.filled)) {
      throw new Error('TradeXYZ did not confirm the post-only orders.');
    }
  }

  async function cancelMaker(connection, quotes) {
    await makerClient(connection).cancelByCloid({
      cancels: quotes.map(quote => ({ asset: quote.marketId, cloid: quote.id })),
    });
  }

  async function makerStatus(connection, id) {
    const result = await info('orderStatus', { user: connection.account, oid: id });
    if (result?.status === 'unknownOid') return 'unknownOid';
    if (result?.status === 'order' && typeof result.order?.status === 'string') {
      const { order, status } = result.order;
      if (order.cloid != null && order.cloid !== id) throw new Error('TradeXYZ order ID mismatch.');
      const filled = status === 'filled' ? order.origSz : dec(order.origSz).minus(order.sz).toFixed();
      return { status, filled };
    }
    throw new Error('TradeXYZ did not confirm the order status.');
  }

  return { validate, market, accountState, submit, makerState, placeMaker, cancelMaker, makerStatus };
}
