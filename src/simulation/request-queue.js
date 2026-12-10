const cancelled = () => Object.assign(new Error('Acquisizione annullata'), { kind: 'cancelled' });
const assertActive = signal => { if (signal?.aborted) throw cancelled(); };
const wait = (ms, signal) => new Promise((resolve, reject) => {
  function finish(error) {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    if (error) reject(error);
    else resolve();
  }
  const abort = () => finish(cancelled());
  const timer = setTimeout(finish, ms);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
});

export const LIMIT_LABELS = {
  'app-minute': 'Limite al minuto dell’app',
  'app-day': 'Quota giornaliera dell’app',
  'provider-rate': 'Limite richieste di Twelve Data',
  'ctrader-rate': 'Limite richieste cTrader demo',
  'provider-day': 'Quota giornaliera di Twelve Data'
};

export function createHistoricalQueue(adapter, { now = Date.now, sleep = wait, concurrency = 1, recover } = {}) {
  const lanes = Array.from({ length: concurrency }, () => Promise.resolve());
  let lane = 0, brokerWait = 0;
  async function perform(request, notify) {
    const signal = request.signal;
    let transient = 0, rateRetries = 0;
    for (;;) {
      assertActive(signal);
      while (request.instrument?.brokerSource === 'ctrader' && now() < brokerWait) {
        notify?.({ phase: 'waiting', frame: request.frame, retryAt: brokerWait, limit: 'ctrader-rate' });
        await sleep(Math.min(30_000, brokerWait - now()), signal);
        assertActive(signal);
      }
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      const timeout = setTimeout(() => controller.abort('timeout'), 15_000);
      let failure;
      try {
        notify?.({ phase: 'request', frame: request.frame });
        return await adapter.read({ ...request, now, scope: 'history', signal: controller.signal });
      } catch (error) {
        failure = error;
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
      }
      assertActive(signal);
      const limited = failure.kind === 'budget' || failure.status === 429;
      const permanent = ['BROKER_UPSTREAM_REJECTED', 'BROKER_OHLC_INVALID', 'BROKER_SERIES_MISMATCH'].includes(failure.code);
      const recoverable = !permanent && (['network', 'timeout'].includes(failure.kind) || failure.httpStatus >= 500);
      if (!limited && !(recoverable && transient++ < 2)) throw failure;
      if (!limited && recover && failure.code !== 'BROKER_TIMEOUT') {
        await recover(failure, signal);
        assertActive(signal);
      }
      // Honor server or local deadlines. Repeated provider denials without a reported reset back off.
      const clock = now();
      const fallback = limited ? 60_000 : 1000 * 2 ** (transient - 1);
      let backoff = 0;
      if (failure.limit === 'provider-rate' && failure.status === 429 && !failure.retryAfterMs && rateRetries++ > 0) {
        backoff = Math.min(900_000, 60_000 * 2 ** (rateRetries - 2));
      }
      const reported = Number.isFinite(failure.retryAt) ? failure.retryAt : clock + (failure.retryAfterMs ?? fallback);
      const retryAt = Math.max(reported, clock + (backoff || 1000));
      if (limited && request.instrument?.brokerSource === 'ctrader') brokerWait = Math.max(brokerWait, retryAt);
      notify?.({ phase: 'waiting', frame: request.frame, retryAt, limit: failure.limit ??
        (failure.status === 429 ? (request.instrument?.brokerSource ? 'ctrader-rate' : 'provider-rate') : null), detail: failure.message });
      while (now() < retryAt) await sleep(Math.min(30_000, retryAt - now()), signal);
    }
  }
  return {
    read(request, notify) {
      const index = lane++ % lanes.length;
      const job = lanes[index].then(() => perform(request, notify));
      lanes[index] = job.catch(() => {});
      return job;
    }
  };
}
