import WebSocket from 'ws';
import { positiveLevels, validateBook } from './book.js';

const warmDuration = 30_000;
const handshakeTimeout = 1_500;
const maxSnapshotAge = 2_000;

function contextBook(message, symbol) {
  const data = message.data;
  if (message.channel !== 'l2Book' || data?.coin !== symbol || data.levels?.length !== 2) return;
  const [bids, asks] = data.levels.map(side => side.map(row => [row.px, row.sz]));
  return { time: data.time, bids, asks };
}

const sources = {
  reya: {
    url: 'wss://ws.reya.xyz/',
    snapshotOnly: true,
    subscribe: ({ symbol }) => ({ type: 'subscribe', channel: '/v2/market/' + symbol + '/depth' }),
    read(message, { symbol }) {
      const snapshot = message.contents;
      if (message.type !== 'subscribed' || message.channel !== '/v2/market/' + symbol + '/depth'
          || snapshot?.symbol !== symbol || snapshot.type !== 'SNAPSHOT') return;
      const levels = side => side.map(row => [row.px, row.qty]);
      return { time: Number(snapshot.updatedAt), bids: levels(snapshot.bids), asks: levels(snapshot.asks) };
    },
  },
  ondo: {
    url: 'wss://api.ondoperps.xyz/ws',
    subscribe: ({ symbol }) => ({ op: 'subscribe', channel: 'depthBooksPerps', markets: [symbol] }),
    read(message, { symbol }) {
      if (message.type !== 'update' || message.channel !== 'depthBooksPerps' || !Array.isArray(message.data)) return;
      const snapshot = message.data.find(row => row.market === symbol);
      if (snapshot) return { time: Date.parse(snapshot.time), bids: snapshot.bids, asks: snapshot.asks };
    },
  },
  bullet: {
    url: 'wss://tradingapi.bullet.xyz/ws',
    subscribe: ({ symbol }) => ({ method: 'SUBSCRIBE', params: [symbol + '@depth20'], id: 1 }),
    read(message, { symbol }) {
      if (message.e !== 'depthUpdate' || message.s !== symbol || message.mt !== 's') return;
      return { time: Number(message.T) / 1_000, bids: message.b, asks: message.a };
    },
  },
  lighter: {
    url: 'wss://mainnet.zklighter.elliot.ai/stream',
    snapshotOnly: true,
    subscribe: ({ marketId }) => ({ type: 'subscribe', channel: 'order_book/' + marketId }),
    read(message, { marketId }) {
      if (message.type !== 'subscribed/order_book' || message.channel !== 'order_book:' + marketId) return;
      const { last_updated_at, bids, asks } = message.order_book;
      const levels = side => side.map(level => [level.price, level.size]);
      return { time: Number(last_updated_at) / 1000, bids: levels(bids), asks: levels(asks) };
    },
  },
  tradexyz: {
    url: 'wss://api.hyperliquid.xyz/ws',
    subscribe: ({ symbol }) => ({ method: 'subscribe', subscription: { type: 'l2Book', coin: symbol, fast: true } }),
    read: (message, { symbol }) => contextBook(message, symbol),
  },
  txflow: {
    url: 'wss://rpc.txflow.com/ws',
    subscribe: ({ marketId }) => ({ method: 'subscribe', type: 'l2Book', subscription: { type: 'l2Book', coin: String(marketId) } }),
    read: (message, { symbol, marketId }) => message.data?.id === marketId ? contextBook(message, symbol) : undefined,
  },
  arcus: {
    url: 'wss://api.arcus.xyz/v1/ws',
    subscribe: ({ symbol }) => ({ type: 'subscribe', channel: 'l2Orderbook', id: symbol }),
    read(message, { symbol }) {
      if (message.channel !== 'l2Orderbook' || message.id !== symbol || !message.contents) return;
      const { timestamp, bids, asks } = message.contents;
      return { time: Number(timestamp) / 1000, bids, asks };
    },
  },
  qfex: {
    url: 'wss://mds.qfex.com',
    subscribe: ({ symbol }) => ({ type: 'subscribe', channels: ['level2'], symbols: [symbol] }),
    read(message, { symbol }) {
      if (message.type !== 'level2' || message.symbol !== symbol) return;
      return { time: Date.parse(message.time), bids: message.bid, asks: message.ask };
    },
  },
  risex: {
    url: 'wss://ws.rise.trade/ws',
    snapshotOnly: true,
    subscribe: ({ marketId }) => ({ method: 'subscribe', params: { channel: 'orderbook', market_ids: [marketId] } }),
    read(message, { marketId }) {
      if (message.channel !== 'orderbook' || message.type !== 'snapshot' || Number(message.market_id) !== marketId
          || Number(message.data?.market_id) !== marketId) return;
      const { bids, asks } = message.data;
      const levels = rows => rows.map(row => [row.price, row.quantity]);
      return { time: Number(message.worker_timestamp) / 1_000_000, bids: levels(bids), asks: levels(asks) };
    },
  },
};

export function decodeOrderBook(venue, contract, message, now = Date.now()) {
  try {
    const snapshot = sources[venue]?.read(message, contract);
    if (!snapshot) return;
    const book = { time: snapshot.time, bids: positiveLevels(snapshot.bids), asks: positiveLevels(snapshot.asks) };
    validateBook(book, now, maxSnapshotAge);
    const sorted = book.bids.every(([price], index) => !index || book.bids[index - 1][0].gt(price))
      && book.asks.every(([price], index) => !index || book.asks[index - 1][0].lt(price));
    if (sorted) return book;
  } catch {}
}

export function createOrderBookStreams() {
  const entries = new Map();

  const keyFor = (venue, contract) => venue + ':' + contract.symbol + ':' + contract.marketId;

  function latest(venue, contract) {
    const book = entries.get(keyFor(venue, contract))?.latest;
    if (book && Date.now() - book.time <= maxSnapshotAge) return book;
  }

  function open(venue, contract) {
    const source = sources[venue];
    const key = keyFor(venue, contract);
    const existing = entries.get(key);
    if (existing && (!existing.closed || latest(venue, contract))) return;

    const socket = new WebSocket(source.url, { handshakeTimeout, maxPayload: 512 * 1024 });
    const entry = { latest: null, closed: false };
    entries.set(key, entry);
    const lifetime = setTimeout(() => socket.terminate(), source.snapshotOnly ? handshakeTimeout : warmDuration);
    lifetime.unref();

    socket.on('open', () => socket.send(JSON.stringify(source.subscribe(contract))));
    socket.on('message', frame => {
      let message;
      try { message = JSON.parse(frame.toString()); }
      catch { return; }
      const book = decodeOrderBook(venue, contract, message);
      if (!book || (entry.latest && book.time < entry.latest.time)) return;
      entry.latest = book;
      if (source.snapshotOnly) socket.close();
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      clearTimeout(lifetime);
      entry.closed = true;
      const discard = () => {
        if (entries.get(key) === entry) entries.delete(key);
      };
      if (source.snapshotOnly && entry.latest) setTimeout(discard, maxSnapshotAge + 1).unref();
      else discard();
    });
    return entry;
  }

  return {
    latest,
    warm(venue, contract) {
      if (sources[venue]) open(venue, contract);
    },
    read(venue, contract) {
      if (!sources[venue]) return;
      open(venue, contract);
      // Let the adapter request its REST snapshot immediately if streaming data isn't ready.
      return latest(venue, contract);
    },
  };
}
