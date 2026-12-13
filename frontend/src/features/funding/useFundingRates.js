import { apiFetch } from '../../api.js';
import { useEffect, useState } from 'react';
import { day } from '../../markets.js';
import { mergeFundingRates, useFundingStream } from './useFundingStream.js';

export function rollingRange(days) {
  const end = Math.floor(Date.now() / 60_000) * 60_000;
  return { start: end - days * day, end };
}

export function useFundingRates({ active, asset, current, days, start, end }) {
  const [snapshot, setSnapshot] = useState(null);
  const stream = useFundingStream(active && current, asset);
  const key = JSON.stringify([asset, current, current ? null : days || [start, end]]);

  useEffect(() => {
    if (!active) return;
    let request;
    let timer;
    const stop = () => {
      clearTimeout(timer);
      request?.abort();
    };

    async function refresh() {
      if (document.visibilityState === 'hidden') return;
      const controller = new AbortController();
      request = controller;
      const query = new URLSearchParams({ asset });
      if (!current) {
        const range = days ? rollingRange(days) : { start, end };
        query.set('start', new Date(range.start).toISOString());
        query.set('end', new Date(range.end).toISOString());
      }
      try {
        const path = current ? '/api/funding/current' : '/api/funding';
        const response = await apiFetch(path + '?' + query, { signal: controller.signal });
        if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Funding API is unavailable.');
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (!controller.signal.aborted) setSnapshot({ key, data, error: '' });
      } catch (failure) {
        if (!controller.signal.aborted) {
          setSnapshot(previous => ({ key, data: previous?.key === key ? previous.data : null, error: failure.message }));
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, current ? 30_000 : 60_000);
      }
    }

    function handleVisibility() {
      stop();
      refresh();
    }

    document.addEventListener('visibilitychange', handleVisibility);
    refresh();
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      stop();
    };
  }, [active, asset, current, days, start, end, key]);

  const data = snapshot?.key === key ? snapshot.data : null;
  return { data: current ? mergeFundingRates(data, stream, asset) : data, error: snapshot?.key === key ? snapshot.error : '' };
}
