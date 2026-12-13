import { apiFetch } from '../../api.js';
import { useEffect, useState } from 'react';
import { rollingRange } from './useFundingRates.js';

export function useFundingScan({ active, days, start, end, refresh }) {
  const [snapshot, setSnapshot] = useState(null);
  const key = JSON.stringify([days, start, end, refresh]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const range = days ? rollingRange(days) : { start, end };
    const base = { key, ...range };
    let offset = 0;
    const markets = new Map();
    let requesting = false;
    let stopped = false;
    let timer;

    async function scan() {
      if (requesting || stopped || controller.signal.aborted || document.visibilityState === 'hidden') return;
      requesting = true;
      try {
        while (offset != null && document.visibilityState !== 'hidden' && !controller.signal.aborted) {
          const query = new URLSearchParams({
            start: new Date(range.start).toISOString(), end: new Date(range.end).toISOString(), offset,
          });
          const response = await apiFetch('/api/funding/scan?' + query, { signal: controller.signal });
          const page = await response.json();
          if (!response.ok) throw new Error(page.error || 'The funding scan is unavailable.');
          if (controller.signal.aborted) return;
          if (page.nextOffset != null && page.nextOffset <= offset) throw new Error('The funding scan stopped advancing.');
          offset = page.nextOffset;
          for (const row of page.series) markets.set(row.asset + ':' + row.venue, row);
          setSnapshot({ ...base, series: [...markets.values()], scanned: page.scanned, total: page.total,
            complete: offset == null, decibelPending: page.decibelPending, error: '' });
          if (offset == null && page.decibelPending) {
            timer = setTimeout(() => {
              offset = 0;
              markets.clear();
              void scan();
            }, 10_000);
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          stopped = true;
          setSnapshot(previous => ({ ...base, ...(previous?.key === key ? previous : { series: [] }), error: error.message }));
        }
      } finally {
        requesting = false;
      }
    }

    document.addEventListener('visibilitychange', scan);
    void scan();
    return () => {
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', scan);
    };
  }, [active, days, start, end, refresh, key]);

  return snapshot?.key === key ? snapshot : null;
}
