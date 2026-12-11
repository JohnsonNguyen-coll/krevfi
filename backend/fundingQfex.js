import WebSocket from 'ws';

export function readQfexFunding(symbol) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket('wss://mds.qfex.com', { handshakeTimeout: 5_000, maxPayload: 64 * 1024 });
    const timer = setTimeout(() => {
      reject(new Error('QFEX funding snapshot timed out.'));
      socket.terminate();
    }, 5_000);

    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'subscribe', channels: ['funding'], symbols: [symbol] }));
    });
    socket.on('message', message => {
      let data;
      try { data = JSON.parse(message.toString()); }
      catch { return; }

      if (data?.type !== 'funding' || data.symbol !== symbol) return;
      const rate = data.funding_rate;
      if ((typeof rate !== 'number' && (typeof rate !== 'string' || !rate.trim())) || !Number.isFinite(Number(rate))) return;
      clearTimeout(timer);
      resolve(Number(rate));
      socket.close();
    });
    socket.on('error', reject);
    socket.on('close', () => {
      clearTimeout(timer);
      reject(new Error('QFEX closed the funding stream before returning a snapshot.'));
    });
  });
}
