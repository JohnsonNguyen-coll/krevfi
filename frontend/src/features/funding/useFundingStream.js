import { useEffect, useState } from 'react';

const retryDelay = 5_000;
const maxStreamAge = 60_000;

export function useFundingStream(enabled, asset) {
  const [stream, setStream] = useState(null);

  useEffect(() => {
    if (!enabled) return;
    let socket;
    let retry;

    function stop() {
      clearTimeout(retry);
      const connection = socket;
      socket = undefined;
      connection?.close();
    }

    function connect() {
      if (document.visibilityState === 'hidden') return;
      const url = new URL('/api/funding/stream', window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('asset', asset);
      const connection = new WebSocket(url);
      socket = connection;

      connection.addEventListener('message', event => {
        if (socket !== connection) return;
        let message;
        try { message = JSON.parse(event.data); }
        catch { return; }
        if (message?.asset !== asset || typeof message.venue !== 'string') return;

        setStream(previous => {
          const rates = new Map(previous?.asset === asset ? previous.rates : []);
          if (Number.isFinite(message.receivedAt)) rates.set(message.venue, message);
          else rates.delete(message.venue);
          return { asset, rates };
        });
      });
      connection.addEventListener('close', () => {
        if (socket !== connection) return;
        socket = undefined;
        setStream(null);
        retry = setTimeout(connect, retryDelay);
      });
    }

    function handleVisibility() {
      stop();
      setStream(null);
      connect();
    }

    setStream(null);
    document.addEventListener('visibilitychange', handleVisibility);
    connect();
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      stop();
    };
  }, [enabled, asset]);

  return enabled && stream?.asset === asset ? stream.rates : null;
}

export function mergeFundingRates(snapshot, stream, asset) {
  if (!stream?.size) return snapshot;
  const rates = new Map(snapshot?.rates.map(rate => [rate.venue, rate]));
  for (const [venue, rate] of stream) {
    if (snapshot?.checkedAt - rate.receivedAt > maxStreamAge) continue;
    rates.set(venue, { ...rate, live: true });
  }
  return { asset, checkedAt: snapshot?.checkedAt, rates: [...rates.values()] };
}
