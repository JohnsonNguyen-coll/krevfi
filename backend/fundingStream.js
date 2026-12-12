import { fundingAssets, venues as currentVenues } from '../frontend/src/markets.js';
import WebSocket, { WebSocketServer } from 'ws';
import { match } from './fundingSources.js';
import { fundingStreamSources, normalizeStreamRate } from './fundingStreamSources.js';

const streamPath = '/api/funding/stream';
const radarAssetIds = new Set(fundingAssets.map(asset => asset.id));
const heartbeatInterval = 20_000;
const venueRetry = 5_000;
const maxBufferedBytes = 64 * 1024;

function send(socket, data) {
  if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < maxBufferedBytes) {
    socket.send(JSON.stringify(data));
  }
}

function connectVenue(venue, source) {
  const markets = new Map();
  let socket;
  let heartbeat;
  let retry;
  let sequence = 0;

  function connect() {
    retry = undefined;
    if (!markets.size || socket) return;
    const connection = new WebSocket(source.url, { handshakeTimeout: 8_000, maxPayload: 2 * 1024 * 1024 });
    socket = connection;
    let alive = true;

    connection.on('open', () => {
      for (const { market } of markets.values()) send(connection, source.request('subscribe', market, ++sequence));
      heartbeat = setInterval(() => {
        if (!alive) return connection.terminate();
        alive = false;
        connection.ping();
        if (source.keepalive) send(connection, source.keepalive);
      }, heartbeatInterval);
      heartbeat.unref();
    });
    connection.on('pong', () => { alive = true; });
    connection.on('message', raw => {
      alive = true;
      let message;
      try { message = JSON.parse(raw.toString()); }
      catch { return; }

      const reply = source.reply?.(message);
      if (reply) send(connection, reply);
      for (const entry of markets.values()) {
        const value = normalizeStreamRate(source, message, entry.market);
        if (!value) continue;
        const now = Date.now();
        const last = entry.latest;
        if (last && last.rate === value.rate && last.periodMinutes === value.periodMinutes
            && now - last.receivedAt < heartbeatInterval) continue;
        entry.latest = { venue, ...value, receivedAt: now };
        for (const listener of entry.listeners) listener(entry.latest);
      }
    });
    connection.on('error', () => {});
    connection.on('close', () => {
      clearInterval(heartbeat);
      socket = undefined;
      for (const entry of markets.values()) {
        if (!entry.latest) continue;
        entry.latest = null;
        for (const listener of entry.listeners) listener({ venue });
      }
      if (markets.size) {
        retry = setTimeout(connect, venueRetry);
        retry.unref();
      }
    });
  }

  function subscribe(key, market, listener) {
    let entry = markets.get(key);
    if (!entry) {
      entry = { market, latest: null, listeners: new Set() };
      markets.set(key, entry);
      if (socket?.readyState === WebSocket.OPEN) send(socket, source.request('subscribe', market, ++sequence));
      if (!retry) connect();
    }
    entry.listeners.add(listener);
    if (entry.latest) listener(entry.latest);

    return () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size) return;
      markets.delete(key);
      if (markets.size) send(socket, source.request('unsubscribe', market, ++sequence));
      else {
        clearTimeout(retry);
        retry = undefined;
        socket?.terminate();
      }
    };
  }

  function latest(asset) {
    const rate = markets.get(asset)?.latest;
    if (rate && Date.now() - rate.receivedAt <= 60_000) return rate;
  }

  return { subscribe, latest };
}

export function registerFundingStream(server) {
  if (!server) return;
  const stream = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const venues = new Map(currentVenues.flatMap(({ id }) => {
    const source = fundingStreamSources[id];
    return source ? [[id, connectVenue(id, source)]] : [];
  }));

  function upgrade(request, socket, head) {
    let url, origin;
    try {
      url = new URL(request.url, 'http://localhost');
      origin = request.headers.origin ? new URL(request.headers.origin) : null;
    } catch { return; }
    if (url.pathname !== streamPath) return;
    const asset = url.searchParams.get('asset');
    if (!radarAssetIds.has(asset) || (origin && origin.host !== request.headers.host)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    stream.handleUpgrade(request, socket, head, client => {
      const unsubscribe = [];
      client.on('close', () => unsubscribe.forEach(stop => stop()));
      client.on('error', () => {});
      for (const [venue, feed] of venues) {
        match(venue, { id: asset }).then(market => {
          if (market && client.readyState === WebSocket.OPEN) {
            unsubscribe.push(feed.subscribe(asset, market, rate => send(client, { asset, ...rate })));
          }
        }).catch(() => {});
      }
    });
  }

  server.on('upgrade', upgrade);
  server.once('close', () => {
    server.off('upgrade', upgrade);
    for (const client of stream.clients) client.terminate();
    stream.close();
  });
  return (venue, asset) => venues.get(venue)?.latest(asset);
}
