import { randomUUID } from 'node:crypto';
import { dec } from './book.js';

const minute = 60_000;

export function automationService(store, pairs, enabled, now = Date.now) {
  async function save(owner, job, status, nextAt, note = null) {
    Object.assign(job, { status, nextAt, note });
    await store.putAutomation(owner, job);
    return job;
  }

  function pause(owner, job, note) {
    return save(owner, job, 'paused', null, note);
  }

  async function requireAccounts(owner, job) {
    const venues = [job.long, job.short];
    const accounts = await Promise.all(venues.map(venue => store.getConnection(owner, venue)));
    if (venues.some((venue, index) => accounts[index]?.account !== job.accounts[venue])) {
      throw new Error('A venue connection changed.');
    }
  }

  async function openingResult(owner, job, position) {
    if (position?.status !== 'open' || position.attempt?.quoteId !== job.positionId ||
        !position.attempt.orders.every(order => order.status === 'confirmed')) {
      return pause(owner, job, 'Opening was not confirmed on both venues. Review Positions before restarting.');
    }
    return save(owner, job, 'holding', now() + job.holdMinutes * minute);
  }

  async function closingResult(owner, job, position) {
    if (position?.status !== 'closed' || position.attempt?.quoteId !== job.closeQuoteId) {
      return pause(owner, job, 'The close needs attention. Review Positions before restarting.');
    }
    if (position.sizes?.some(size => !dec(size).isZero())) {
      return pause(owner, job, 'Wind Down closed the pair. A separate venue position remains, so the bot will not reopen.');
    }
    return save(owner, job, 'waiting', now() + job.reopenMinutes * minute);
  }

  async function open(owner, job, quote, first = false) {
    job.positionId = quote.id;
    job.closeQuoteId = null;
    await save(owner, job, 'opening', now());
    let position;
    try {
      position = await pairs.execute(owner, quote.id, { startAutomatic: first, background: !first });
    } catch {
      return pause(owner, job, 'Opening stopped. Review Positions and request a fresh quote before restarting.');
    }
    return openingResult(owner, job, position);
  }

  async function start(owner, quoteId) {
    if (!enabled) throw new Error('Order submission is disabled on this server.');
    const pending = typeof quoteId === 'string' && await store.getQuote(owner, quoteId);
    if (!pending?.value.automation) throw new Error('Review a new automatic bot quote.');
    const { id, asset, automation, slippageBps, entrySpread } = pending.value;
    if (entrySpread?.worstBps == null) throw new Error('Review a new quote to confirm the entry spread limit.');
    const existing = await store.listAutomation(owner);
    if (existing.some(job => job.asset === asset && job.nextAt != null)) {
      throw new Error('Stop the existing automatic bot for this asset first.');
    }
    return open(owner, {
      id: randomUUID(), asset, ...automation, slippageBps, entrySpreadLimitBps: entrySpread.worstBps,
      accounts: pending.accounts, createdAt: now(),
    }, { id }, true);
  }

  async function stop(owner, id) {
    const job = typeof id === 'string' && await store.getAutomation(owner, id);
    if (!job || job.kind === 'market-making') throw new Error('Automatic bot not found.');
    return save(owner, job, 'stopped', null);
  }

  async function advance(owner, id) {
    const job = await store.getAutomation(owner, id);
    if (!enabled || job?.nextAt == null || job.nextAt > now()) return;
    if (job.status === 'opening' || job.status === 'closing') {
      const position = await store.getPosition(owner, job.positionId);
      // Resume only from a recorded terminal result. An interrupted order is never replayed.
      return job.status === 'opening' ? openingResult(owner, job, position) : closingResult(owner, job, position);
    }

    try {
      await requireAccounts(owner, job);
    } catch {
      return pause(owner, job, 'A venue account no longer matches this bot. Review the connection before restarting.');
    }

    if (job.status === 'waiting') {
      if (job.entrySpreadLimitBps == null) {
        return pause(owner, job, 'Review a fresh quote to approve the maximum entry spread before reopening.');
      }
      let quote;
      try {
        quote = await pairs.quote(owner, {
          asset: job.asset, long: job.long, short: job.short, notional: job.notional, slippageBps: job.slippageBps,
        }, { background: true });
      } catch {
        return pause(owner, job, 'A fresh opening quote is unavailable. Review the pair before restarting.');
      }
      if (dec(quote.entrySpread.worstBps).gt(job.entrySpreadLimitBps)) {
        return pause(owner, job, 'The new entry spread exceeds the approved spread. No orders were sent.');
      }
      return open(owner, job, quote);
    }

    const position = await store.getPosition(owner, job.positionId);
    const canWindDown = position?.status === 'open' || (position?.status === 'needs_attention' &&
      position.attempt?.action === 'open' && position.attempt.quoteId === job.positionId &&
      position.attempt.orders.every(order => order.status === 'confirmed'));
    if (!canWindDown) return pause(owner, job, 'The position changed. Review Positions before restarting.');
    let quote;
    try {
      quote = await pairs.quote(owner, { positionId: position.id, slippageBps: job.slippageBps }, { background: true });
    } catch {
      return pause(owner, job, 'A fresh closing quote is unavailable. Review Positions before restarting.');
    }
    job.closeQuoteId = quote.id;
    await save(owner, job, 'closing', now());
    let closed;
    try {
      closed = await pairs.execute(owner, quote.id, { background: true });
    } catch {
      return pause(owner, job, 'Automatic close stopped. Review Positions before restarting.');
    }
    return closingResult(owner, job, closed);
  }

  return { start, stop, advance };
}

export function automationRunner(getStore, createService) {
  let timer, inFlight;

  async function run() {
    const store = getStore();
    const jobs = await store.listDueAutomation(Date.now());
    await Promise.allSettled(jobs.map(({ owner, id }) => store.withOwner(owner,
      lockedStore => createService(lockedStore).advance(owner, id))));
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => {
        if (inFlight) return;
        inFlight = run().catch(() => {}).finally(() => { inFlight = undefined; });
      }, 2_000);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      timer = null;
      await inFlight;
    },
  };
}
